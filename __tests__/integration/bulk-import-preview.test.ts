import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { ORIGIN, signedInAs, notSignedIn, jsonRequest } from '../helpers/route-call';
import { drainSse, tmdbSearchResult } from '../helpers/bulk-import-stream';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
// What the limit answers is the test's to say: null (go on), the 429, or
// the 503 of a limit that could not be checked.
vi.mock('@/lib/rate-limit', () => ({ limitRefusal: vi.fn() }));
vi.mock('@/lib/request-security', () => ({ isSameOrigin: vi.fn() }));
// The TMDB boundary: the two search calls are replaced. importOriginal keeps
// the real `TmdbHttpError` class, so a test can make a search fail the way
// the TMDB client does.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  searchMovieByTitle: vi.fn(),
  searchTvByTitle: vi.fn(),
}));
// Partial mock: `findMovieByTitleYear` is a plain mock, so each test says
// what the catalog lookup answered. `findTmdbMovieMatch` stays real and runs
// on the replaced TMDB search: here it only produces each kind of outcome
// for the route to answer. The rules of both matchers (passes, floors, year
// tolerance, ambiguity, the search cache) are tested directly in
// __tests__/unit/bulk-import-matcher.test.ts - not here.
vi.mock('@/lib/media-item-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/media-item-service')>(),
  findMovieByTitleYear: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: { findUnique: vi.fn() },
    userMedia: { findUnique: vi.fn() },
    tmdbSearchCache: { findUnique: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
  },
}));

import { POST } from '@/app/api/movies/bulk-import/preview/route';
import { limitRefusal } from '@/lib/rate-limit';
import { isSameOrigin } from '@/lib/request-security';
import { searchMovieByTitle, searchTvByTitle, TmdbHttpError } from '@/lib/tmdb';
import { findMovieByTitleYear } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';

const USER_ID = 'user_test_abc';
const PATH = '/api/movies/bulk-import/preview';

const makeRequest = (body: unknown) => jsonRequest('POST', PATH, body);

// What the catalog lookup answers for a movie it has, under the year asked for.
const CACHED_MOVIE = {
  status: 'matched',
  id: 'mi_cached',
  tmdbId: 9001,
  title: 'Cached Movie',
  matchConfidence: 'high',
  matchedYear: 2020,
} as const;

// Unless a test says otherwise: signed in, from the app's own pages, within
// the limit - and the title is nowhere yet: not found by the catalog lookup,
// no catalog row for a TMDB match, not in the user's library.
beforeEach(() => {
  vi.clearAllMocks();
  signedInAs(USER_ID);
  vi.mocked(isSameOrigin).mockReturnValue(true);
  vi.mocked(limitRefusal).mockResolvedValue(null);
  vi.mocked(findMovieByTitleYear).mockResolvedValue(null);
  vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
  // The TMDB search cache always misses here (its own tests are in the unit
  // file). `delete` needs a default Promise return so the helper's
  // fire-and-forget `.catch()` doesn't blow up on an unset mock.
  vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.tmdbSearchCache.upsert, { partial: true }).mockResolvedValue({});
  vi.mocked(prisma.tmdbSearchCache.delete, { partial: true }).mockResolvedValue({});
});

// ── Gating ───────────────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — gating', () => {
  it('rejects unauthenticated with 401', async () => {
    notSignedIn();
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
      new NextResponse(JSON.stringify({ error: 'Too many requests' }), { status: 429 }),
    );
    const res = await POST(makeRequest({ items: [] }));
    expect(res.status).toBe(429);
  });

  it('returns 503 when the limit could not be checked', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(
      new NextResponse(JSON.stringify({ error: 'Temporarily unavailable. Please try again later.' }), { status: 503 }),
    );
    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020 }] }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Temporarily unavailable. Please try again later.' });
  });

  it('rate-limit key is per-user and distinct from bulk-import', async () => {
    await POST(makeRequest({ items: [{ title: 'X', year: 2020 }] }));
    expect(limitRefusal).toHaveBeenCalledWith({ scope: 'bulk-import-preview', id: USER_ID }, 3, 60_000);
  });
});

// ── Validation ───────────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — validation', () => {
  it('rejects a body that is null', async () => {
    const res = await POST(makeRequest(null));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Body.items must be an array' });
  });

  it('rejects malformed JSON', async () => {
    const res = await POST(new Request(`${ORIGIN}${PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    }));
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

    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, mediaType: 'tv' }] }));
    expect(res.status).toBe(200);
    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 555,
    });
    expect(findMovieByTitleYear).toHaveBeenCalledWith('X', 2020);
  });

  it('rejects item with year missing', async () => {
    const res = await POST(makeRequest({ items: [{ title: 'X' }] }));
    expect(res.status).toBe(400);
  });
});

// ── DB-first matching ────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — DB-first match', () => {
  it('cache hit short-circuits TMDB search and uses the cached MediaItem', async () => {
    // Helper resolves to a CachedMovieMatch — neither TMDB nor the post-TMDB
    // MediaItem.findUnique should run. UserMedia is still consulted for the
    // alreadyIn classification.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(CACHED_MOVIE);

    const res = await POST(makeRequest({ items: [{ title: 'Cached Movie', year: 2020 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      tmdbId: 9001,
      matchedTitle: 'Cached Movie',
      alreadyIn: null,
    });
    expect(findMovieByTitleYear).toHaveBeenCalledWith('Cached Movie', 2020);
    // The TMDB matcher is not reached at all: no search cache read, no
    // movie search, no TV search.
    expect(prisma.tmdbSearchCache.findUnique).not.toHaveBeenCalled();
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(searchTvByTitle).not.toHaveBeenCalled();
    expect(prisma.mediaItem.findUnique).not.toHaveBeenCalled();
    // UserMedia is consulted with the cached MediaItem.id directly.
    expect(prisma.userMedia.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId_mediaItemId: { userId: USER_ID, mediaItemId: 'mi_cached' } },
    }));
  });

  it('cache hit + UserMedia in nest reports alreadyIn=nest', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(CACHED_MOVIE);
    vi.mocked(prisma.userMedia.findUnique, { partial: true }).mockResolvedValueOnce({ inWishList: false });

    const res = await POST(makeRequest({ items: [{ title: 'Cached Movie', year: 2020 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 9001,
      alreadyIn: 'nest',
    });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('cache hit + UserMedia in wishlist reports alreadyIn=wishlist', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(CACHED_MOVIE);
    vi.mocked(prisma.userMedia.findUnique, { partial: true }).mockResolvedValueOnce({ inWishList: true });

    const res = await POST(makeRequest({ items: [{ title: 'Cached Movie', year: 2020 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      alreadyIn: 'wishlist',
    });
  });

  it('cache miss falls back to TMDB movie search', async () => {
    // Default mock — findMovieByTitleYear returns null (set in beforeEach).
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));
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
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValueOnce(null);

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));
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
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValueOnce({ id: 'mi_1001' });
    vi.mocked(prisma.userMedia.findUnique, { partial: true }).mockResolvedValueOnce({ inWishList: false });

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      tmdbId: 1001,
      alreadyIn: 'nest',
    });
  });

  it('returns alreadyIn=wishlist when UserMedia.inWishList=true', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValueOnce({ id: 'mi_1001' });
    vi.mocked(prisma.userMedia.findUnique, { partial: true }).mockResolvedValueOnce({ inWishList: true });

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'matched',
      alreadyIn: 'wishlist',
    });
  });

  it('reports no-match when the TMDB matcher finds nothing usable', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 9999, title: 'Generic', vote_count: 0, popularity: 0.1 }]));

    const res = await POST(makeRequest({ items: [{ title: 'Generic', year: 2020 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toEqual({ index: 0, status: 'no-match' });
    expect(prisma.mediaItem.findUnique).not.toHaveBeenCalled();
  });

  it('reports the row as failed when the TMDB search fails', async () => {
    vi.mocked(searchMovieByTitle).mockRejectedValueOnce(
      new TmdbHttpError(503, '/search/movie'),
    );

    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020 }] }));
    const events = await drainSse(res);

    // The stream itself is fine: the failure belongs to the row.
    expect(res.status).toBe(200);
    expect(events[0].data).toMatchObject({ index: 0, status: 'failed' });
    expect(events[events.length - 1]).toMatchObject({
      event: 'done',
      data: { matched: 0, noMatch: 0, failed: 1 },
    });
    expect(prisma.mediaItem.findUnique).not.toHaveBeenCalled();
  });

  it('preview never writes to MediaItem or UserMedia', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValueOnce({ id: 'mi_1001' });

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));
    await drainSse(res);

    // Documents the read-only contract: only `findUnique` calls + the DB-
    // first helper, never `create` or `upsert`. Compile-time check (no
    // `create` mock = error if the route tried to call it).
    expect(prisma.mediaItem.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.userMedia.findUnique).toHaveBeenCalledTimes(1);
  });

  it('emits final summary with bucketed counts', async () => {
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(tmdbSearchResult([{ id: 1, title: 'A' }]))
      .mockResolvedValueOnce(tmdbSearchResult([{ id: 2, title: 'B' }]))
      .mockResolvedValueOnce(tmdbSearchResult([])); // no-match
    vi.mocked(prisma.mediaItem.findUnique, { partial: true })
      .mockResolvedValueOnce({ id: 'mi_1' })
      .mockResolvedValueOnce({ id: 'mi_2' });
    vi.mocked(prisma.userMedia.findUnique, { partial: true })
      .mockResolvedValueOnce({ inWishList: false }) // alreadyIn=nest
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
  it('looks up MediaItem with mediaType="movie" hardcoded', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));
    // Drain the SSE stream — ReadableStream.start() runs lazily on first
    // read, so without this the per-item processing never executes and the
    // findUnique call never happens.
    await drainSse(res);

    expect(prisma.mediaItem.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { tmdbId_mediaType: { tmdbId: 1001, mediaType: 'movie' } },
    }));
  });
});

// ── Year mismatch flag ───────────────────────────────────────────────────────
// The matchers only say 'medium' and give the year of the match. Turning
// that into matchReason='year mismatch' is the route's part.

describe('POST /api/movies/bulk-import/preview - year mismatch flag', () => {
  it('DB-first match one year off is reported as medium with matchReason="year mismatch"', async () => {
    // The dialog flags medium-confidence rows so the user double-checks
    // they weren't rescued by year tolerance from a real mismatch.
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce({ ...CACHED_MOVIE, matchConfidence: 'medium', matchedYear: 2021 });

    const res = await POST(makeRequest({ items: [{ title: 'Cached Movie', year: 2020 }] }));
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

  it('surfaces matchedYear in the response so the dialog can show "input → matched"', async () => {
    // Pass 2 hit at year+1: matchedYear should be the candidate's release
    // year, not the input year. Lets the dialog render the mismatch
    // without overwriting the user's editable year input.
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(tmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        tmdbSearchResult([
          { id: 50001, title: 'The Life of Chuck', release_date: '2025-06-06' },
        ]),
      );

    const res = await POST(makeRequest({ items: [{ title: 'The Life of Chuck', year: 2024 }] }));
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
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      matchConfidence: 'high',
    });
    expect(events[0].data).not.toHaveProperty('matchReason');
  });
});

// ── Ambiguous and title-mismatch rows ────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview - ambiguous and title-mismatch rows', () => {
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

    const res = await POST(makeRequest({ items: [{ title: 'Same Title', year: 2020 }] }));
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

  it('TMDB ambiguous result surfaces candidates and matchReason="ambiguous"', async () => {
    // Two same-titled, similarly popular films: the TMDB matcher answers
    // 'ambiguous' and the route forwards its candidates, as for the
    // DB-first case above.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      tmdbSearchResult([
        { id: 1, title: 'Title', popularity: 100 },
        { id: 2, title: 'Title', popularity: 80 },
      ]),
    );

    const res = await POST(makeRequest({ items: [{ title: 'Title', year: 2020 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'ambiguous',
      matchConfidence: 'low',
      matchReason: 'ambiguous',
      candidates: [
        { tmdbId: 1, title: 'Title', year: 2020 },
        { tmdbId: 2, title: 'Title', year: 2020 },
      ],
    });
    expect(events[0].data).not.toHaveProperty('tmdbId');
  });

  it('TMDB title-mismatch reports matchConfidence="low" + matchReason="title mismatch"', async () => {
    // "Iron Man" 2010 finds only "Iron Man 2": the TMDB matcher takes it as
    // a low-confidence title mismatch, and the route keeps that reason so
    // the dialog can flag the row.
    vi.mocked(searchMovieByTitle)
      .mockResolvedValueOnce(tmdbSearchResult([])) // Pass 1: empty
      .mockResolvedValueOnce(
        tmdbSearchResult([
          { id: 10138, title: 'Iron Man 2', release_date: '2010-05-07', popularity: 50 },
        ]),
      );

    const res = await POST(makeRequest({ items: [{ title: 'Iron Man', year: 2010 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 10138,
      matchConfidence: 'low',
      matchReason: 'title mismatch',
    });
  });
});

// ── TV fallback ──────────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import/preview — TV fallback', () => {
  // When the TV search runs and what it accepts is the matcher's part (see
  // the unit file). Here: the route passes the matcher's 'tv fallback'
  // reason on, so the dialog can warn the user that this title belongs to
  // TMDB's TV catalog.

  it('a TV-fallback match is reported with matchReason="tv fallback" (The Langoliers)', async () => {
    // Pass 1 (year-filtered) — no movie hits.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    // Pass 2 (no-year) — also no movie hits → fall through to TV.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce({ results: [] });
    vi.mocked(searchTvByTitle).mockResolvedValueOnce(
      tmdbSearchResult([
        { id: 9001, name: 'The Langoliers', first_air_date: '1995-05-14' },
      ]),
    );

    const res = await POST(makeRequest({ items: [{ title: 'Langoliers', year: 1995 }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      status: 'matched',
      tmdbId: 9001,
      matchedTitle: 'The Langoliers',
      matchedYear: 1995,
      matchConfidence: 'medium',
      matchReason: 'tv fallback',
    });
  });
});
