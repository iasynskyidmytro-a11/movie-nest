import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Prisma } from '@prisma/client';

// Direct tests of the two matchers behind the folder import:
//   findTmdbMovieMatch   - asks TMDb: the search with the year (Pass 1), the
//                          search without it (Pass 2), the TV search (Pass 3),
//                          all three behind the search cache;
//   findMovieByTitleYear - looks in the local catalog first.
// Only the boundaries are replaced: the TMDb search calls and the Prisma
// client. Everything the matchers decide runs for real.
//
// Kept out on purpose:
//   - which two titles count as the same title: title-equivalence.test.ts
//     owns that rule. Here there is one case for each place that uses it.
//   - what a route answers for each outcome: the two route files in
//     __tests__/integration (bulk-import-preview, bulk-import).
//   - the database side of findMovieByTitleYear (which rows the query
//     returns): a replaced Prisma client cannot prove it.

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: { findMany: vi.fn() },
    tmdbSearchCache: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
    },
  },
}));
// importOriginal keeps the real `TmdbHttpError`: the import route tells a
// TMDb failure from other errors with `instanceof`.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  searchMovieByTitle: vi.fn(),
  searchTvByTitle: vi.fn(),
}));

import {
  findMovieByTitleYear,
  findTmdbMovieMatch,
} from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { searchMovieByTitle, searchTvByTitle, TmdbHttpError } from '@/lib/tmdb';

const DAY_MS = 24 * 60 * 60 * 1000;
// The clock stands still, so the expiry date of a cache row is exact.
const NOW = new Date('2026-01-15T12:00:00.000Z');

interface MovieHit {
  id: number;
  title: string;
  release_date?: string;
  vote_count?: number;
  popularity?: number;
}

interface TvHit {
  id: number;
  name: string;
  first_air_date?: string;
  vote_count?: number;
  popularity?: number;
}

/**
 * Says what TMDb finds: `withYear` answers the movie search with the year
 * (Pass 1), `withoutYear` the movie search without it (Pass 2), `tv` the TV
 * search (Pass 3). A search that is not named finds nothing. A hit has
 * enough votes and popularity for every pass unless the test says otherwise.
 */
function tmdbFinds(found: {
  withYear?: MovieHit[];
  withoutYear?: MovieHit[];
  tv?: TvHit[];
}): void {
  const answer = <T extends object>(hits: T[] = []) => ({
    results: hits.map((hit) => ({ vote_count: 100, popularity: 50, ...hit })),
  });
  vi.mocked(searchMovieByTitle).mockImplementation(async (_title, year) =>
    answer(year === undefined ? found.withoutYear : found.withYear),
  );
  vi.mocked(searchTvByTitle).mockImplementation(async () => answer(found.tv));
}

/** Puts one row into the search cache, whatever the key asked for. */
function cacheHolds(row: {
  status: string;
  resultJson: Prisma.JsonValue;
  expiresAt: Date;
}): void {
  vi.mocked(prisma.tmdbSearchCache.findUnique, { partial: true }).mockResolvedValue(row);
}

/**
 * The films the catalog query returns. The release date is given and the
 * `year` column left empty, as the app's own ingestion leaves them.
 */
function catalogHas(
  ...rows: Array<{
    id: string;
    tmdbId: number;
    title: string;
    originalTitle?: string;
    year?: string;
    releaseDate?: string;
  }>
): void {
  vi.mocked(prisma.mediaItem.findMany, { partial: true, deep: true }).mockResolvedValue(
    rows.map((row) => ({
      originalTitle: null,
      year: null,
      releaseDate: null,
      ...row,
    })),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  // Unless a test says otherwise: nothing is cached, TMDb finds nothing and
  // the catalog has no film of those years.
  vi.mocked(prisma.tmdbSearchCache.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.tmdbSearchCache.upsert, { partial: true }).mockResolvedValue({});
  vi.mocked(prisma.tmdbSearchCache.delete, { partial: true }).mockResolvedValue({});
  vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([]);
  tmdbFinds({});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ── Pass 1 ───────────────────────────────────────────────────────────────────

describe('findTmdbMovieMatch - Pass 1, the search with the year', () => {
  it('takes the film with the same title and asks TMDb only once', async () => {
    tmdbFinds({
      withYear: [{ id: 1001, title: 'Inception', release_date: '2010-07-16' }],
      // The later searches would find something too - they must not be made.
      withoutYear: [{ id: 2002, title: 'Inception', release_date: '2010-07-16' }],
      tv: [{ id: 3003, name: 'Inception', first_air_date: '2010-01-01' }],
    });

    const result = await findTmdbMovieMatch('Inception', 2010);

    // No `matchReason`: nothing is off about this match.
    expect(result).toEqual({
      status: 'matched',
      id: 1001,
      title: 'Inception',
      matchConfidence: 'high',
      matchedYear: 2010,
    });
    expect(searchMovieByTitle).toHaveBeenCalledTimes(1);
    expect(searchMovieByTitle).toHaveBeenCalledWith('Inception', 2010);
    expect(searchTvByTitle).not.toHaveBeenCalled();
  });

  it('prefers the same-titled film to a more popular one with a longer title (Pinocchio 2022)', async () => {
    tmdbFinds({
      withYear: [
        { id: 5678, title: "Guillermo del Toro's Pinocchio", popularity: 200 },
        { id: 1234, title: 'Pinocchio', popularity: 50 },
      ],
    });

    const result = await findTmdbMovieMatch('Pinocchio', 2022);

    // The hits carry no release date: the match gets the year asked for.
    expect(result).toEqual({
      status: 'matched',
      id: 1234,
      title: 'Pinocchio',
      matchConfidence: 'high',
      matchedYear: 2022,
    });
  });

  it('counts "The Langoliers" as the same title as "Langoliers"', async () => {
    tmdbFinds({ withYear: [{ id: 7777, title: 'The Langoliers', popularity: 30 }] });

    const result = await findTmdbMovieMatch('Langoliers', 1995);

    expect(result).toMatchObject({
      status: 'matched',
      id: 7777,
      title: 'The Langoliers',
      matchConfidence: 'high',
    });
    expect(result).not.toHaveProperty('matchReason');
  });

  it('without a same-titled film takes the most popular hit and flags a title mismatch', async () => {
    tmdbFinds({
      withYear: [
        { id: 100, title: 'Old', popularity: 5 },
        { id: 200, title: 'New', popularity: 80 },
        { id: 300, title: 'Mid', popularity: 30 },
      ],
    });

    const result = await findTmdbMovieMatch('Ambig', 2020);

    expect(result).toEqual({
      status: 'matched',
      id: 200,
      title: 'New',
      matchConfidence: 'low',
      matchedYear: 2020,
      matchReason: 'title mismatch',
    });
    // Pass 1 found something, so the search without the year is not made.
    expect(searchMovieByTitle).toHaveBeenCalledTimes(1);
  });

  it('takes a hit with 1 vote and popularity 0.5 and drops hits below either floor', async () => {
    tmdbFinds({
      withYear: [
        { id: 1, title: 'Niche Documentary', vote_count: 0, popularity: 50 },
        { id: 2, title: 'Niche Documentary', vote_count: 100, popularity: 0.4 },
        { id: 3, title: 'Niche Documentary', vote_count: 1, popularity: 0.5 },
      ],
    });

    const result = await findTmdbMovieMatch('Niche Documentary', 2022);

    // Had hit 1 passed it would have won; had hit 2 passed the result would
    // have been ambiguous.
    expect(result).toMatchObject({ status: 'matched', id: 3 });
  });

  it('goes on to the other searches when no hit passes the floors, and returns null when they find nothing', async () => {
    tmdbFinds({
      withYear: [{ id: 9999, title: 'Generic', vote_count: 0, popularity: 0.1 }],
    });

    const result = await findTmdbMovieMatch('Generic', 2020);

    expect(result).toBeNull();
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(2, 'Generic');
    expect(searchTvByTitle).toHaveBeenCalledWith('Generic', 2020);
  });

  it('is ambiguous when a second same-titled film is at least half as popular as the first', async () => {
    tmdbFinds({
      withYear: [
        { id: 2, title: 'Title', popularity: 50 },
        { id: 1, title: 'Title', popularity: 100 },
      ],
    });

    const result = await findTmdbMovieMatch('Title', 2020);

    // The more popular one first; nobody is picked.
    expect(result).toEqual({
      status: 'ambiguous',
      candidates: [
        { id: 1, title: 'Title', year: 2020 },
        { id: 2, title: 'Title', year: 2020 },
      ],
    });
  });

  it('takes the leader when the second same-titled film is less than half as popular', async () => {
    tmdbFinds({
      withYear: [
        { id: 1, title: 'Title', popularity: 100 },
        { id: 2, title: 'Title', popularity: 49 },
      ],
    });

    const result = await findTmdbMovieMatch('Title', 2020);

    expect(result).toMatchObject({
      status: 'matched',
      id: 1,
      matchConfidence: 'high',
    });
  });

  it('is ambiguous when no film has the title and two similarly popular hits share another one', async () => {
    tmdbFinds({
      withYear: [
        { id: 10, title: 'Different Title', popularity: 60 },
        { id: 20, title: 'Different Title', popularity: 40 },
      ],
    });

    const result = await findTmdbMovieMatch('Some Movie', 2020);

    expect(result).toEqual({
      status: 'ambiguous',
      candidates: [
        { id: 10, title: 'Different Title', year: 2020 },
        { id: 20, title: 'Different Title', year: 2020 },
      ],
    });
  });
});

// ── Pass 2 ───────────────────────────────────────────────────────────────────

describe('findTmdbMovieMatch - Pass 2, the search without the year', () => {
  it('finds a film released one year off: medium confidence (The Life of Chuck)', async () => {
    // The file says 2024, TMDb has the film under 2025.
    tmdbFinds({
      withoutYear: [
        { id: 50001, title: 'The Life of Chuck', release_date: '2025-06-06' },
      ],
      tv: [{ id: 3003, name: 'The Life of Chuck', first_air_date: '2024-01-01' }],
    });

    const result = await findTmdbMovieMatch('The Life of Chuck', 2024);

    expect(result).toEqual({
      status: 'matched',
      id: 50001,
      title: 'The Life of Chuck',
      matchConfidence: 'medium',
      matchedYear: 2025,
    });
    expect(searchMovieByTitle).toHaveBeenCalledTimes(2);
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(1, 'The Life of Chuck', 2024);
    expect(searchMovieByTitle).toHaveBeenNthCalledWith(2, 'The Life of Chuck');
    expect(searchTvByTitle).not.toHaveBeenCalled();
  });

  it('does not take a film two years off, or one without a release date', async () => {
    tmdbFinds({
      withoutYear: [
        { id: 99999, title: 'Old Movie', release_date: '2018-04-01' },
        { id: 88888, title: 'Old Movie' },
      ],
    });

    expect(await findTmdbMovieMatch('Old Movie', 2020)).toBeNull();
  });

  it('prefers the film of the exact year to a more popular one a year off', async () => {
    tmdbFinds({
      withoutYear: [
        { id: 1, title: 'Title', release_date: '2024-01-01', popularity: 100 },
        { id: 2, title: 'Title', release_date: '2025-01-01', popularity: 50 },
      ],
    });

    const result = await findTmdbMovieMatch('Title', 2025);

    expect(result).toEqual({
      status: 'matched',
      id: 2,
      title: 'Title',
      matchConfidence: 'high',
      matchedYear: 2025,
    });
  });

  it('asks for more than Pass 1: 10 votes and popularity 1', async () => {
    tmdbFinds({
      withoutYear: [
        { id: 1, title: 'Niche Documentary', release_date: '2022-03-01', vote_count: 9, popularity: 50 },
        { id: 2, title: 'Niche Documentary', release_date: '2022-03-01', vote_count: 100, popularity: 0.9 },
        { id: 3, title: 'Niche Documentary', release_date: '2022-03-01', vote_count: 10, popularity: 1 },
      ],
    });

    const result = await findTmdbMovieMatch('Niche Documentary', 2022);

    // Had hit 1 passed it would have won; had hit 2 passed the result would
    // have been ambiguous.
    expect(result).toMatchObject({ status: 'matched', id: 3 });
  });

  it('is ambiguous when two same-titled films are equally far in years and similarly popular', async () => {
    tmdbFinds({
      withoutYear: [
        { id: 10, title: 'Same', release_date: '2025-01-01', popularity: 30 },
        { id: 20, title: 'Same', release_date: '2025-06-06', popularity: 25 },
      ],
    });

    const result = await findTmdbMovieMatch('Same', 2024);

    expect(result).toEqual({
      status: 'ambiguous',
      candidates: [
        { id: 10, title: 'Same', year: 2025 },
        { id: 20, title: 'Same', year: 2025 },
      ],
    });
  });

  it('takes a title that starts with the query as a low-confidence title mismatch (Iron Man -> Iron Man 2)', async () => {
    tmdbFinds({
      withoutYear: [
        { id: 10138, title: 'Iron Man 2', release_date: '2010-05-07' },
      ],
    });

    const result = await findTmdbMovieMatch('Iron Man', 2010);

    expect(result).toEqual({
      status: 'matched',
      id: 10138,
      title: 'Iron Man 2',
      matchConfidence: 'low',
      matchedYear: 2010,
      matchReason: 'title mismatch',
    });
  });

  it('does not take a title that only contains the query (Breaking Bad -> El Camino)', async () => {
    // The release date is put inside the year window on purpose (the real
    // film is from 2019), so that the title is what rejects the hit.
    tmdbFinds({
      withoutYear: [
        {
          id: 522627,
          title: 'El Camino: A Breaking Bad Movie',
          popularity: 100,
          release_date: '2008-10-11',
        },
      ],
    });

    const result = await findTmdbMovieMatch('Breaking Bad', 2008);

    expect(result).toBeNull();
    // With no usable film left, the TV search gets its turn.
    expect(searchTvByTitle).toHaveBeenCalledWith('Breaking Bad', 2008);
  });

  it('counts "The Avengers" as the same title as "Avengers", not as a title mismatch', async () => {
    tmdbFinds({
      withoutYear: [
        { id: 24428, title: 'The Avengers', popularity: 90, release_date: '2012-05-04' },
      ],
    });

    const result = await findTmdbMovieMatch('Avengers', 2012);

    expect(result).toEqual({
      status: 'matched',
      id: 24428,
      title: 'The Avengers',
      matchConfidence: 'high',
      matchedYear: 2012,
    });
  });
});

// ── Pass 3 ───────────────────────────────────────────────────────────────────

describe('findTmdbMovieMatch - Pass 3, the TV fallback', () => {
  it('finds a series when no film matched and marks it as a TV fallback (The Langoliers)', async () => {
    tmdbFinds({
      tv: [{ id: 9001, name: 'The Langoliers', first_air_date: '1995-05-14' }],
    });

    const result = await findTmdbMovieMatch('Langoliers', 1995);

    expect(result).toEqual({
      status: 'matched',
      id: 9001,
      title: 'The Langoliers',
      matchConfidence: 'medium',
      matchedYear: 1995,
      matchReason: 'tv fallback',
    });
    expect(searchTvByTitle).toHaveBeenCalledTimes(1);
    expect(searchTvByTitle).toHaveBeenCalledWith('Langoliers', 1995);
  });

  it('takes a series first aired one year off', async () => {
    tmdbFinds({
      tv: [{ id: 9001, name: 'The Langoliers', first_air_date: '1996-01-01' }],
    });

    const result = await findTmdbMovieMatch('Langoliers', 1995);

    expect(result).toMatchObject({
      status: 'matched',
      id: 9001,
      matchedYear: 1996,
      matchReason: 'tv fallback',
    });
  });

  const notTaken: Array<[why: string, title: string, year: number, hit: TvHit]> = [
    [
      'its name is not the same title',
      'Alien',
      2020,
      { id: 9003, name: 'Aliens', first_air_date: '2020-01-01' },
    ],
    [
      'it first aired two years off',
      'Langoliers',
      1995,
      { id: 9004, name: 'The Langoliers', first_air_date: '1997-01-01' },
    ],
    [
      'it has no votes',
      'Langoliers',
      1995,
      { id: 9005, name: 'The Langoliers', first_air_date: '1995-05-14', vote_count: 0 },
    ],
  ];

  it.each(notTaken)('does not take a series when %s', async (_why, title, year, hit) => {
    tmdbFinds({ tv: [hit] });

    expect(await findTmdbMovieMatch(title, year)).toBeNull();
  });
});

// ── Search cache ─────────────────────────────────────────────────────────────

describe('findTmdbMovieMatch - the search cache', () => {
  const cacheKey = 'movie:inception:2010';
  const inOneMinute = new Date(NOW.getTime() + 60_000);
  const oneMinuteAgo = new Date(NOW.getTime() - 60_000);

  const cachedMatch = {
    status: 'matched',
    id: 1001,
    title: 'Inception',
    matchConfidence: 'high',
    matchedYear: 2010,
  };
  const cachedAmbiguous = {
    status: 'ambiguous',
    candidates: [
      { id: 100, title: 'Inception', year: 2010 },
      { id: 200, title: 'Inception', year: 2010 },
    ],
  };

  const cachedRows: Array<
    [what: string, status: string, resultJson: object, answer: object | null]
  > = [
    ['match', 'matched', cachedMatch, cachedMatch],
    ['ambiguous result', 'ambiguous', cachedAmbiguous, cachedAmbiguous],
    ['"no match"', 'no-match', { status: 'no-match' }, null],
  ];

  it.each(cachedRows)('answers with a cached %s and does not ask TMDb', async (_what, status, resultJson, answer) => {
    cacheHolds({ status, resultJson, expiresAt: inOneMinute });
    // TMDb would answer differently - it must not be asked.
    tmdbFinds({ withYear: [{ id: 4242, title: 'Inception' }] });

    const result = await findTmdbMovieMatch('Inception', 2010);

    expect(result).toEqual(answer);
    expect(prisma.tmdbSearchCache.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { cacheKey } }),
    );
    expect(searchMovieByTitle).not.toHaveBeenCalled();
    expect(searchTvByTitle).not.toHaveBeenCalled();
    expect(prisma.tmdbSearchCache.upsert).not.toHaveBeenCalled();
  });

  it('ignores an expired row: asks TMDb, deletes the row and stores the new answer', async () => {
    cacheHolds({
      status: 'no-match',
      resultJson: { status: 'no-match' },
      expiresAt: oneMinuteAgo,
    });
    tmdbFinds({ withYear: [{ id: 1001, title: 'Inception' }] });

    const result = await findTmdbMovieMatch('Inception', 2010);

    expect(result).toMatchObject({ status: 'matched', id: 1001 });
    expect(prisma.tmdbSearchCache.delete).toHaveBeenCalledWith({ where: { cacheKey } });
    expect(prisma.tmdbSearchCache.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { cacheKey },
        update: expect.objectContaining({ status: 'matched' }),
      }),
    );
  });

  // What is stored after a miss, and for how long. `stored` is also what the
  // matcher returns, except for "no match", which it returns as null.
  const outcomes: Array<
    [
      outcome: string,
      status: string,
      days: number,
      tmdb: Parameters<typeof tmdbFinds>[0],
      stored: object,
    ]
  > = [
    [
      'a match',
      'matched',
      90,
      { withYear: [{ id: 1001, title: 'Inception' }] },
      cachedMatch,
    ],
    [
      'a title mismatch',
      'matched',
      30,
      { withYear: [{ id: 100, title: 'Different Title' }] },
      {
        status: 'matched',
        id: 100,
        title: 'Different Title',
        matchConfidence: 'low',
        matchedYear: 2010,
        matchReason: 'title mismatch',
      },
    ],
    [
      'a TV fallback match',
      'matched-tv',
      30,
      { tv: [{ id: 9001, name: 'Inception', first_air_date: '2010-05-14' }] },
      {
        status: 'matched',
        id: 9001,
        title: 'Inception',
        matchConfidence: 'medium',
        matchedYear: 2010,
        matchReason: 'tv fallback',
      },
    ],
    [
      'an ambiguous result',
      'ambiguous',
      30,
      {
        withYear: [
          { id: 100, title: 'Inception', popularity: 100 },
          { id: 200, title: 'Inception', popularity: 80 },
        ],
      },
      cachedAmbiguous,
    ],
    ['"no match"', 'no-match', 14, {}, { status: 'no-match' }],
  ];

  it.each(outcomes)('stores %s as "%s" for %i days', async (_outcome, status, days, tmdb, stored) => {
    tmdbFinds(tmdb);

    await findTmdbMovieMatch('Inception', 2010);

    const expiresAt = new Date(NOW.getTime() + days * DAY_MS);
    expect(prisma.tmdbSearchCache.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.tmdbSearchCache.upsert).toHaveBeenCalledWith({
      where: { cacheKey },
      update: { status, resultJson: stored, expiresAt },
      create: {
        cacheKey,
        mediaType: 'movie',
        normalizedTitle: 'inception',
        year: 2010,
        status,
        resultJson: stored,
        expiresAt,
      },
    });
  });

  it('uses one cache row for "The Matrix" and "Matrix"', async () => {
    await findTmdbMovieMatch('The Matrix', 1999);
    await findTmdbMovieMatch('Matrix', 1999);

    const sameRow = expect.objectContaining({
      where: { cacheKey: 'movie:matrix:1999' },
    });
    expect(prisma.tmdbSearchCache.findUnique).toHaveBeenNthCalledWith(1, sameRow);
    expect(prisma.tmdbSearchCache.findUnique).toHaveBeenNthCalledWith(2, sameRow);
    expect(prisma.tmdbSearchCache.upsert).toHaveBeenNthCalledWith(1, sameRow);
    expect(prisma.tmdbSearchCache.upsert).toHaveBeenNthCalledWith(2, sameRow);
  });

  it('still returns the match when the cache write fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(prisma.tmdbSearchCache.upsert).mockRejectedValue(
      new Error('connection lost'),
    );
    tmdbFinds({ withYear: [{ id: 1001, title: 'Inception' }] });

    const result = await findTmdbMovieMatch('Inception', 2010);

    expect(result).toMatchObject({ status: 'matched', id: 1001 });
    // The write is not waited for: its failure arrives later and is only logged.
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  });
});

// ── TMDb fails ───────────────────────────────────────────────────────────────

describe('findTmdbMovieMatch - TMDb fails', () => {
  it('passes the TMDb error on unchanged and stores nothing when the first search fails', async () => {
    // What the TMDb client throws when it is still refused after its retries.
    const rateLimited = new TmdbHttpError(429, '/search/movie');
    vi.mocked(searchMovieByTitle).mockRejectedValue(rateLimited);

    await expect(findTmdbMovieMatch('Inception', 2010)).rejects.toBe(rateLimited);

    expect(prisma.tmdbSearchCache.upsert).not.toHaveBeenCalled();
  });

  it('does not store "no match" when the last search, the TV one, fails', async () => {
    // Both movie searches came back empty, so only the TV answer is missing.
    const unavailable = new TmdbHttpError(503, '/search/tv');
    vi.mocked(searchTvByTitle).mockRejectedValue(unavailable);

    await expect(findTmdbMovieMatch('Langoliers', 1995)).rejects.toBe(unavailable);

    expect(prisma.tmdbSearchCache.upsert).not.toHaveBeenCalled();
  });
});

// ── The local catalog ────────────────────────────────────────────────────────

describe('findMovieByTitleYear - the local catalog', () => {
  // The query (films only, the three years around the one asked for) is the
  // database's part and is not asserted here. These tests say what the
  // function makes of the rows that come back: every film of those years.

  it('returns null when no row has the title', async () => {
    catalogHas(
      { id: 'mi_1', tmdbId: 1, title: 'Interstellar', releaseDate: '2010-11-07' },
      { id: 'mi_2', tmdbId: 2, title: 'Inception: The Cobol Job', releaseDate: '2010-12-07' },
    );

    expect(await findMovieByTitleYear('Inception', 2010)).toBeNull();
  });

  it('finds the film of the same title and year: high confidence', async () => {
    catalogHas(
      { id: 'mi_other', tmdbId: 1, title: 'Interstellar', releaseDate: '2010-11-07' },
      { id: 'mi_local', tmdbId: 27205, title: 'Inception', releaseDate: '2010-07-16' },
    );

    expect(await findMovieByTitleYear('Inception', 2010)).toEqual({
      status: 'matched',
      id: 'mi_local',
      tmdbId: 27205,
      title: 'Inception',
      matchConfidence: 'high',
      matchedYear: 2010,
    });
  });

  it('finds a film one year off: medium confidence and the year of the film', async () => {
    catalogHas(
      { id: 'mi_cached', tmdbId: 9001, title: 'Cached Movie', releaseDate: '2021-03-01' },
    );

    expect(await findMovieByTitleYear('Cached Movie', 2020)).toEqual({
      status: 'matched',
      id: 'mi_cached',
      tmdbId: 9001,
      title: 'Cached Movie',
      matchConfidence: 'medium',
      matchedYear: 2021,
    });
  });

  it('prefers the film of the exact year to a same-titled one a year off', async () => {
    catalogHas(
      { id: 'mi_2019', tmdbId: 100, title: 'Same Title', releaseDate: '2019-05-01' },
      { id: 'mi_2020', tmdbId: 200, title: 'Same Title', releaseDate: '2020-05-01' },
    );

    expect(await findMovieByTitleYear('Same Title', 2020)).toMatchObject({
      status: 'matched',
      id: 'mi_2020',
      tmdbId: 200,
      matchConfidence: 'high',
    });
  });

  it('is ambiguous when two same-titled films are equally close in years', async () => {
    catalogHas(
      { id: 'mi_a', tmdbId: 100, title: 'Same Title', releaseDate: '2020-02-01' },
      { id: 'mi_b', tmdbId: 200, title: 'Same Title', releaseDate: '2020-09-01' },
      // A year further away: not one of the candidates.
      { id: 'mi_c', tmdbId: 300, title: 'Same Title', releaseDate: '2021-01-01' },
    );

    expect(await findMovieByTitleYear('Same Title', 2020)).toEqual({
      status: 'ambiguous',
      candidates: [
        { id: 'mi_a', tmdbId: 100, title: 'Same Title', year: 2020 },
        { id: 'mi_b', tmdbId: 200, title: 'Same Title', year: 2020 },
      ],
    });
  });

  it('matches on the original title and answers with the catalog title', async () => {
    catalogHas({
      id: 'mi_amelie',
      tmdbId: 194,
      title: 'Amelie',
      originalTitle: "Le Fabuleux Destin d'Amelie Poulain",
      releaseDate: '2001-04-25',
    });

    const result = await findMovieByTitleYear(
      "Le Fabuleux Destin d'Amelie Poulain",
      2001,
    );

    expect(result).toMatchObject({
      status: 'matched',
      id: 'mi_amelie',
      title: 'Amelie',
    });
  });

  it('counts "The Langoliers" in the catalog as the same title as "Langoliers"', async () => {
    catalogHas(
      { id: 'mi_lang', tmdbId: 7777, title: 'The Langoliers', releaseDate: '1995-05-14' },
    );

    expect(await findMovieByTitleYear('Langoliers', 1995)).toMatchObject({
      status: 'matched',
      id: 'mi_lang',
      title: 'The Langoliers',
    });
  });

  it('does not take a same-titled row whose year is more than one off or cannot be read', async () => {
    // As if the query had let them through: the function checks the year itself.
    catalogHas(
      { id: 'mi_2015', tmdbId: 1, title: 'Inception', year: '2015', releaseDate: '2015-01-01' },
      { id: 'mi_undated', tmdbId: 2, title: 'Inception', releaseDate: 'unknown' },
    );

    expect(await findMovieByTitleYear('Inception', 2010)).toBeNull();
  });
});
