import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
// What the limit answers is the test's to say: null (go on), the 429, or
// the 503 of a limit that could not be checked.
vi.mock('@/lib/rate-limit', () => ({ limitRefusal: vi.fn() }));
vi.mock('@/lib/request-security', () => ({ isSameOrigin: vi.fn() }));
// `searchTvByTitle` stays mocked even though the route no longer imports
// it — individual tests assert the tv search is never reached, a
// behavioural sanity check on the movie-only contract.
// importOriginal keeps the real `TmdbHttpError` class so the bulk-import
// route's `friendlyErrorMessage` can `instanceof`-discriminate TMDb HTTP
// errors from network/Prisma errors.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  searchMovieByTitle: vi.fn(),
  searchTvByTitle: vi.fn(),
}));
// Partial mock: `findMovieByTitleYear` and `getOrCreateMediaItem` are
// overridden with plain mocks. `findTmdbMovieMatch` stays real so we can
// verify the helper's two-pass shape (Pass 1 vs Pass 2) and ±1 fallback
// behaviour through `searchMovieByTitle` call counts.
vi.mock('@/lib/media-item-service', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/media-item-service')>(
      '@/lib/media-item-service',
    );
  return {
    ...actual,
    getOrCreateMediaItem: vi.fn(),
    findMovieByTitleYear: vi.fn(),
  };
});
vi.mock('@/lib/prisma', () => ({
  prisma: {
    userMedia: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    tmdbSearchCache: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { POST } from '@/app/api/movies/bulk-import/route';
import { getServerSession } from 'next-auth';
import { limitRefusal } from '@/lib/rate-limit';
import { isSameOrigin } from '@/lib/request-security';
import { searchMovieByTitle, searchTvByTitle, TmdbHttpError } from '@/lib/tmdb';
import {
  getOrCreateMediaItem,
  findMovieByTitleYear,
} from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';

const USER_ID = 'user_test_abc';
const ORIGIN = 'http://localhost:3000';

beforeEach(() => {
  vi.clearAllMocks();
  // Default happy-path setup; individual tests override specific mocks.
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: USER_ID } } as any);
  vi.mocked(isSameOrigin).mockReturnValue(true);
  vi.mocked(limitRefusal).mockResolvedValue(null);
  // Default DB-first lookup misses — existing TMDB-fallback tests don't
  // need to think about it. Cache-hit tests override per-call.
  vi.mocked(findMovieByTitleYear).mockResolvedValue(null);
  // Default TMDB search cache miss — `findTmdbMovieMatch` real impl falls
  // through to the live TMDB search via the `searchMovieByTitle` mock.
  // Cache-hit tests override `findUnique` per-call. `delete` needs a
  // default Promise return so the helper's fire-and-forget `.catch()`
  // chain doesn't throw on an unset mock.
  vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.tmdbSearchCache.upsert).mockResolvedValue({} as any);
  vi.mocked(prisma.tmdbSearchCache.delete).mockResolvedValue({} as any);
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeRequest(body: unknown): Request {
  return new Request(`${ORIGIN}/api/movies/bulk-import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify(body),
  });
}

interface SseEvent {
  event: string | null;
  data: unknown;
}

// Drain an SSE response into a list of parsed events. Each event is one
// `data: ...\n\n` block (optionally preceded by `event: <name>\n`).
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

function makeMediaItem(tmdbId: number, mediaType: 'movie' | 'tv' = 'movie') {
  return {
    id: `mi_${tmdbId}_${mediaType}`,
    tmdbId,
    mediaType,
  } as any;
}

// ── Auth / origin / rate limit ───────────────────────────────────────────────

describe('POST /api/movies/bulk-import — gating', () => {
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
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('returns 429 when rate-limited', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429 }) as any,
    );

    const res = await POST(makeRequest({ items: [] }));

    expect(res.status).toBe(429);
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('returns 503 when the limit could not be checked, and imports nothing', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Temporarily unavailable. Please try again later.' }), { status: 503 }) as any,
    );

    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'nest' }] }));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Temporarily unavailable. Please try again later.' });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('rate-limit key is per-user', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(null);
    await POST(
      makeRequest({
        items: [{ title: 'X', year: 2020, destination: 'nest' }],
      }),
    );

    expect(limitRefusal).toHaveBeenCalledWith({ scope: 'bulk-import', id: USER_ID }, 1, 60_000);
  });
});

// ── Body validation ──────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import — validation', () => {
  it('rejects malformed JSON', async () => {
    const req = new Request(`${ORIGIN}/api/movies/bulk-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not valid json',
    });

    const res = await POST(req);

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/invalid json/i);
  });

  it('rejects non-array items', async () => {
    const res = await POST(makeRequest({ items: 'foo' }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/array/i);
  });

  it('rejects empty items array', async () => {
    const res = await POST(makeRequest({ items: [] }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/no items/i);
  });

  it('rejects > 500 items', async () => {
    const items = Array.from({ length: 501 }, (_, i) => ({
      title: `Movie ${i}`,
      year: 2020,
      destination: 'nest' as const,
    }));

    const res = await POST(makeRequest({ items }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/too many items.*max 500.*got 501/i);
  });

  it('rejects item missing title', async () => {
    const res = await POST(
      makeRequest({
        items: [{ year: 2020, destination: 'nest' }],
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/invalid item at index 0/i);
  });

  it('rejects item with empty title', async () => {
    const res = await POST(
      makeRequest({
        items: [{ title: '   ', year: 2020, destination: 'nest' }],
      }),
    );

    expect(res.status).toBe(400);
  });

  it('ignores stray mediaType on the wire (server hardcodes movie)', async () => {
    // The slimmed contract no longer reads `mediaType`. Legacy clients
    // that still send `mediaType: 'tv'` (or anything else) must not break
    // — the server silently treats every item as a movie and the import
    // proceeds.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1234, title: 'Stray' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1234));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Stray', year: 2020, mediaType: 'tv', destination: 'nest' }],
      }),
    );

    expect(res.status).toBe(200);
    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 1234,
    });
    expect(getOrCreateMediaItem).toHaveBeenCalledWith(1234, 'movie');
  });

  it('rejects item with bad destination', async () => {
    const res = await POST(
      makeRequest({
        items: [{ title: 'X', year: 2020, destination: 'archive' }],
      }),
    );

    expect(res.status).toBe(400);
  });

  it('rejects item with year out of range', async () => {
    const res = await POST(
      makeRequest({
        items: [{ title: 'X', year: 1500, destination: 'nest' }],
      }),
    );

    expect(res.status).toBe(400);
  });

  it('rejects item without year (year required when no tmdbId supplied)', async () => {
    // Year is required at the validation layer when no pre-resolved
    // tmdbId is supplied. Disambiguates same-name reboots and gates the
    // DB-first lookup.
    const res = await POST(
      makeRequest({
        items: [{ title: 'X', destination: 'nest' }],
      }),
    );

    expect(res.status).toBe(400);
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(findMovieByTitleYear).not.toHaveBeenCalled();
  });

  it('accepts item without year when tmdbId is supplied', async () => {
    // Pre-resolved tmdbId path skips both DB-first and TMDB, so year isn't
    // needed.
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1234));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'X', destination: 'nest', tmdbId: 1234 }],
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
  });
});

// ── DB-first matching ────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import — DB-first match', () => {
  it('cache hit short-circuits TMDB and imports the cached movie', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'high',
      matchedYear: 2020,
    });
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(9001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Cached Movie', year: 2020, destination: 'nest' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 9001,
      matchedTitle: 'Cached Movie',
    });
    expect(findMovieByTitleYear).toHaveBeenCalledWith('Cached Movie', 2020);
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    // Catalog upsert still happens — single source of truth for catalog
    // hydration. Cheap on cache hit (just an indexed findUnique under the
    // hood) and keeps the import path consistent across resolution sources.
    expect(getOrCreateMediaItem).toHaveBeenCalledWith(9001, 'movie');
    expect(prisma.userMedia.create).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        mediaItemId: 'mi_9001_movie',
        inWatchList: true,
        inWishList: false,
        bucketEnteredAt: expect.any(Date),
      },
    });
  });

  it('cache hit + already-in-library reports already-in-library, no TMDB call', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'high',
      matchedYear: 2020,
    });
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(9001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce({
      id: 'um_existing',
    } as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Cached Movie', year: 2020, destination: 'wishlist' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'already-in-library',
      tmdbId: 9001,
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(prisma.userMedia.create).not.toHaveBeenCalled();
  });

  it('cache miss falls back to TMDB movie search and imports', async () => {
    // Default findMovieByTitleYear → null (set in beforeEach).
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Inception', year: 2010, destination: 'nest' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ status: 'added', tmdbId: 1001 });
    expect(findMovieByTitleYear).toHaveBeenCalledTimes(1);
    expect(searchMovieByTitle).toHaveBeenCalledWith('Inception', 2010);
    expect(getOrCreateMediaItem).toHaveBeenCalledWith(1001, 'movie');
  });

  it('pre-resolved tmdbId skips both DB-first and TMDB', async () => {
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(7777));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Cached', year: 2020, destination: 'nest', tmdbId: 7777 },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(findMovieByTitleYear).not.toHaveBeenCalled();
    expect(getOrCreateMediaItem).toHaveBeenCalledWith(7777, 'movie');
    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 7777,
    });
  });
});

// ── Per-item processing (TMDB fallback path) ─────────────────────────────────

describe('POST /api/movies/bulk-import — per-item processing', () => {
  it('streams added events and final summary for fresh imports', async () => {
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]))
      .mockResolvedValueOnce(makeTmdbSearchResult([{ id: 1002, title: 'Memento' }]));
    vi.mocked(getOrCreateMediaItem)
      .mockResolvedValueOnce(makeMediaItem(1001))
      .mockResolvedValueOnce(makeMediaItem(1002));
    vi.mocked(prisma.userMedia.findUnique)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create)
      .mockResolvedValueOnce({} as any)
      .mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Inception', year: 2010, destination: 'nest' },
          { title: 'Memento', year: 2000, destination: 'nest' },
        ],
      }),
    );

    expect(res.status).toBe(200);
    const events = await drainSse(res);

    // 2 per-item + 1 done
    expect(events).toHaveLength(3);
    const perItem = events.slice(0, 2).sort((a: any, b: any) => a.data.index - b.data.index);
    expect(perItem[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 1001,
      matchedTitle: 'Inception',
    });
    expect(perItem[1].data).toMatchObject({
      index: 1,
      status: 'added',
      tmdbId: 1002,
      matchedTitle: 'Memento',
    });
    expect(events[2]).toMatchObject({
      event: 'done',
      data: { added: 2, alreadyInLibrary: 0, noMatch: 0, failed: 0 },
    });
  });

  it('reports already-in-library when UserMedia exists, does NOT re-create', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce({
      id: 'um_existing',
    } as any);

    const res = await POST(
      makeRequest({
        items: [
          // Conflict policy: title is in Nest, user asked for Wishlist. We
          // do NOT move — the row stays where it is and we just report.
          { title: 'Inception', year: 2010, destination: 'wishlist' },
        ],
      }),
    );

    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'already-in-library',
      tmdbId: 1001,
    });
    expect(prisma.userMedia.create).not.toHaveBeenCalled();
    expect(events[events.length - 1]).toMatchObject({
      event: 'done',
      data: { added: 0, alreadyInLibrary: 1, noMatch: 0, failed: 0 },
    });
  });

  it('reports no-match when TMDB returns nothing above quality threshold', async () => {
    // Year present → lenient threshold (vote_count >= 1, popularity >= 0.5).
    // Candidate with vote_count=0 + popularity=0.1 falls below even the
    // lenient floor, so the row is reported as no-match.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 9999, title: 'Generic Title', vote_count: 0, popularity: 0.1 }]),
    );

    const res = await POST(
      makeRequest({
        items: [{ title: 'Generic Title', year: 2020, destination: 'nest' }],
      }),
    );

    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({ index: 0, status: 'no-match' });
    expect(getOrCreateMediaItem).not.toHaveBeenCalled();
    expect(events[events.length - 1]).toMatchObject({
      event: 'done',
      data: { added: 0, alreadyInLibrary: 0, noMatch: 1, failed: 0 },
    });
  });

  it('falls back to a year-less search when first pass returns nothing', async () => {
    // Real-world case: filename has "(2024)" but TMDB has the movie under
    // 2025 (release got bumped). Year-filtered search returns empty; the
    // fallback retry without year locates the right title.
    vi.mocked(searchMovieByTitle)
      // Pass 1: year=2024 → empty.
      .mockResolvedValueOnce(makeTmdbSearchResult([]))
      // Pass 2: no year → finds the bumped-to-2025 release. release_date
      // gates the ±1 year filter — distance |2025-2024|=1 keeps it in the
      // candidate set.
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 50001, title: 'The Life of Chuck', release_date: '2025-06-06' },
        ]),
      );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(50001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'The Life of Chuck', year: 2024, destination: 'nest' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 50001,
    });
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(1, 'The Life of Chuck', 2024);
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(2, 'The Life of Chuck');
  });

  it('rejects fallback hits whose title does not look like the query', async () => {
    // Real-world case: user has folder "Breaking Bad 2008" containing
    // non-episode-marker video files → parser misclassifies as movie. TMDB
    // search-by-year returns nothing (no movie called "Breaking Bad" in
    // 2008). Fallback drops the year and TMDB returns "El Camino: A
    // Breaking Bad Movie" 2019 — a substring-match noise hit. We reject it
    // so the user sees no-match (and can fix the row in Step 2) rather
    // than getting a wildly wrong import.
    // release_date placed within ±1 of payload year so the title-prefix
    // gate is what rejects this candidate (rather than the year filter).
    // The real El Camino was 2019; this contrived release_date isolates
    // the title gate's behaviour.
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // year-filtered: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          {
            id: 522627,
            title: 'El Camino: A Breaking Bad Movie',
            popularity: 100,
            release_date: '2008-10-11',
          },
        ]),
      );

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Breaking Bad', year: 2008, destination: 'nest' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ index: 0, status: 'no-match' });
    expect(getOrCreateMediaItem).not.toHaveBeenCalled();
  });

  it('accepts fallback hit when title closely matches the query', async () => {
    // Sanity: a legitimate fallback hit (year wrong in filename, but title
    // matches) should still go through. "Iron Man 2" returned for query
    // "Iron Man" passes the prefix check ("iron man 2" startsWith
    // "iron man"). Articles get stripped before comparison.
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([]))
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          {
            id: 10138,
            title: 'Iron Man 2',
            popularity: 50,
            release_date: '2010-05-07',
          },
        ]),
      );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(10138));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Iron Man', year: 2010, destination: 'nest' }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ index: 0, status: 'added', tmdbId: 10138 });
  });

  it('strips leading articles before fallback title match (Avengers vs The Avengers)', async () => {
    // "The Avengers" returned for query "Avengers" should match — both
    // normalise to "avengers" after stripping the leading article.
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([]))
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          {
            id: 24428,
            title: 'The Avengers',
            popularity: 90,
            release_date: '2012-05-04',
          },
        ]),
      );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(24428));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Avengers', year: 2012, destination: 'nest' }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ index: 0, status: 'added', tmdbId: 24428 });
  });

  it('sanitises Prisma errors before sending to client', async () => {
    // Real Prisma errors leak SQL field names and raw codes — should be
    // mapped to a friendly summary, not echoed verbatim.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1, title: 'X' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the fields: (`tmdbId`,`mediaType`)',
        { code: 'P2002', clientVersion: 'test' },
      ),
    );

    const res = await POST(
      makeRequest({
        items: [{ title: 'X', year: 2020, destination: 'nest' }],
      }),
    );
    const events = await drainSse(res);

    const payload = events[0].data as { error?: string };
    expect(payload.error).not.toMatch(/prisma/i);
    expect(payload.error).not.toMatch(/Unique constraint/);
    expect(payload.error).toMatch(/Database error/i);
  });

  it('does NOT retry without year when first pass succeeded', async () => {
    // Sanity: we don't burn an extra TMDB call when the first pass
    // already found a match.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 60001, title: 'Inception' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(60001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Inception', year: 2010, destination: 'nest' },
        ],
      }),
    );
    // Drain the SSE stream so `findTmdbMovieMatch` (which now also awaits
    // a cache lookup before searching) actually runs to completion.
    await drainSse(res);

    expect(searchMovieByTitle).toHaveBeenCalledTimes(1);
  });

  it('accepts low-vote-count candidate when year is provided (lenient threshold)', async () => {
    // Real-world case: niche documentary "The Real Peaky Blinders" 2022
    // has only a handful of votes on TMDB. With strict thresholds it'd be
    // rejected; with year present we relax and accept. Movie equivalent of
    // the previous TV-shaped test now that folder import is movie-only.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 200001, title: 'Niche Documentary', vote_count: 3, popularity: 1.2 },
      ]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(200001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Niche Documentary', year: 2022, destination: 'nest' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 200001,
    });
  });

  it('picks highest-popularity candidate among quality-passing ones', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 100, title: 'Old', popularity: 5 },
        { id: 200, title: 'New', popularity: 80 },
        { id: 300, title: 'Mid', popularity: 30 },
      ]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(200));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Ambig', year: 2020, destination: 'nest' }],
      }),
    );
    await drainSse(res);

    expect(getOrCreateMediaItem).toHaveBeenCalledWith(200, 'movie');
  });

  it('reports failed when TMDB search throws', async () => {
    vi.mocked(searchMovieByTitle).mockRejectedValueOnce(
      new TmdbHttpError(502, '/search/movie?query=X&year=2020'),
    );

    const res = await POST(
      makeRequest({
        items: [{ title: 'X', year: 2020, destination: 'nest' }],
      }),
    );

    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'failed',
    });
    // Sanitised — raw "TMDb request failed: 502" maps to a friendly summary.
    expect((events[0].data as any).error).toMatch(/TMDB lookup failed/i);
    expect(events[events.length - 1]).toMatchObject({
      event: 'done',
      data: { failed: 1 },
    });
  });

  it('classifies P2002 unique-violation race as already-in-library', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    // Simulate concurrent insert from another task — findUnique saw nothing,
    // but by the time create runs another task already wrote the row.
    vi.mocked(prisma.userMedia.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    const res = await POST(
      makeRequest({
        items: [{ title: 'Inception', year: 2010, destination: 'nest' }],
      }),
    );

    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'already-in-library',
      tmdbId: 1001,
    });
    expect(events[events.length - 1]).toMatchObject({
      event: 'done',
      data: { added: 0, alreadyInLibrary: 1, failed: 0 },
    });
  });

  it('passes destination through to UserMedia.inWishList flag', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 5000, title: 'Test' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(5000));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Test', year: 2020, destination: 'wishlist' }],
      }),
    );
    // Drain the stream — ReadableStream.start() runs lazily on first read,
    // so without this the per-item processing never executes.
    await drainSse(res);

    expect(prisma.userMedia.create).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        mediaItemId: 'mi_5000_movie',
        inWatchList: true,
        inWishList: true,
        bucketEnteredAt: expect.any(Date),
      },
    });
  });
});

// ── Movie-only contract ──────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import — movie-only contract', () => {
  it('TV search is gated to the movie-no-match path only', async () => {
    // Movie-first contract: searchTvByTitle runs ONLY when both movie
    // passes return nothing. DB-first hits, Pass 1 movie hits, and
    // pre-resolved tmdbIds must short-circuit before TV ever runs.
    //   item A → DB-first hit         (no movie call, no TV call)
    //   item B → Pass 1 movie hit     (movie call, no TV call)
    //   item C → both passes empty    (movie calls, then ONE TV call)
    //   item D → pre-resolved tmdbId  (no movie call, no TV call)
    vi.mocked(findMovieByTitleYear)
      .mockResolvedValueOnce({ status: 'matched', id: 'mi_a', tmdbId: 1, title: 'A', matchConfidence: 'high', matchedYear: 2020 })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([{ id: 2, title: 'B' }]))
      .mockResolvedValueOnce(makeTmdbSearchResult([]))
      .mockResolvedValueOnce(makeTmdbSearchResult([]));
    vi.mocked(searchTvByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(getOrCreateMediaItem)
      .mockResolvedValueOnce(makeMediaItem(1))
      .mockResolvedValueOnce(makeMediaItem(2))
      .mockResolvedValueOnce(makeMediaItem(7777));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValue({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'A', year: 2020, destination: 'nest' },
          { title: 'B', year: 2021, destination: 'nest' },
          { title: 'C', year: 2022, destination: 'nest' },
          { title: 'D', destination: 'nest', tmdbId: 7777 },
        ],
      }),
    );
    await drainSse(res);

    // Exactly ONE TV call, only for the no-movie-match item.
    expect(searchTvByTitle).toHaveBeenCalledTimes(1);
    expect(searchTvByTitle).toHaveBeenCalledWith('C', 2022);
  });

  it('always calls getOrCreateMediaItem with mediaType="movie"', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    await POST(
      makeRequest({
        items: [
          { title: 'Inception', year: 2010, destination: 'nest' },
        ],
      }),
    ).then(drainSse);

    expect(getOrCreateMediaItem).toHaveBeenCalledWith(1001, 'movie');
  });
});

// ── ±1 year tolerance ────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import — ±1 year tolerance', () => {
  it('DB-first ±1-year hit imports successfully without TMDB call', async () => {
    // Mirrors preview behaviour: helper returns matchConfidence='medium'
    // for ±1 hits. Import doesn't expose matchConfidence in its response,
    // but the resolved tmdbId is the same one preview returned, so the
    // import flow proceeds against the cached MediaItem.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'medium',
      matchedYear: 2021,
    });
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(9001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'Cached Movie', year: 2020, destination: 'nest' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 9001,
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(getOrCreateMediaItem).toHaveBeenCalledWith(9001, 'movie');
  });

  it('TMDB Pass 1 hit (year-filtered) makes a single TMDB call', async () => {
    // Verifies the "no extra TMDB calls" acceptance criterion when Pass 1
    // already finds a match.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([{ id: 1001, title: 'Inception' }]),
    );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [{ title: 'Inception', year: 2010, destination: 'nest' }],
      }),
    );
    await drainSse(res);

    expect(searchMovieByTitle).toHaveBeenCalledTimes(1);
    expect(searchMovieByTitle).toHaveBeenCalledWith('Inception', 2010);
  });

  it('TMDB ±1-year fallback (Pass 2) imports successfully', async () => {
    // User's filename year is 2024; TMDB has the title under 2025
    // (release-bumped). Pass 1 empty; Pass 2 returns the bumped candidate
    // with release_date in ±1 of input year.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 50001, title: 'The Life of Chuck', release_date: '2025-06-06' },
        ]),
      );
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(50001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'The Life of Chuck', year: 2024, destination: 'nest' },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 50001,
    });
    expect(searchMovieByTitle).toHaveBeenCalledTimes(2);
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(1, 'The Life of Chuck', 2024);
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(2, 'The Life of Chuck');
  });

  it('TMDB Pass 2 rejects candidates outside ±1 year (no-match)', async () => {
    // Pass 1 empty. Pass 2 returns a 2015 candidate against payload year
    // 2020 — distance 5, outside ±1 — so the helper returns null.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(makeTmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        makeTmdbSearchResult([
          { id: 99999, title: 'Old Movie', release_date: '2015-04-01' },
        ]),
      );

    const res = await POST(
      makeRequest({
        items: [{ title: 'Old Movie', year: 2020, destination: 'nest' }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ index: 0, status: 'no-match' });
    expect(getOrCreateMediaItem).not.toHaveBeenCalled();
  });
});

// ── Ambiguity handling ───────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import — ambiguity', () => {
  it('blocks DB-first ambiguous row when no tmdbId is supplied', async () => {
    // The helper returned multiple cached candidates the user must choose
    // between. The dialog should have surfaced the picker in preview;
    // arriving at import without a tmdbId means the user didn't pick.
    // Server bails with a friendly error instead of guessing.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({
      status: 'ambiguous',
      candidates: [
        { id: 'mi_a', tmdbId: 100, title: 'Same', year: 2020 },
        { id: 'mi_b', tmdbId: 200, title: 'Same', year: 2020 },
      ],
    });

    const res = await POST(
      makeRequest({
        items: [{ title: 'Same', year: 2020, destination: 'nest' }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'failed',
      error: expect.stringMatching(/multiple possible matches/i),
    });
    expect(getOrCreateMediaItem).not.toHaveBeenCalled();
    expect(prisma.userMedia.create).not.toHaveBeenCalled();
  });

  it('blocks TMDB ambiguous row when no tmdbId is supplied', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(null);
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      makeTmdbSearchResult([
        { id: 1, title: 'Title', popularity: 100 },
        { id: 2, title: 'Title', popularity: 80 },
      ]),
    );

    const res = await POST(
      makeRequest({
        items: [{ title: 'Title', year: 2020, destination: 'nest' }],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'failed',
      error: expect.stringMatching(/multiple possible matches/i),
    });
    expect(getOrCreateMediaItem).not.toHaveBeenCalled();
  });

  it('imports successfully when the user picks a candidate (tmdbId forwarded)', async () => {
    // The dialog forwards the user's picked tmdbId on the import payload.
    // Server takes the pre-resolved tmdbId path — DB-first / TMDB resolution
    // is skipped entirely, so the ambiguity never re-surfaces.
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(200));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          {
            title: 'Same',
            year: 2020,
            destination: 'nest',
            tmdbId: 200, // ← user's pick from the ambiguity dropdown
          },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 200,
    });
    expect(findMovieByTitleYear).not.toHaveBeenCalled();
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(getOrCreateMediaItem).toHaveBeenCalledWith(200, 'movie');
  });
});

// ── matchedTitle / matchedYear forwarding (pre-resolved path) ───────────────

describe('POST /api/movies/bulk-import — matchedTitle/matchedYear', () => {
  it('forwards client-supplied matchedTitle to the SSE result', async () => {
    // Dialog → import payload includes matchedTitle from preview. Server
    // surfaces it in the per-item result so the import progress log can
    // show "added: Inception" without a fresh TMDB fetch.
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          {
            title: 'inception',
            year: 2010,
            destination: 'nest',
            tmdbId: 1001,
            matchedTitle: 'Inception',
            matchedYear: 2010,
          },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 1001,
      matchedTitle: 'Inception',
      matchedYear: 2010,
    });
    // No TMDB calls — the title was supplied by the dialog.
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(searchTvByTitle).not.toHaveBeenCalled();
  });

  it('forwards user-picked candidate title for ambiguous rows', async () => {
    // Dialog: user picked "Same Title (2020)" with tmdbId=200 from the
    // ambiguous dropdown. The dialog forwards the picked candidate's
    // title and year as matchedTitle/matchedYear. Server echoes them.
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(200));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          {
            title: 'Same',
            year: 2020,
            destination: 'nest',
            tmdbId: 200, // user's pick from the dropdown
            matchedTitle: 'Same Title',
            matchedYear: 2020,
          },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 200,
      matchedTitle: 'Same Title',
      matchedYear: 2020,
    });
    expect(findMovieByTitleYear).not.toHaveBeenCalled();
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('falls back to cached MediaItem.title when payload omits matchedTitle', async () => {
    // Pre-resolved tmdbId without matchedTitle: server reads the catalog
    // row (which getOrCreateMediaItem just produced from cache) and uses
    // its `title` / `releaseDate` to populate the SSE result. No extra
    // TMDB fetch.
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce({
      id: 'mi_1001',
      tmdbId: 1001,
      mediaType: 'movie',
      title: 'Inception',
      releaseDate: '2010-07-16',
    } as any);
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    const res = await POST(
      makeRequest({
        items: [
          {
            // No matchedTitle / matchedYear supplied.
            title: 'inception',
            year: 2010,
            destination: 'nest',
            tmdbId: 1001,
          },
        ],
      }),
    );
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 1001,
      matchedTitle: 'Inception', // from MediaItem.title
      matchedYear: 2010, // from MediaItem.releaseDate
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('does not introduce extra TMDB calls just to populate matchedTitle', async () => {
    // Sweep: pre-resolved path with various combinations of supplied
    // metadata. None should hit TMDB (search or details) just to fill
    // in matchedTitle.
    vi.mocked(getOrCreateMediaItem).mockResolvedValue({
      id: 'mi_x',
      tmdbId: 1,
      mediaType: 'movie',
      title: 'X',
      releaseDate: '2020-01-01',
    } as any);
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValue({} as any);

    const res = await POST(
      makeRequest({
        items: [
          { title: 'A', year: 2020, destination: 'nest', tmdbId: 1 }, // no matched* supplied
          { title: 'B', year: 2020, destination: 'nest', tmdbId: 2, matchedTitle: 'B-canon' },
          { title: 'C', year: 2020, destination: 'nest', tmdbId: 3, matchedYear: 2019 },
        ],
      }),
    );
    await drainSse(res);

    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(searchTvByTitle).not.toHaveBeenCalled();
  });

  it('rejects payloads with malformed matchedTitle (must be non-empty string)', async () => {
    const res = await POST(
      makeRequest({
        items: [
          {
            title: 'X',
            year: 2020,
            destination: 'nest',
            tmdbId: 1,
            matchedTitle: 42, // wrong type
          },
        ],
      }),
    );
    expect(res.status).toBe(400);
  });

  it('rejects payloads with matchedYear outside [1888, 2100]', async () => {
    const res = await POST(
      makeRequest({
        items: [
          {
            title: 'X',
            year: 2020,
            destination: 'nest',
            tmdbId: 1,
            matchedYear: 1700, // out of range
          },
        ],
      }),
    );
    expect(res.status).toBe(400);
  });

  it('uses tmdbId + movie identity even when matchedTitle differs from title', async () => {
    // Identity must remain (tmdbId, mediaType='movie'). Even if the
    // dialog forwards a wildly different matchedTitle, getOrCreateMediaItem
    // is called with the supplied tmdbId only — matchedTitle is purely
    // informational.
    vi.mocked(getOrCreateMediaItem).mockResolvedValueOnce(makeMediaItem(7777));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    vi.mocked(prisma.userMedia.create).mockResolvedValueOnce({} as any);

    await POST(
      makeRequest({
        items: [
          {
            title: 'whatever',
            year: 2020,
            destination: 'nest',
            tmdbId: 7777,
            matchedTitle: 'Completely Unrelated Title',
            matchedYear: 1999,
          },
        ],
      }),
    ).then(drainSse);

    expect(getOrCreateMediaItem).toHaveBeenCalledWith(7777, 'movie');
    expect(getOrCreateMediaItem).toHaveBeenCalledTimes(1);
  });
});
