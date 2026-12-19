import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextResponse } from 'next/server';
import { ORIGIN, signedInAs, notSignedIn, jsonRequest } from '../helpers/route-call';
import { drainSse, tmdbSearchResult, type SseEvent } from '../helpers/bulk-import-stream';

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
// Partial mock: `findMovieByTitleYear` and `getOrCreateMediaItem` are plain
// mocks, so each test says what the catalog answered. `findTmdbMovieMatch`
// stays real and runs on the replaced TMDB search: here it only produces
// each kind of outcome for the route to answer. The rules of both matchers
// (passes, floors, year tolerance, ambiguity, the search cache) are tested
// directly in __tests__/unit/bulk-import-matcher.test.ts - not here.
vi.mock('@/lib/media-item-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/media-item-service')>(),
  getOrCreateMediaItem: vi.fn(),
  findMovieByTitleYear: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    userMedia: { findUnique: vi.fn(), create: vi.fn() },
    tmdbSearchCache: { findUnique: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
  },
}));

import { POST } from '@/app/api/movies/bulk-import/route';
import { limitRefusal } from '@/lib/rate-limit';
import { isSameOrigin } from '@/lib/request-security';
import { searchMovieByTitle, searchTvByTitle, TmdbHttpError } from '@/lib/tmdb';
import { getOrCreateMediaItem, findMovieByTitleYear } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';

const USER_ID = 'user_test_abc';
const PATH = '/api/movies/bulk-import';

const makeRequest = (body: unknown) => jsonRequest('POST', PATH, body);

// The catalog row `getOrCreateMediaItem` answers with.
const makeMediaItem = (tmdbId: number) => ({ id: `mi_${tmdbId}_movie`, tmdbId, mediaType: 'movie' });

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
// the limit; the catalog lookup does not find the title; it is not in the
// user's library yet, and adding it there works.
beforeEach(() => {
  vi.clearAllMocks();
  signedInAs(USER_ID);
  vi.mocked(isSameOrigin).mockReturnValue(true);
  vi.mocked(limitRefusal).mockResolvedValue(null);
  vi.mocked(findMovieByTitleYear).mockResolvedValue(null);
  vi.mocked(prisma.userMedia.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.userMedia.create, { partial: true }).mockResolvedValue({});
  // The TMDB search cache always misses here (its own tests are in the unit
  // file), so the real `findTmdbMovieMatch` goes on to the
  // `searchMovieByTitle` mock. `delete` needs a default Promise return so
  // the helper's fire-and-forget `.catch()` chain doesn't throw on an unset
  // mock.
  vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.tmdbSearchCache.upsert, { partial: true }).mockResolvedValue({});
  vi.mocked(prisma.tmdbSearchCache.delete, { partial: true }).mockResolvedValue({});
});

// ── Auth / origin / rate limit ───────────────────────────────────────────────

describe('POST /api/movies/bulk-import — gating', () => {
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
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('returns 429 when rate-limited', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(
      new NextResponse(JSON.stringify({ error: 'Too many requests' }), { status: 429 }),
    );

    const res = await POST(makeRequest({ items: [] }));

    expect(res.status).toBe(429);
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('returns 503 when the limit could not be checked, and imports nothing', async () => {
    vi.mocked(limitRefusal).mockResolvedValueOnce(
      new NextResponse(JSON.stringify({ error: 'Temporarily unavailable. Please try again later.' }), { status: 503 }),
    );

    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'nest' }] }));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Temporarily unavailable. Please try again later.' });
    expect(searchMovieByTitle).not.toHaveBeenCalled();
  });

  it('rate-limit key is per-user', async () => {
    await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'nest' }] }));

    expect(limitRefusal).toHaveBeenCalledWith({ scope: 'bulk-import', id: USER_ID }, 1, 60_000);
  });
});

// ── Body validation ──────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import — validation', () => {
  it('rejects a body that is null', async () => {
    const res = await POST(makeRequest(null));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Body.items must be an array' });
  });

  it('rejects malformed JSON', async () => {
    const req = new Request(`${ORIGIN}${PATH}`, {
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
    const res = await POST(makeRequest({ items: [{ year: 2020, destination: 'nest' }] }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/invalid item at index 0/i);
  });

  it('rejects item with empty title', async () => {
    const res = await POST(makeRequest({ items: [{ title: '   ', year: 2020, destination: 'nest' }] }));

    expect(res.status).toBe(400);
  });

  it('ignores stray mediaType on the wire (server hardcodes movie)', async () => {
    // The slimmed contract no longer reads `mediaType`. Legacy clients
    // that still send `mediaType: 'tv'` (or anything else) must not break
    // — the server silently treats every item as a movie and the import
    // proceeds.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1234, title: 'Stray' }]));
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(1234));

    const res = await POST(makeRequest({ items: [{ title: 'Stray', year: 2020, mediaType: 'tv', destination: 'nest' }] }));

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
    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'archive' }] }));

    expect(res.status).toBe(400);
  });

  it('rejects item with year out of range', async () => {
    const res = await POST(makeRequest({ items: [{ title: 'X', year: 1500, destination: 'nest' }] }));

    expect(res.status).toBe(400);
  });

  it('rejects item without year (year required when no tmdbId supplied)', async () => {
    // Year is required at the validation layer when no pre-resolved
    // tmdbId is supplied. Disambiguates same-name reboots and gates the
    // DB-first lookup.
    const res = await POST(makeRequest({ items: [{ title: 'X', destination: 'nest' }] }));

    expect(res.status).toBe(400);
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(findMovieByTitleYear).not.toHaveBeenCalled();
  });

  it('accepts item without year when tmdbId is supplied', async () => {
    // Pre-resolved tmdbId path skips both DB-first and TMDB, so year isn't
    // needed.
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(1234));

    const res = await POST(makeRequest({ items: [{ title: 'X', destination: 'nest', tmdbId: 1234 }] }));

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
  });
});

// ── DB-first matching ────────────────────────────────────────────────────────

describe('POST /api/movies/bulk-import — DB-first match', () => {
  it('cache hit short-circuits TMDB and imports the cached movie', async () => {
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(CACHED_MOVIE);
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(9001));

    const res = await POST(makeRequest({ items: [{ title: 'Cached Movie', year: 2020, destination: 'nest' }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'added',
      tmdbId: 9001,
      matchedTitle: 'Cached Movie',
      matchedYear: 2020,
    });
    expect(findMovieByTitleYear).toHaveBeenCalledWith('Cached Movie', 2020);
    // The TMDB matcher is not reached at all: no search cache read, no
    // movie search, no TV search.
    expect(prisma.tmdbSearchCache.findUnique).not.toHaveBeenCalled();
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(searchTvByTitle).not.toHaveBeenCalled();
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
    vi.mocked(findMovieByTitleYear).mockResolvedValueOnce(CACHED_MOVIE);
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(9001));
    vi.mocked(prisma.userMedia.findUnique, { partial: true }).mockResolvedValueOnce({ id: 'um_existing' });

    const res = await POST(makeRequest({ items: [{ title: 'Cached Movie', year: 2020, destination: 'wishlist' }] }));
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
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(1001));

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010, destination: 'nest' }] }));
    const events = await drainSse(res);

    expect(events[0].data).toMatchObject({ status: 'added', tmdbId: 1001 });
    expect(findMovieByTitleYear).toHaveBeenCalledTimes(1);
    expect(searchMovieByTitle).toHaveBeenCalledWith('Inception', 2010);
    expect(getOrCreateMediaItem).toHaveBeenCalledWith(1001, 'movie');
  });

  it('pre-resolved tmdbId skips both DB-first and TMDB', async () => {
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(7777));

    const res = await POST(makeRequest({ items: [{ title: 'Cached', year: 2020, destination: 'nest', tmdbId: 7777 }] }));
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
      .mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]))
      .mockResolvedValueOnce(tmdbSearchResult([{ id: 1002, title: 'Memento' }]));
    vi.mocked(getOrCreateMediaItem, { partial: true })
      .mockResolvedValueOnce(makeMediaItem(1001))
      .mockResolvedValueOnce(makeMediaItem(1002));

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
    const indexOf = (event: SseEvent) => (event.data as { index: number }).index;
    const perItem = events.slice(0, 2).sort((a, b) => indexOf(a) - indexOf(b));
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
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique, { partial: true }).mockResolvedValueOnce({ id: 'um_existing' });

    // Conflict policy: title is in Nest, user asked for Wishlist. We
    // do NOT move — the row stays where it is and we just report.
    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010, destination: 'wishlist' }] }));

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

  it('reports no-match when the TMDB matcher finds nothing usable', async () => {
    // The only hit is below the matcher's floors, and nothing is created
    // for a row without a match.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 9999, title: 'Generic Title', vote_count: 0, popularity: 0.1 }]));

    const res = await POST(makeRequest({ items: [{ title: 'Generic Title', year: 2020, destination: 'nest' }] }));

    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({ index: 0, status: 'no-match' });
    expect(getOrCreateMediaItem).not.toHaveBeenCalled();
    expect(events[events.length - 1]).toMatchObject({
      event: 'done',
      data: { added: 0, alreadyInLibrary: 0, noMatch: 1, failed: 0 },
    });
  });

  it('sanitises Prisma errors before sending to client', async () => {
    // Real Prisma errors leak SQL field names and raw codes — should be
    // mapped to a friendly summary, not echoed verbatim.
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1, title: 'X' }]));
    vi.mocked(getOrCreateMediaItem).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the fields: (`tmdbId`,`mediaType`)',
        { code: 'P2002', clientVersion: 'test' },
      ),
    );

    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'nest' }] }));
    const events = await drainSse(res);

    const payload = events[0].data as { error?: string };
    expect(payload.error).not.toMatch(/prisma/i);
    expect(payload.error).not.toMatch(/Unique constraint/);
    expect(payload.error).toMatch(/Database error/i);
  });

  it('reports failed when TMDB search throws', async () => {
    vi.mocked(searchMovieByTitle).mockRejectedValueOnce(
      new TmdbHttpError(502, '/search/movie?query=X&year=2020'),
    );

    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'nest' }] }));

    const events = await drainSse(res);
    expect(events[0].data).toMatchObject({
      index: 0,
      status: 'failed',
    });
    // Sanitised — raw "TMDb request failed: 502" maps to a friendly summary.
    expect(events[0].data).toMatchObject({ error: expect.stringMatching(/TMDB lookup failed/i) });
    expect(events[events.length - 1]).toMatchObject({
      event: 'done',
      data: { failed: 1 },
    });
  });

  it('classifies P2002 unique-violation race as already-in-library', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(1001));
    vi.mocked(prisma.userMedia.findUnique).mockResolvedValueOnce(null);
    // Simulate concurrent insert from another task — findUnique saw nothing,
    // but by the time create runs another task already wrote the row.
    vi.mocked(prisma.userMedia.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    const res = await POST(makeRequest({ items: [{ title: 'Inception', year: 2010, destination: 'nest' }] }));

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
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 5000, title: 'Test' }]));
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(5000));

    const res = await POST(makeRequest({ items: [{ title: 'Test', year: 2020, destination: 'wishlist' }] }));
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
  it('always calls getOrCreateMediaItem with mediaType="movie"', async () => {
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(tmdbSearchResult([{ id: 1001, title: 'Inception' }]));
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(1001));

    await POST(makeRequest({ items: [{ title: 'Inception', year: 2010, destination: 'nest' }] })).then(drainSse);

    expect(getOrCreateMediaItem).toHaveBeenCalledWith(1001, 'movie');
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

    const res = await POST(makeRequest({ items: [{ title: 'Same', year: 2020, destination: 'nest' }] }));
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
    vi.mocked(searchMovieByTitle).mockResolvedValueOnce(
      tmdbSearchResult([
        { id: 1, title: 'Title', popularity: 100 },
        { id: 2, title: 'Title', popularity: 80 },
      ]),
    );

    const res = await POST(makeRequest({ items: [{ title: 'Title', year: 2020, destination: 'nest' }] }));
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
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(200));

    // tmdbId: the user's pick from the ambiguity dropdown.
    const res = await POST(makeRequest({ items: [{ title: 'Same', year: 2020, destination: 'nest', tmdbId: 200 }] }));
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
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(1001));

    const res = await POST(makeRequest({
      items: [{ title: 'inception', year: 2010, destination: 'nest', tmdbId: 1001, matchedTitle: 'Inception', matchedYear: 2010 }],
    }));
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
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(200));

    // tmdbId: the user's pick from the dropdown.
    const res = await POST(makeRequest({
      items: [{ title: 'Same', year: 2020, destination: 'nest', tmdbId: 200, matchedTitle: 'Same Title', matchedYear: 2020 }],
    }));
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
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce({
      id: 'mi_1001',
      tmdbId: 1001,
      mediaType: 'movie',
      title: 'Inception',
      releaseDate: '2010-07-16',
    });

    // No matchedTitle / matchedYear supplied.
    const res = await POST(makeRequest({ items: [{ title: 'inception', year: 2010, destination: 'nest', tmdbId: 1001 }] }));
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
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValue({
      id: 'mi_x',
      tmdbId: 1,
      mediaType: 'movie',
      title: 'X',
      releaseDate: '2020-01-01',
    });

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
    // 42: the wrong type.
    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'nest', tmdbId: 1, matchedTitle: 42 }] }));
    expect(res.status).toBe(400);
  });

  it('rejects payloads with matchedYear outside [1888, 2100]', async () => {
    // 1700: out of range.
    const res = await POST(makeRequest({ items: [{ title: 'X', year: 2020, destination: 'nest', tmdbId: 1, matchedYear: 1700 }] }));
    expect(res.status).toBe(400);
  });

  it('uses tmdbId + movie identity even when matchedTitle differs from title', async () => {
    // Identity must remain (tmdbId, mediaType='movie'). Even if the
    // dialog forwards a wildly different matchedTitle, getOrCreateMediaItem
    // is called with the supplied tmdbId only — matchedTitle is purely
    // informational.
    vi.mocked(getOrCreateMediaItem, { partial: true }).mockResolvedValueOnce(makeMediaItem(7777));

    await POST(makeRequest({
      items: [{ title: 'whatever', year: 2020, destination: 'nest', tmdbId: 7777, matchedTitle: 'Completely Unrelated Title', matchedYear: 1999 }],
    })).then(drainSse);

    expect(getOrCreateMediaItem).toHaveBeenCalledWith(7777, 'movie');
    expect(getOrCreateMediaItem).toHaveBeenCalledTimes(1);
  });
});
