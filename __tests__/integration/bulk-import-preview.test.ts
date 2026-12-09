import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
// What the limit answers is the test's to say: null (go on), the 429, or
// the 503 of a limit that could not be checked.
vi.mock('@/lib/rate-limit', () => ({ limitRefusal: vi.fn() }));
vi.mock('@/lib/request-security', () => ({ isSameOrigin: vi.fn() }));
// `searchTvByTitle` is intentionally still mocked (even though the route no
// longer imports it) so individual tests can assert "tv search was never
// called" — a behavioural sanity check on the movie-only contract.
vi.mock('@/lib/tmdb', () => ({
  searchMovieByTitle: vi.fn(),
  searchTvByTitle: vi.fn(),
}));
// Partial mock: `findMovieByTitleYear` is overridden with a plain mock so
// each test can dictate the DB-first outcome directly. `findTmdbMovieMatch`
// stays real so we can verify the helper's two-pass shape (Pass 1 vs Pass 2)
// and ±1 fallback behaviour through `searchMovieByTitle` call counts.
vi.mock('@/lib/media-item-service', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/media-item-service')>(
      '@/lib/media-item-service',
    );
  return {
    ...actual,
    findMovieByTitleYear: vi.fn(),
  };
});
vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findUnique: vi.fn(),
    },
    userMedia: {
      findUnique: vi.fn(),
    },
    tmdbSearchCache: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { POST } from '@/app/api/movies/bulk-import/preview/route';
import { getServerSession } from 'next-auth';
import { limitRefusal } from '@/lib/rate-limit';
import { isSameOrigin } from '@/lib/request-security';
import { searchMovieByTitle, searchTvByTitle } from '@/lib/tmdb';
import { findMovieByTitleYear } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';

const USER_ID = 'user_test_abc';
const ORIGIN = 'http://localhost:3000';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: USER_ID } } as any);
  vi.mocked(isSameOrigin).mockReturnValue(true);
  vi.mocked(limitRefusal).mockResolvedValue(null);
  // Default: DB-first lookup misses. Tests that exercise the cache-hit path
  // override this with a specific resolved value via mockResolvedValueOnce.
  vi.mocked(findMovieByTitleYear).mockResolvedValue(null);
  // Default TMDB search cache miss. Cache-hit tests override per-call.
  // `delete` needs a default Promise return so the helper's
  // fire-and-forget `.catch()` doesn't blow up on an unset mock.
  vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.tmdbSearchCache.upsert).mockResolvedValue({} as any);
  vi.mocked(prisma.tmdbSearchCache.delete).mockResolvedValue({} as any);
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeRequest(body: unknown): Request {
  return new Request(`${ORIGIN}/api/movies/bulk-import/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify(body),
  });
}

interface SseEvent {
  event: string | null;
  data: unknown;
}

async function drainSse(response: Response): Promise<SseEvent[]> {
  expect(response.body).not.toBeNull();
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: SseEvent[] = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sep: number;
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);

      let eventName: string | null = null;
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) eventName = line.slice(7);
        else if (line.startsWith('data: ')) data += line.slice(6);
      }
      events.push({
        event: eventName,
        data: data.length > 0 ? JSON.parse(data) : null,
      });
    }
  }
  return events;
}

function makeTmdbSearchResult(
  hits: Array<{
    id: number;
    title?: string;
    vote_count?: number;
    popularity?: number;
    release_date?: string;
  }>,
) {
  return {
    results: hits.map((h) => ({
      vote_count: 100,
      popularity: 50,
      ...h,
    })),
  };
}

// ── Gating ───────────────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — gating', () => {
  it('rejects unauthenticated with 401', async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce(null);
    const res = await POST(makeRequest({ items: [] }));
    expect(res.status).toBe(401);
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('rejects cross-origin with 403', async () => {
    vi.mocked(isSameOrigin).mockReturnValueOnce(false);
    const res = await POST(makeRequest({ items: [] }));
    expect(res.status).toBe(403);
  });

  it('returns 429 when rate-limited (separate key from real bulk-import)', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429 }) as any,
    );
    const res = await POST(makeRequest({ items: [] }));
    expect(res.status).toBe(429);
  });

  it('returns 503 when the limit could not be checked', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Temporarily unavailable. Please try again later.' }), { status: 503 }) as any,
    );
    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020 }] }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Temporarily unavailable. Please try again later.' });
  });

  it('rate-limit key is per-user and distinct from bulk-import', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(null);
    await POST(
      makeRequest({
        items: [{ title: 'X', year: 2020 }],
      }),
    );
    expect(limitRefusal).toHaveBeenCalledWith({ scope: 'bulk-import-preview', id: USER_ID }, 3, 60_000);
  });
});

// ── Validation ───────────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — validation', () => {
  it('rejects malformed JSON', async () => {
    const req = new Request(`${ORIGIN}/api/movies/bulk-import/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('rejects empty items array', async () => {
    const res = await POST(makeRequest({ items: [] }));
    expect(res.status).toBe(400);
  });

  it('rejects > 500 items', async () => {
    const items = Array.from({ length: 501 }, (_, i) => ({
      title: `M${i}`,
      year: 2020,
    }));
    const res = await POST(makeRequest({ items }));
    expect(res.status).toBe(400);
  });

  it('ignores stray mediaType on the wire (server hardcodes movie)', async () => {
    // The slimmed contract no longer reads `mediaType`. Legacy clients
    // that still send `mediaType: 'tv'` (or anything else) must not break
    // — the server silently treats every item as a movie.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_x',
      tmdbId: 555,
      title: 'X',
      matchConfidence: 'high',
      matchedYear: 2020,
    });
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'X', year: 2020, mediaType: 'tv' }],
      }),
    );
    expect(res.status).toBe(200);
    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 555,
    });
    expect(findMovieByTitleYear).toHaveBeenCalledWith('X', 2020);
  });

  it('rejects item with year missing', async () => {
    const res = await POST(
      makeRequest({ items: [{ title: 'X' }] }),
    );
    expect(res.status).toBe(400);
  });
});

// ── DB-first matching ────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — DB-first match', () => {
  it('cache hit short-circuits TMDB search and uses the cached MediaItem', async () => {
    // Helper resolves to a CachedMovieMatch — neither TMDB nor the post-TMDB
    // MediaItem.findUnique should run. UserMedia is still consulted for the
    // alreadyIn classification.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'high',
      matchedYear: 2020,
    });
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Cached Movie', year: 2020 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      tmdbId: 9001,
      matchedTitle: 'Cached Movie',
      alreadyIn: null,
    });
    expect(findMovieByTitleYear).toHaveBeenCalledWith('Cached Movie', 2020);
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(prisma.mediaItem.findUnique).not.toHaveBeenCalled();
    // UserMedia is consulted with the cached MediaItem.id directly.
    expect(prisma.userMedia.findUnique).toHaveBeenCalledWith({
      where: { userId_mediaItemId: { userId: USER_ID, mediaItemId: 'mi_cached' } },
      select: { inWishList: true },
    });
  });

  it('cache hit + UserMedia in nest reports alreadyIn=nest', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'high',
      matchedYear: 2020,
    });
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce({ inWishList: false } as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Cached Movie', year: 2020 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 9001,
      alreadyIn: 'nest',
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('cache hit + UserMedia in wishlist reports alreadyIn=wishlist', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'high',
      matchedYear: 2020,
    });
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce({ inWishList: true } as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Cached Movie', year: 2020 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      alreadyIn: 'wishlist',
    });
  });

  it('cache miss falls back to TMDB movie search', async () => {
    // Default mock — findMovieByTitleYear returns null (set in beforeEach).
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Inception', year: 2010 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      tmdbId: 1001,
      alreadyIn: null,
    });
    expect(findMovieByTitleYear).toHaveBeenCalledTimes(1);
    expect(searchMovieByTitle).toHaveBeenCalledWith('Inception', 2010);
  });
});

// ── Per-item processing (TMDB fallback path) ─────────────────────────────────

describe('POST /api/movies/bulk-import/preview — TMDB fallback flow', () => {
  it('returns alreadyIn=null when MediaItem missing from catalog', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Inception', year: 2010 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      tmdbId: 1001,
      alreadyIn: null,
    });
    // Must not check UserMedia when no MediaItem — short-circuit.
    expect(prisma.userMedia.findUnique).not.toHaveBeenCalled();
  });

  it('returns alreadyIn=nest when UserMedia.inWishList=false', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce({ id: 'mi_1001' } as any);
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce({ inWishList: false } as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Inception', year: 2010 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      tmdbId: 1001,
      alreadyIn: 'nest',
    });
  });

  it('returns alreadyIn=wishlist when UserMedia.inWishList=true', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce({ id: 'mi_1001' } as any);
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce({ inWishList: true } as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Inception', year: 2010 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      alreadyIn: 'wishlist',
    });
  });

  it('returns no-match when TMDB has nothing above quality threshold', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 9999, title: 'Generic', vote_count: 0, popularity: 0.1 }]),
    );

    const res = await POST(
      makeRequest({ items: [{ title: 'Generic', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ status: 'no-match' });
    expect(prisma.mediaItem.findUnique).not.toHaveBeenCalled();
  });

  it('accepts low-vote-count candidate when year provided (lenient threshold)', async () => {
    // Mirrors the real bulk-import endpoint behavior so preview/import
    // never disagree on whether a niche title is a match. Movie-equivalent
    // of the previous TV test — the lenient threshold is movie-only now.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 300001, title: 'Niche Documentary', vote_count: 3, popularity: 1.2 },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Niche Documentary', year: 2022 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 300001,
      alreadyIn: null,
    });
  });

  it('preview never writes to MediaItem or UserMedia', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce({ id: 'mi_1001' } as any);
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    );
    await drainSse(res);

    // Documents the read-only contract: only `findUnique` calls + the DB-
    // first helper, never `create` or `upsert`. Compile-time check (no
    // `create` mock = error if the route tried to call it).
    expect(prisma.mediaItem.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.userMedia.findUnique).toHaveBeenCalledTimes(1);
  });

  it('emits final summary with bucketed counts', async () => {
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([{ id: 1, title: 'A' }]))
      .mockResolvedValueOnce(makeTmdbSearchResult([{ id: 2, title: 'B' }]))
      .mockResolvedValueOnce(makeTmdbSearchResult([])); // no-match
    vi.mocked(prisma.mediaItem.findUnique)
      .mockResolvedValueOnce({ id: 'mi_1' } as any)
      .mockResolvedValueOnce({ id: 'mi_2' } as any);
    vi.mocked(prisma.userMedia.findUnique)
      .mockResolvedValueOnce({ inWishList: false } as any) // alreadyIn=nest
      .mockResolvedValueOnce(null); // not in library

    const res = await POST(
      makeRequest({
        items: [
          { title: 'A', year: 2020 },
          { title: 'B', year: 2021 },
          { title: 'C', year: 2022 },
        ],
      }),
    );
    const events = await drainSse(res);
    const done = events.find((e) => e.event === 'done');

    expect(done?.data).toMatchObject({
      matched: 2,
      alreadyInNest: 1,
      alreadyInWishlist: 0,
      noMatch: 1,
      failed: 0,
    });
  });
});

// ── Movie-only contract ──────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — movie-only contract', () => {
  it('TV search is gated to the movie-no-match path only', async () => {
    // Movie-first contract: searchTvByTitle is only called when both movie
    // passes return nothing. DB-first hits and Pass 1 movie hits must
    // short-circuit before TV ever runs. Sweep three paths in one request:
    //   item A → DB-first hit            (no movie TMDB call, no TV call)
    //   item B → Pass 1 movie hit        (movie call, no TV call)
    //   item C → both movie passes empty (movie calls, then ONE TV call)
    vi.mocked(findMovieByTitleYear)
      .mockResolvedValueOnce({ status: 'matched', id: 'mi_a', tmdbId: 1, title: 'A', matchConfidence: 'high', matchedYear: 2020 })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      // For item B (Pass 1 hit) — only Pass 1 fires.
      .mockResolvedValueOnce(makeTmdbSearchResult([{ id: 2, title: 'B' }]))
      // For item C (no movie hits) — Pass 1 then Pass 2 both empty.
      .mockResolvedValueOnce(makeTmdbSearchResult([]))
      .mockResolvedValueOnce(makeTmdbSearchResult([]));
    // For item C — TV fallback returns nothing (still no-match overall).
    vi.mocked(searchTvByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'A', year: 2020 },
          { title: 'B', year: 2021 },
          { title: 'C', year: 2022 },
        ],
      }),
    );
    await drainSse(res);

    // Exactly ONE TV call, only for the no-movie-match item.
    expect(searchTvByTitle).toHaveBeenCalledTimes(1);
    expect(searchTvByTitle).toHaveBeenCalledWith('C', 2022);
  });

  it('looks up MediaItem with mediaType="movie" hardcoded', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Inception', year: 2010 }],
      }),
    );
    // Drain the SSE stream — ReadableStream.start() runs lazily on first
    // read, so without this the per-item processing never executes and the
    // findUnique call never happens.
    await drainSse(res);

    expect(prisma.mediaItem.findUnique).toHaveBeenCalledWith({
      where: {
        tmdbId_mediaType: { tmdbId: 1001, mediaType: 'movie' },
      },
      select: { id: true },
    });
  });
});

// ── ±1 year tolerance ────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — ±1 year tolerance', () => {
  it('DB-first ±1-year hit reports matchConfidence="medium"', async () => {
    // The helper's matchConfidence carries the year-distance signal up
    // to the wire: distance 0 → 'high', distance 1 → 'medium'. The dialog
    // can flag medium-confidence rows so the user double-checks they
    // weren't rescued by year tolerance from a real mismatch.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'medium',
      matchedYear: 2021,
    });
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Cached Movie', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 9001,
      matchConfidence: 'medium',
      matchReason: 'year mismatch',
      alreadyIn: null,
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('DB-first miss falls through to TMDB without firing extra TMDB calls', async () => {
    // findMovieByTitleYear returning null represents the case where DB has
    // no candidate within ±1 of the input year. Route falls back to TMDB,
    // but Pass 1 succeeds — only ONE TMDB call total.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 1001,
      matchConfidence: 'high',
    });
    expect(searchMovieByTitle).toHaveBeenCalledTimes(1);
    expect(searchMovieByTitle).toHaveBeenCalledWith('Inception', 2010);
  });

  it('TMDB Pass 1 hit (year-filtered) reports matchConfidence="high"', async () => {
    // Year filter is server-side; results are exact-year by construction.
    // Pass 2 is not invoked.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      matchConfidence: 'high',
    });
    expect(searchMovieByTitle).toHaveBeenCalledTimes(1);
  });

  it('TMDB ±1-year fallback (Pass 2) reports matchConfidence="medium"', async () => {
    // User's filename year is 2024; TMDB has the title under 2025 (release-
    // bumped). Pass 1 (year-filtered) returns empty; Pass 2 (no-year)
    // returns the bumped candidate. Helper applies ±1 filter
    // (|2025-2024|=1, accepted) and the title-prefix gate.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 50001, title: 'The Life of Chuck', release_date: '2025-06-06' },
        ]),
      );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'The Life of Chuck', year: 2024 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 50001,
      matchConfidence: 'medium',
      matchReason: 'year mismatch',
    });
    expect(searchMovieByTitle).toHaveBeenCalledTimes(2);
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(1, 'The Life of Chuck', 2024);
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(2, 'The Life of Chuck');
  });

  it('TMDB Pass 2 rejects candidates with release year outside ±1', async () => {
    // Pass 1 empty (TMDB has nothing under 2020 for this title). Pass 2
    // returns a 2015 candidate — distance 5, out of range. Result: no-match.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 99999, title: 'Old Movie', release_date: '2015-04-01' },
        ]),
      );

    const res = await POST(
      makeRequest({ items: [{ title: 'Old Movie', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ status: 'no-match' });
  });

  it('TMDB Pass 2 prefers exact-year hit over a ±1 hit (even with lower popularity)', async () => {
    // Pass 1 empty, Pass 2 returns two candidates within ±1 of input year:
    //   id=1: release 2024 (distance 1, popularity 100)
    //   id=2: release 2025 (distance 0, popularity 50)
    // Sort by year-distance first → id=2 wins despite lower popularity.
    // matchConfidence reflects the actual distance (0 → 'high').
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 1, title: 'Title', release_date: '2024-01-01', popularity: 100 },
          { id: 2, title: 'Title', release_date: '2025-01-01', popularity: 50 },
        ]),
      );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Title', year: 2025 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 2,
      matchConfidence: 'high',
    });
  });

  it('surfaces matchedYear in the response so the dialog can show "input → matched"', async () => {
    // Pass 2 hit at year+1: matchedYear should be the candidate's release
    // year, not the input year. Lets the dialog render the mismatch
    // without overwriting the user's editable year input.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 50001, title: 'The Life of Chuck', release_date: '2025-06-06' },
        ]),
      );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'The Life of Chuck', year: 2024 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 50001,
      matchedYear: 2025,
      matchConfidence: 'medium',
      matchReason: 'year mismatch',
    });
  });

  it('omits matchReason for high-confidence (exact-year) matches', async () => {
    // High confidence with no year mismatch must NOT have matchReason set —
    // the field is informational and exists only when something's "off".
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      matchConfidence: 'high',
    });
    expect(events[0].data).not.toHaveProperty('matchReason');
  });
});

// ── Ambiguity + title-mismatch detection ─────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — ambiguity', () => {
  it('DB-first ambiguous result surfaces candidates and matchReason="ambiguous"', async () => {
    // The helper returns 'ambiguous' when multiple cached MediaItems share
    // the normalized title at the same year-distance. The route forwards
    // the candidates list so the dialog can render a picker.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'ambiguous',
      candidates: [
        { id: 'mi_a', tmdbId: 100, title: 'Same Title', year: 2020 },
        { id: 'mi_b', tmdbId: 200, title: 'Same Title', year: 2020 },
      ],
    });

    const res = await POST(
      makeRequest({ items: [{ title: 'Same Title', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'ambiguous',
      matchConfidence: 'low',
      matchReason: 'ambiguous',
      candidates: [
        { tmdbId: 100, title: 'Same Title', year: 2020 },
        { tmdbId: 200, title: 'Same Title', year: 2020 },
      ],
    });
    // Ambiguous results don't carry a single tmdbId — the user picks one.
    expect(events[0].data).not.toHaveProperty('tmdbId');
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('TMDB Pass 1 ambiguity: 2+ same-title results with similar popularity', async () => {
    // Year-filtered search returns two candidates both titled "Title"
    // with similar popularity. Helper should surface them as ambiguous
    // rather than silently picking by tiebreak.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 1, title: 'Title', popularity: 100 },
        { id: 2, title: 'Title', popularity: 80 },
      ]),
    );

    const res = await POST(
      makeRequest({ items: [{ title: 'Title', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'ambiguous',
      matchReason: 'ambiguous',
      candidates: [
        { tmdbId: 1, title: 'Title' },
        { tmdbId: 2, title: 'Title' },
      ],
    });
  });

  it('TMDB Pass 1: clear leader (popularity ratio below threshold) auto-resolves', async () => {
    // Two same-title candidates but the runner-up is far behind in
    // popularity. Helper picks the leader without surfacing ambiguity.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 1, title: 'Title', popularity: 100 },
        { id: 2, title: 'Title', popularity: 5 }, // ratio 0.05 << 0.5
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Title', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 1,
      matchConfidence: 'high',
    });
  });

  it('TMDB Pass 2 ambiguity: 2+ exact-title hits with same year-distance and similar popularity', async () => {
    // Pass 1 empty (year-filtered search returns nothing). Pass 2 returns
    // multiple candidates with the same exact normalized title, same
    // distance from input year, similar popularity. Surfaced as ambiguous.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 10, title: 'Same', release_date: '2025-01-01', popularity: 30 },
          { id: 20, title: 'Same', release_date: '2025-06-06', popularity: 25 },
        ]),
      );

    const res = await POST(
      makeRequest({ items: [{ title: 'Same', year: 2024 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'ambiguous',
      matchReason: 'ambiguous',
    });
    expect((events[0].data as { candidates: unknown[] }).candidates).toHaveLength(2);
  });

  it('TMDB title-mismatch (loose-prefix only) reports matchConfidence="low" + matchReason="title mismatch"', async () => {
    // Pass 1 empty for "Iron Man" 2010. Pass 2 returns "Iron Man 2"
    // (prefix match but not exact normalized title). Helper accepts but
    // marks low confidence + title mismatch so the dialog can flag the row.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 10138, title: 'Iron Man 2', release_date: '2010-05-07', popularity: 50 },
        ]),
      );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Iron Man', year: 2010 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 10138,
      matchConfidence: 'low',
      matchReason: 'title mismatch',
    });
  });
});

// ── Pass 1: exact-title beats popularity ─────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — Pass 1 exact-title preference', () => {
  it('Pinocchio (2022): picks the exact-title Disney remake over the more-popular del Toro version', async () => {
    // Real-world bug fix: TMDB year-filtered search returns BOTH the
    // exact-title Disney "Pinocchio" (lower popularity) AND the
    // higher-popularity "Guillermo del Toro's Pinocchio". The old
    // popularity-only sort would pick del Toro's and flag the row as
    // title-mismatch low. New behaviour: exact-title wins outright,
    // regardless of popularity.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 5678, title: "Guillermo del Toro's Pinocchio", popularity: 200 },
        { id: 1234, title: 'Pinocchio', popularity: 50 },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Pinocchio', year: 2022 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 1234,
      matchedTitle: 'Pinocchio',
      matchConfidence: 'high',
    });
    expect(events[0].data).not.toHaveProperty('matchReason');
  });

  it('exact-title wins even when massively less popular than a loose-title peer', async () => {
    // Sweep variant: exact-title candidate has popularity 1, loose has
    // 1000. Exact still wins. Pinned-down regression for the contract
    // "exact title always preferred over popularity".
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 2, title: 'Title And Some Subtitle', popularity: 1000 },
        { id: 1, title: 'Title', popularity: 1 },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Title', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 1,
      matchConfidence: 'high',
    });
    expect(events[0].data).not.toHaveProperty('matchReason');
  });

  it('"Langoliers" matches TMDB "The Langoliers" via canonical equivalence (article-strip)', async () => {
    // Article-difference equivalence: query without leading "the" matches
    // TMDB candidate with leading "the" — both normalize to "langoliers".
    // High confidence, no title-mismatch flag.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 7777, title: 'The Langoliers', popularity: 30 },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Langoliers', year: 1995 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 7777,
      matchedTitle: 'The Langoliers',
      matchConfidence: 'high',
    });
    expect(events[0].data).not.toHaveProperty('matchReason');
  });

  it('"Hitler the Rise of Evil" matches TMDB "Hitler: The Rise of Evil" (colon-strip)', async () => {
    // Punctuation-difference equivalence: query without colon matches
    // TMDB candidate with colon — both normalize to
    // "hitler the rise of evil". High confidence, no title-mismatch flag.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 8888, title: 'Hitler: The Rise of Evil', popularity: 25 },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Hitler the Rise of Evil', year: 2003 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 8888,
      matchedTitle: 'Hitler: The Rise of Evil',
      matchConfidence: 'high',
    });
    expect(events[0].data).not.toHaveProperty('matchReason');
  });

  it('Pass 1 with no exact-title candidate falls back to LOW + title mismatch', async () => {
    // Year-filtered TMDB returns a single non-exact-title hit (no
    // candidate normalizes to the query). Helper should preserve the
    // legacy fallback: popularity-sort wins, mark low + title mismatch
    // so the dialog can flag the row.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 100, title: 'Different Title', popularity: 50 },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Some Movie', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 100,
      matchConfidence: 'low',
      matchReason: 'title mismatch',
    });
  });
});

// ── TV fallback (Pass 3) ─────────────────────────────────────────────────────

function makeTmdbTvResult(
  hits: Array<{
    id: number;
    name?: string;
    vote_count?: number;
    popularity?: number;
    first_air_date?: string;
  }>,
) {
  return {
    results: hits.map((h) => ({
      vote_count: 100,
      popularity: 50,
      ...h,
    })),
  };
}

describe('POST /api/movies/bulk-import/preview — TV fallback', () => {
  // Movie-first contract: TV search runs ONLY when both movie passes (Pass 1
  // year-filtered + Pass 2 no-year) return nothing usable. The matcher tags
  // the result with matchReason='tv fallback' so the dialog can warn the
  // user that this title belongs to TMDB's TV catalog.

  it('Langoliers (no movie hits): falls through to TV search and resolves "The Langoliers"', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    // Pass 1 (year-filtered) — no movie hits.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    // Pass 2 (no-year) — also no movie hits → fall through to TV.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchTvByTitle).mockResolvedValueOnce(
      makeTmdbTvResult([
        { id: 9001, name: 'The Langoliers', first_air_date: '1995-05-14' },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Langoliers', year: 1995 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 9001,
      matchedTitle: 'The Langoliers',
      matchedYear: 1995,
      matchConfidence: 'medium',
      matchReason: 'tv fallback',
    });
    expect(searchTvByTitle).toHaveBeenCalledWith('Langoliers', 1995);
  });

  it('Hitler the Rise of Evil (no movie hits): TV fallback resolves with colon-strip', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchTvByTitle).mockResolvedValueOnce(
      makeTmdbTvResult([
        {
          id: 9002,
          name: 'Hitler: The Rise of Evil',
          first_air_date: '2003-05-18',
        },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Hitler the Rise of Evil', year: 2003 }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 9002,
      matchedTitle: 'Hitler: The Rise of Evil',
      matchedYear: 2003,
      matchConfidence: 'medium',
      matchReason: 'tv fallback',
    });
  });

  it('Pass 1 movie hit short-circuits — TV search never runs', async () => {
    // Constraint: movie-first. If Pass 1 finds an exact-title movie, the
    // matcher must NOT call searchTvByTitle.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 100, title: 'Some Movie', popularity: 50 },
      ]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Some Movie', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 100,
    });
    expect(searchTvByTitle).not.toHaveBeenCalled();
  });

  it('DB-first hit short-circuits — neither movie nor TV TMDB search runs', async () => {
    // Sanity: cached movie in MediaItem skips TMDB entirely. TV search
    // must never fire when DB-first resolved the row.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_local',
      tmdbId: 27205,
      title: 'Inception',
      matchConfidence: 'high',
      matchedYear: 2010,
    });
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);

    await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));

    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(searchTvByTitle).not.toHaveBeenCalled();
  });

  it('TV candidate with non-equivalent name is rejected (no false positive)', async () => {
    // Strict gate: tv hit "name" must canonical-equivalence match the query.
    // Looser substring matches must NOT slip through (matches the negative
    // cases protected by `areMovieTitlesEquivalent`).
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchTvByTitle).mockResolvedValueOnce(
      makeTmdbTvResult([
        // "Aliens" doesn't normalize to "alien" — must be rejected.
        { id: 9003, name: 'Aliens', first_air_date: '2020-01-01' },
      ]),
    );

    const res = await POST(
      makeRequest({ items: [{ title: 'Alien', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ status: 'no-match' });
  });

  it('TV candidate with year outside ±1 is rejected', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchTvByTitle).mockResolvedValueOnce(
      makeTmdbTvResult([
        // Title matches but year is 5 off → must be filtered.
        {
          id: 9004,
          name: 'The Langoliers',
          first_air_date: '2000-01-01',
        },
      ]),
    );

    const res = await POST(
      makeRequest({ items: [{ title: 'Langoliers', year: 1995 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ status: 'no-match' });
  });
});

// ── TMDB search cache ────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — TMDB search cache', () => {
  // Helper: build a fresh-not-expired cache row stub.
  const futureExpiry = () => new Date(Date.now() + 60_000);
  const pastExpiry = () => new Date(Date.now() - 60_000);

  it('cache hit (matched) bypasses TMDB search entirely', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValueOnce({
      status: 'matched',
      resultJson: {
        status: 'matched',
        id: 1001,
        title: 'Inception',
        matchConfidence: 'high',
        matchedYear: 2010,
      },
      expiresAt: futureExpiry(),
    } as any);
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 1001,
      matchConfidence: 'high',
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    // Cache write is also skipped on hit.
    expect(prisma.tmdbSearchCache.upsert).not.toHaveBeenCalled();
  });

  it('cache hit (no-match) bypasses TMDB search entirely', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValueOnce({
      status: 'no-match',
      resultJson: { status: 'no-match' },
      expiresAt: futureExpiry(),
    } as any);

    const res = await POST(
      makeRequest({ items: [{ title: 'Phantom Movie', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ status: 'no-match' });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('cache hit (ambiguous) bypasses TMDB search entirely', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValueOnce({
      status: 'ambiguous',
      resultJson: {
        status: 'ambiguous',
        candidates: [
          { id: 100, title: 'Title', year: 2020 },
          { id: 200, title: 'Title', year: 2020 },
        ],
      },
      expiresAt: futureExpiry(),
    } as any);

    const res = await POST(
      makeRequest({ items: [{ title: 'Title', year: 2020 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'ambiguous',
      candidates: [
        { tmdbId: 100, title: 'Title', year: 2020 },
        { tmdbId: 200, title: 'Title', year: 2020 },
      ],
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('expired cache row is ignored, TMDB is called, and the row is rewritten', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    // Cache says no-match but expiresAt is in the past.
    vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValueOnce({
      status: 'no-match',
      resultJson: { status: 'no-match' },
      expiresAt: pastExpiry(),
    } as any);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 1001,
    });
    // TMDB was called because cache was stale.
    expect(searchMovieByTitle).toHaveBeenCalledTimes(1);
    // Stale row is best-effort deleted.
    expect(prisma.tmdbSearchCache.delete).toHaveBeenCalled();
  });

  it('TMDB result is written to cache after a miss', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    // Cache miss (default beforeEach).
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    );
    await drainSse(res);

    expect(prisma.tmdbSearchCache.upsert).toHaveBeenCalledTimes(1);
    const upsertCall = vi.mocked(prisma.tmdbSearchCache.upsert).mock.calls[0][0];
    expect(upsertCall.where).toEqual({ cacheKey: 'movie:inception:2010' });
    expect((upsertCall.create as { status: string }).status).toBe('matched');
  });

  it('DB-first MediaItem hit bypasses BOTH cache and TMDB', async () => {
    // Highest priority is unchanged: when DB-first returns a match, the
    // cache shouldn't even be consulted.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'high',
      matchedYear: 2020,
    });
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      makeRequest({ items: [{ title: 'Cached Movie', year: 2020 }] }),
    );
    await drainSse(res);

    expect(prisma.tmdbSearchCache.findUnique).not.toHaveBeenCalled();
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('cache key collapses leading articles ("The Matrix" === "Matrix")', async () => {
    // Both queries should produce the same cache key (`movie:matrix:1999`)
    // because the normalizer strips leading articles. Asserts via the
    // cache-write inputs from two separate requests.
    vi.mocked(findMovieByTitleYear).mockResolvedValue(null);
    vi.mocked(searchMovieByTitle).mockResolvedValue(
      makeTmdbSearchResult([{ id: 603, title: 'The Matrix' }]),
    );
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);

    await POST(
      makeRequest({ items: [{ title: 'The Matrix', year: 1999 }] }),
    ).then(drainSse);

    await POST(
      makeRequest({ items: [{ title: 'Matrix', year: 1999 }] }),
    ).then(drainSse);

    const upsertCalls = vi.mocked(prisma.tmdbSearchCache.upsert).mock.calls;
    expect(upsertCalls.length).toBeGreaterThanOrEqual(2);
    const keys = upsertCalls.map(
      (c) => (c[0].where as { cacheKey: string }).cacheKey,
    );
    expect(keys[0]).toBe('movie:matrix:1999');
    expect(keys[1]).toBe('movie:matrix:1999');
  });

  it('no-match cache TTL is shorter than matched cache TTL', async () => {
    // No-match (14 days) should expire before matched (90 days). We can
    // verify by inspecting the expiresAt argument of two upsert calls.
    // findTmdbMovieMatch can call searchMovieByTitle up to twice per
    // resolution (Pass 1 + Pass 2 fallback), so the first POST consumes
    // TWO mock responses to land on a clean no-match.
    vi.mocked(findMovieByTitleYear).mockResolvedValue(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // POST 1 Pass 1: empty
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // POST 1 Pass 2: empty → no-match
      .mockResolvedValueOnce(
        makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
      ); // POST 2 Pass 1: matched
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);

    const before = Date.now();

    await POST(
      makeRequest({ items: [{ title: 'Phantom Movie', year: 2020 }] }),
    ).then(drainSse);
    await POST(
      makeRequest({ items: [{ title: 'Inception', year: 2010 }] }),
    ).then(drainSse);

    const upsertCalls = vi.mocked(prisma.tmdbSearchCache.upsert).mock.calls;
    expect(upsertCalls).toHaveLength(2);
    const noMatchExpiry = (upsertCalls[0][0].create as { expiresAt: Date })
      .expiresAt;
    const matchedExpiry = (upsertCalls[1][0].create as { expiresAt: Date })
      .expiresAt;

    const day = 24 * 60 * 60 * 1000;
    // ~14 days for no-match, ~90 days for matched.
    expect(noMatchExpiry.getTime() - before).toBeGreaterThan(13 * day);
    expect(noMatchExpiry.getTime() - before).toBeLessThan(15 * day);
    expect(matchedExpiry.getTime() - before).toBeGreaterThan(89 * day);
    expect(matchedExpiry.getTime() - before).toBeLessThan(91 * day);
    expect(matchedExpiry.getTime()).toBeGreaterThan(noMatchExpiry.getTime());
  });
});
