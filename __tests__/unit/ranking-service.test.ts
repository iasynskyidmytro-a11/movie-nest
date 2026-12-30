import { describe, it, expect, vi, beforeEach, type Mock as MockOf } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findUnique: vi.fn(),
      findMany:   vi.fn(),
    },
    topMovieRanking: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      findMany:   vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock('@/lib/tmdb', () => ({
  discoverMoviesByYear: vi.fn(),
  discoverTVByDecade:   vi.fn(),
}));

vi.mock('@/lib/media-item-service', () => ({
  getOrCreateMediaItem:    vi.fn(),
  enrichExistingMediaItem: vi.fn(),
}));

import {
  buildYearSnapshot,
  getTopMoviesByYear,
  getTopMoviesAllTime,
  buildEraVoteLevels,
  rankByEraRelativeRating,
} from '@/lib/ranking-service';
import { AdultTitleError } from '@/lib/adult-content';
import { prisma } from '@/lib/prisma';
import { discoverMoviesByYear, discoverTVByDecade } from '@/lib/tmdb';
import {
  getOrCreateMediaItem,
  enrichExistingMediaItem,
} from '@/lib/media-item-service';

type Mock = ReturnType<typeof vi.fn>;
// The part of a write of ranking rows, and of a catalogue query, the tests read.
type RankingWrite = { data: { tmdbId: number; rank: number; mediaType: string }[] };
type MediaQuery = { where: { tmdbId: { in: number[] }; mediaType: string }; orderBy?: unknown; take?: number; select?: unknown };

const mockedDiscover = discoverMoviesByYear as unknown as Mock;
const mockedDiscoverTV = discoverTVByDecade as unknown as Mock;
const mockedGetOrCreate = getOrCreateMediaItem as unknown as Mock;
const mockedEnrich = enrichExistingMediaItem as unknown as Mock;
const mockedFindUnique = prisma.mediaItem.findUnique as unknown as Mock;
const mockedMediaFindMany = prisma.mediaItem.findMany as unknown as MockOf<(args: MediaQuery) => Promise<{ tmdbId: number }[]>>;
const mockedRankingFindMany = prisma.topMovieRanking.findMany as unknown as Mock;
const mockedDeleteMany = prisma.topMovieRanking.deleteMany as unknown as Mock;
const mockedCreateMany = prisma.topMovieRanking.createMany as unknown as MockOf<(args: RankingWrite) => Promise<{ count: number }>>;
const mockedTransaction = prisma.$transaction as unknown as MockOf<(ops: Promise<unknown>[]) => Promise<unknown[]>>;

// Helper: build a TMDB discover page with N synthetic results.
// Each result has a unique numeric id so by default no deduplication kicks in.
function makeDiscoverPage(count: number, startId = 1) {
  return {
    results: Array.from({ length: count }, (_, i) => ({
      id: startId + i,
      title: `Movie ${startId + i}`,
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: every catalog-row check finds nothing → forces getOrCreate path.
  mockedFindUnique.mockResolvedValue(null);
  mockedGetOrCreate.mockResolvedValue({ id: 'mi_test', tmdbId: 0, mediaType: 'movie' });
  mockedEnrich.mockResolvedValue('skipped');
  mockedDeleteMany.mockResolvedValue({ count: 0 });
  mockedCreateMany.mockResolvedValue({ count: 0 });
  // $transaction([deleteMany, createMany]) — Prisma resolves the array.
  // We delegate to the two underlying mocks so call counts are observable.
  mockedTransaction.mockImplementation(async (ops: Promise<unknown>[]) => {
    return Promise.all(ops);
  });
  // Default findMany: passthrough — every queried tmdbId is returned, so
  // the revenue-filter step in buildYearSnapshot keeps all candidates.
  // Tests that need specific filtering override per-call via
  // `mockedMediaFindMany.mockResolvedValueOnce(...)`.
  mockedMediaFindMany.mockImplementation(
    async (args: { where?: { tmdbId?: { in?: number[] } } }) => {
      const ids = args?.where?.tmdbId?.in ?? [];
      return ids.map((id) => ({ tmdbId: id }));
    },
  );
});

describe('buildYearSnapshot', () => {
  it('Case 1: builds snapshot from mocked discover pages with correct rank ordering', async () => {
    // 5 full pages of 20 → 100 candidates. Stops at page 5 due to MAX_PAGES.
    mockedDiscover
      .mockResolvedValueOnce(makeDiscoverPage(20, 1))
      .mockResolvedValueOnce(makeDiscoverPage(20, 21))
      .mockResolvedValueOnce(makeDiscoverPage(20, 41))
      .mockResolvedValueOnce(makeDiscoverPage(20, 61))
      .mockResolvedValueOnce(makeDiscoverPage(20, 81));

    const result = await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    expect(result).toMatchObject({ skipped: false, candidates: 100, inserted: 100, catalogFailures: 0 });

    // All 5 top-rated pages requested (with page param forwarded), then the
    // most-voted pass - its first page is empty here, so it stops there.
    expect(mockedDiscover).toHaveBeenCalledTimes(6);
    // Movie rating snapshots ask TMDB with their own vote floor (100).
    expect(mockedDiscover).toHaveBeenNthCalledWith(1, { year: 1995, sort: 'rating', page: 1, voteCountGte: 100 });
    expect(mockedDiscover).toHaveBeenNthCalledWith(5, { year: 1995, sort: 'rating', page: 5, voteCountGte: 100 });
    expect(mockedDiscover).toHaveBeenNthCalledWith(6, { year: 1995, sort: 'votes', page: 1, voteCountGte: 100 });

    expect(mockedCreateMany).toHaveBeenCalledTimes(1);
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toHaveLength(100);
    expect(createCall.data[0]).toEqual({ year: 1995, sort: 'rating', rank: 1, tmdbId: 1, mediaType: 'movie' });
    expect(createCall.data[99]).toEqual({ year: 1995, sort: 'rating', rank: 100, tmdbId: 100, mediaType: 'movie' });
  });

  // That the two happen together or not at all is the database's doing: a pretend
  // transaction cannot show it. Here: both are handed to ONE transaction call.
  it('Case 2: the old rows of (year, sort) are deleted and the new ones inserted through one transaction', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(5, 1));

    await buildYearSnapshot({ year: 2000, mediaType: 'movie', sort: 'revenue' });

    expect(mockedTransaction).toHaveBeenCalledTimes(1);
    expect(mockedDeleteMany).toHaveBeenCalledTimes(1);
    expect(mockedCreateMany).toHaveBeenCalledTimes(1);

    expect(mockedDeleteMany).toHaveBeenCalledWith({
      where: { year: 2000, sort: 'revenue', mediaType: 'movie' },
    });
  });

  it('Case 3: empty TMDB response → no DB writes, returns skipped=true', async () => {
    mockedDiscover.mockResolvedValueOnce({ results: [] });

    const result = await buildYearSnapshot({ year: 1875, mediaType: 'movie', sort: 'rating' });

    expect(result).toMatchObject({ skipped: true, candidates: 0, inserted: 0 });

    // Critically: no DB writes — empty response should not wipe an existing snapshot.
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDeleteMany).not.toHaveBeenCalled();
    expect(mockedCreateMany).not.toHaveBeenCalled();
    // Catalog ensure is also short-circuited.
    expect(mockedGetOrCreate).not.toHaveBeenCalled();
    expect(mockedEnrich).not.toHaveBeenCalled();
  });

  it('Case 3b: a page that fails → thrown on after one call of the client, the old snapshot stays', async () => {
    const failure = new TypeError('fetch failed');
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(20)).mockRejectedValueOnce(failure);

    await expect(buildYearSnapshot({ year: 1999, mediaType: 'movie', sort: 'rating' })).rejects.toBe(failure);

    expect(mockedDiscover).toHaveBeenCalledTimes(2);
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDeleteMany).not.toHaveBeenCalled();
  });

  it('Case 4: partial dataset (<100 rows) → inserts only what exists, stops paging early', async () => {
    // Page 1: full 20. Page 2: 7 rows → signals end of data, loop breaks.
    mockedDiscover
      .mockResolvedValueOnce(makeDiscoverPage(20, 1))
      .mockResolvedValueOnce(makeDiscoverPage(7, 21));

    const result = await buildYearSnapshot({ year: 1932, mediaType: 'movie', sort: 'revenue' });

    expect(result).toMatchObject({ skipped: false, candidates: 27, inserted: 27 });

    expect(mockedDiscover).toHaveBeenCalledTimes(2);

    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toHaveLength(27);
    // Last row preserves rank ordering across the page boundary.
    expect(createCall.data[26]).toEqual({
      year: 1932,
      sort: 'revenue',
      rank: 27,
      tmdbId: 27,
      mediaType: 'movie',
    });
  });

  it('Case 5: duplicate tmdbIds across pages → deduplicated before insert', async () => {
    // Page 1 ids 1..20. Page 2 contains overlap with page 1 plus new ids.
    mockedDiscover
      .mockResolvedValueOnce(makeDiscoverPage(20, 1))
      .mockResolvedValueOnce({
        // 5 dupes (ids 16..20) followed by 15 fresh ids 21..35
        results: [
          ...Array.from({ length: 5 }, (_, i) => ({ id: 16 + i, title: 'dupe' })),
          ...Array.from({ length: 15 }, (_, i) => ({ id: 21 + i, title: 'fresh' })),
        ],
      });

    const result = await buildYearSnapshot({ year: 2010, mediaType: 'movie', sort: 'rating' });

    // 20 (page1) + 20 (page2) raw — but 5 dupes drop → 35 unique.
    expect(result).toMatchObject({ candidates: 35, inserted: 35 });

    const createCall = mockedCreateMany.mock.calls[0][0];
    const insertedTmdbIds = createCall.data.map((r) => r.tmdbId);
    expect(new Set(insertedTmdbIds).size).toBe(insertedTmdbIds.length);
    // Ranks are dense 1..35 — no gaps left from deduped slots.
    const ranks = createCall.data.map((r) => r.rank);
    expect(ranks).toEqual(Array.from({ length: 35 }, (_, i) => i + 1));
  });

  it('Case 6: existing MediaItem → enrichExistingMediaItem is called instead of getOrCreate', async () => {
    mockedFindUnique.mockResolvedValue({ id: 'mi_existing' });
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(3, 1));

    await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    expect(mockedEnrich).toHaveBeenCalledTimes(3);
    expect(mockedEnrich).toHaveBeenCalledWith(1, 'movie');
    expect(mockedGetOrCreate).not.toHaveBeenCalled();
  });

  it('Case 7: missing MediaItem → getOrCreateMediaItem is called', async () => {
    mockedFindUnique.mockResolvedValue(null);
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(2, 100));

    await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    expect(mockedGetOrCreate).toHaveBeenCalledTimes(2);
    expect(mockedGetOrCreate).toHaveBeenCalledWith(100, 'movie');
    expect(mockedGetOrCreate).toHaveBeenCalledWith(101, 'movie');
    expect(mockedEnrich).not.toHaveBeenCalled();
  });

  it('Case 8: revenue sort drops candidates with NULL/zero revenue (builder filter)', async () => {
    // 5 candidates from TMDB; only 101, 103, 105 have valid revenue. The
    // batched findMany returns just those three; 102 and 104 are filtered.
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(5, 101));

    // Override default passthrough — explicit subset survives the filter.
    mockedMediaFindMany.mockResolvedValueOnce([
      { tmdbId: 101 },
      { tmdbId: 103 },
      { tmdbId: 105 },
    ]);

    const result = await buildYearSnapshot({ year: 1920, mediaType: 'movie', sort: 'revenue' });

    expect(result).toMatchObject({ skipped: false, candidates: 5, inserted: 3 });

    const findManyCall = mockedMediaFindMany.mock.calls[0][0];
    expect(findManyCall.where).toEqual({
      tmdbId:        { in: [101, 102, 103, 104, 105] },
      mediaType:     'movie',
      adult:         false,
      revenue:       { gt: 0 },
      tmdbDeletedAt: null,   // discovery filter on snapshot creation
    });

    // Only 3 rows inserted, ranks dense 1..3 (no holes from filtered ids),
    // ordering preserved from the original TMDB candidate order.
    expect(mockedCreateMany).toHaveBeenCalledTimes(1);
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toHaveLength(3);
    expect(createCall.data.map((r) => r.tmdbId)).toEqual([101, 103, 105]);
    expect(createCall.data.map((r) => r.rank)).toEqual([1, 2, 3]);
  });

  it('Case 9: rating sort leaves out hidden titles and asks nothing about the revenue', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(3, 200));
    mockedMediaFindMany.mockResolvedValueOnce([{ tmdbId: 200 }, { tmdbId: 202 }]);

    await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    expect(mockedMediaFindMany.mock.calls[0][0].where).toEqual({ tmdbId: { in: [200, 201, 202] }, mediaType: 'movie', adult: false });
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toMatchObject([{ tmdbId: 200, rank: 1 }, { tmdbId: 202, rank: 2 }]);
  });

  it('Case 10: an adult title in a full page is no candidate, and the page is not taken for the last one', async () => {
    const page = makeDiscoverPage(20, 1);
    const results = page.results.map((film) => (film.id === 7 ? { ...film, adult: true } : film));
    mockedDiscover.mockResolvedValueOnce({ results }).mockResolvedValueOnce(makeDiscoverPage(5, 21));

    const result = await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'revenue' });

    expect(mockedDiscover).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ candidates: 24, inserted: 24, catalogFailures: 0 });
    expect(mockedGetOrCreate).not.toHaveBeenCalledWith(7, 'movie');
  });

  it('Case 11: a title that is refused as adult is skipped and is no failure; another error still is', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(3, 1));
    mockedGetOrCreate.mockRejectedValueOnce(new AdultTitleError('movie', 1)).mockRejectedValueOnce(new Error('no database'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    const logged = errSpy.mock.calls.length;
    errSpy.mockRestore();
    expect(result).toMatchObject({ candidates: 3, inserted: 1, catalogFailures: 1 });
    expect(logged).toBe(1);
  });

  it('Case TV-1: tv branch calls discoverTVByDecade with decade arg, not discoverMoviesByYear', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(20, 1));
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(15, 21)); // short page → stops

    const result = await buildYearSnapshot({ year: 1990, mediaType: 'tv', sort: 'rating' });

    expect(mockedDiscover).not.toHaveBeenCalled();
    // Two top-rated pages, then the most-voted pass (empty here).
    expect(mockedDiscoverTV).toHaveBeenCalledTimes(3);
    // year=1990 from caller maps to decade=1990 inside the helper (1990s)
    expect(mockedDiscoverTV).toHaveBeenNthCalledWith(1, { decade: 1990, page: 1 });
    expect(mockedDiscoverTV).toHaveBeenNthCalledWith(2, { decade: 1990, page: 2 });
    expect(mockedDiscoverTV).toHaveBeenNthCalledWith(3, { decade: 1990, page: 1, sortBy: 'votes' });

    expect(result).toMatchObject({ skipped: false, candidates: 35, inserted: 35, mediaType: 'tv' });
  });

  it('Case TV-2: tv snapshot rows carry mediaType=tv (not movie) and the right year', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(3, 100));

    await buildYearSnapshot({ year: 1980, mediaType: 'tv', sort: 'rating' });

    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data[0]).toEqual({
      year: 1980, sort: 'rating', rank: 1, tmdbId: 100, mediaType: 'tv',
    });
    expect(createCall.data[2].mediaType).toBe('tv');
  });

  it('Case TV-3: tv deleteMany scopes by mediaType=tv (does not wipe movie snapshots)', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(2, 1));

    await buildYearSnapshot({ year: 2010, mediaType: 'tv', sort: 'rating' });

    expect(mockedDeleteMany).toHaveBeenCalledWith({
      where: { year: 2010, sort: 'rating', mediaType: 'tv' },
    });
  });

  it('Case TV-4: tv branch skips revenue-filter even if revenue sort is somehow attempted', async () => {
    // The assert at function top should reject this, but verify defensively.
    await expect(
      buildYearSnapshot({ year: 1990, mediaType: 'tv', sort: 'revenue' }),
    ).rejects.toThrow(/only 'rating' is supported for TV/);

    // No DB writes attempted before the assert.
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDiscoverTV).not.toHaveBeenCalled();
  });

  it('Case TV-5: tv ensures MediaItem with mediaType=tv (not movie)', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(2, 555));

    await buildYearSnapshot({ year: 2000, mediaType: 'tv', sort: 'rating' });

    expect(mockedGetOrCreate).toHaveBeenCalledWith(555, 'tv');
    expect(mockedGetOrCreate).toHaveBeenCalledWith(556, 'tv');
  });
});

function makeMediaItem(overrides: Partial<{
  tmdbId: number; title: string; releaseDate: string | null; tmdbRating: number; tmdbVoteCount: number; revenue: bigint;
}> = {}) {
  return {
    tmdbId:        1,
    title:         'Test Title',
    releaseDate:   '1995-06-15',
    posterPath:    '/test.jpg',
    tmdbRating:    8.0,
    tmdbVoteCount: 1000,
    overview:      'Overview',
    revenue:       null as bigint | null,
    ...overrides,
  };
}

describe('getTopMoviesByYear', () => {
  it('Case A: snapshot exists with all MediaItems → returns ordered array', async () => {
    mockedRankingFindMany.mockResolvedValueOnce([
      { tmdbId: 100, rank: 1 },
      { tmdbId: 200, rank: 2 },
      { tmdbId: 300, rank: 3 },
    ]);
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 200, title: 'Second' }),
      makeMediaItem({ tmdbId: 100, title: 'First' }),
      makeMediaItem({ tmdbId: 300, title: 'Third' }),
    ]);

    const result = await getTopMoviesByYear({ year: 1995, mediaType: 'movie', sort: 'rating', limit: 10 });

    expect(result).not.toBeNull();
    expect(result).toHaveLength(3);
    // Order driven by rankingRows (rank ASC), not by mediaItem fetch order.
    expect(result![0]).toEqual({ tmdbId: 100, rank: 1, mediaItem: expect.objectContaining({ title: 'First' }) });
    expect(result![1]).toEqual({ tmdbId: 200, rank: 2, mediaItem: expect.objectContaining({ title: 'Second' }) });
    expect(result![2]).toEqual({ tmdbId: 300, rank: 3, mediaItem: expect.objectContaining({ title: 'Third' }) });

    // Ranking query was scoped to (year, sort, mediaType=movie), rank ASC.
    // (The limit: Case D.)
    expect(mockedRankingFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where:   { year: 1995, sort: 'rating', mediaType: 'movie' },
      orderBy: { rank: 'asc' },
    }));

    // MediaItem query is a single batched IN(...) — no N+1.
    expect(mockedMediaFindMany).toHaveBeenCalledTimes(1);
    const mediaCall = mockedMediaFindMany.mock.calls[0][0];
    expect(mediaCall.where.tmdbId.in).toEqual([100, 200, 300]);
    expect(mediaCall.where.mediaType).toBe('movie');
  });

  it('Case B: snapshot missing (zero rows) → returns null, no MediaItem query', async () => {
    mockedRankingFindMany.mockResolvedValueOnce([]);

    const result = await getTopMoviesByYear({ year: 1872, mediaType: 'movie', sort: 'rating', limit: 10 });

    expect(result).toBeNull();
    expect(mockedMediaFindMany).not.toHaveBeenCalled();
  });

  it('Case C: snapshot has rows but a referenced MediaItem is missing → defensive filter drops it', async () => {
    mockedRankingFindMany.mockResolvedValueOnce([
      { tmdbId: 1, rank: 1 },
      { tmdbId: 2, rank: 2 }, // MediaItem missing for this id
      { tmdbId: 3, rank: 3 },
    ]);
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 1 }),
      makeMediaItem({ tmdbId: 3 }),
    ]);

    const result = await getTopMoviesByYear({ year: 2000, mediaType: 'movie', sort: 'revenue', limit: 10 });

    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);
    expect(result!.map((r) => r.tmdbId)).toEqual([1, 3]);
    // Ranks preserved from the ranking table (not re-densified) — caller
    // doesn't see rank 2 because that row was unreachable.
    expect(result!.map((r) => r.rank)).toEqual([1, 3]);
  });

  it('Case D: limit forwarded to ranking query', async () => {
    mockedRankingFindMany.mockResolvedValueOnce([{ tmdbId: 1, rank: 1 }]);
    mockedMediaFindMany.mockResolvedValueOnce([makeMediaItem({ tmdbId: 1 })]);

    await getTopMoviesByYear({ year: 1995, mediaType: 'movie', sort: 'rating', limit: 100 });

    expect(mockedRankingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 100 }),
    );
  });

  it('Case E: revenue sort propagates correctly to the ranking filter', async () => {
    mockedRankingFindMany.mockResolvedValueOnce([{ tmdbId: 1, rank: 1 }]);
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 1, revenue: BigInt(1_000_000_000) }),
    ]);

    const result = await getTopMoviesByYear({ year: 1995, mediaType: 'movie', sort: 'revenue', limit: 10 });

    expect(result).not.toBeNull();
    expect(mockedRankingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { year: 1995, sort: 'revenue', mediaType: 'movie' },
      }),
    );
    // BigInt revenue passes through untouched — endpoint converts to Number.
    expect(result![0].mediaItem.revenue).toBe(BigInt(1_000_000_000));
  });
});

// `count` films of one release year whose 20th most-voted has `level` votes:
// the first twenty stand at or above it, the rest below.
function votesOfYear(level: number, count = 25): number[] {
  return Array.from({ length: count }, (_, i) => (i < 20 ? level + (19 - i) : Math.max(1, level - (i - 19))));
}

function filmsOfYear(year: number, level: number, count = 25) {
  return votesOfYear(level, count).map((votes) => ({ year, votes }));
}

describe('buildEraVoteLevels', () => {
  it("is the 20th most-voted film's votes; a thin year takes the level around it or before it, and has none before the first level", () => {
    const levels = buildEraVoteLevels([
      ...filmsOfYear(2000, 1000),
      // Ignored: no year, no votes.
      { year: null, votes: 900_000 },
      { year: 2000, votes: null },
      { year: 2000, votes: 0 },
      // Three films are not enough for a level of their own.
      ...filmsOfYear(2001, 50_000, 3),   // beside 2000
      ...filmsOfYear(2010, 50_000, 3),   // no year with a level of its own within two years
      ...filmsOfYear(1950, 50_000, 3),   // before the first level
    ]);

    expect(levels.get(2000)).toBe(1000);
    expect(levels.get(2001)).toBe(1000);
    expect(levels.get(2010)).toBe(1000);
    expect(levels.has(1950)).toBe(false);
  });

  it('is the median over the two years on each side', () => {
    const levels = buildEraVoteLevels([
      ...filmsOfYear(2000, 100),
      ...filmsOfYear(2001, 300),
      ...filmsOfYear(2002, 200),
      ...filmsOfYear(2003, 900),
      ...filmsOfYear(2004, 500),
    ]);

    expect([...levels]).toEqual([
      [2000, 200],   // 100, 300, 200
      [2001, 250],   // 100, 300, 200, 900
      [2002, 300],   // all five
      [2003, 400],   // 300, 200, 900, 500
      [2004, 500],   // 200, 900, 500
    ]);
  });

  it('never falls: a later year with fewer votes keeps the highest level before it', () => {
    const levels = buildEraVoteLevels([
      ...filmsOfYear(2010, 1000),
      ...filmsOfYear(2020, 400),
    ]);

    expect(levels.get(2010)).toBe(1000);
    expect(levels.get(2020)).toBe(1000);
  });
});

describe('rankByEraRelativeRating', () => {
  const ids = (ranked: { id: string }[]) => ranked.map((p) => p.id);

  // The numbers of the next two cases are chosen so that the order changes with
  // either constant of the rule: the mean of each pool is 7.0, and the scores
  // of neighbours lie a few thousandths to a few hundredths apart.

  it('a fresh release at the level of its year keeps half of its lead: under a settled film rated lower, above one rated lower still', () => {
    const levels = new Map([[1957, 2000], [2026, 10_000]]);

    const ranked = rankByEraRelativeRating([
      { id: 'fresh',          year: 2026, rating: 8.00, votes: 10_000 },   // at its level: weight 1/2, 7.5
      { id: 'classic',        year: 1957, rating: 7.72, votes: 6000 },     // 3 times its level: weight 3/4, 7.54
      { id: 'lesser-classic', year: 1957, rating: 7.61, votes: 6000 },     // 7.4575
      { id: 'low',            year: 1957, rating: 4.67, votes: 6000 },
    ], levels);

    // A weight of 2/3 at the level puts "fresh" first, one of 1/3 puts it third.
    expect(ids(ranked)).toEqual(['classic', 'fresh', 'lesser-classic', 'low']);
  });

  it('votes count up to four times the level: under it they still lift a film, past it they give no edge', () => {
    const levels = new Map([[2000, 1000]]);

    const ranked = rankByEraRelativeRating([
      { id: 'fifty-times',           year: 2000, rating: 7.975, votes: 50_000 },   // counted as 4: 7.78
      { id: 'low',                   year: 2000, rating: 4.045, votes: 50_000 },
      { id: 'four-and-a-half-times', year: 2000, rating: 7.98,  votes: 4500 },     // counted as 4: 7.784
      { id: 'three-and-a-half',      year: 2000, rating: 8.0,   votes: 3500 },     // weight 7/9: 7.778
    ], levels);

    // A cap of 3 puts "three-and-a-half" first, a cap of 5 puts "fifty-times" first.
    expect(ids(ranked)).toEqual(['four-and-a-half-times', 'fifty-times', 'three-and-a-half', 'low']);
  });

  it('a film of a year without a level counts as settled', () => {
    const levels = new Map([[2026, 10_000]]);

    const ranked = rankByEraRelativeRating([
      { id: 'below-its-level', year: 2026, rating: 8.5, votes: 6000 },
      { id: 'no-level',        year: 1900, rating: 8.5, votes: 6000 },
      { id: 'no-year',         year: null, rating: 8.4, votes: 6000 },
      { id: 'low',             year: 2026, rating: 6.0, votes: 90_000 },
    ], levels);

    expect(ids(ranked)).toEqual(['no-level', 'no-year', 'below-its-level', 'low']);
  });

  it('ties go to more votes, then to the order of the pool; a title without numbers counts as the mean', () => {
    const levels = new Map([[2000, 1000]]);

    const ranked = rankByEraRelativeRating([
      { id: 'first-of-two',  year: 2000, rating: 8.0, votes: 5000 },
      { id: 'second-of-two', year: 2000, rating: 8.0, votes: 5000 },
      { id: 'more-votes',    year: 2000, rating: 8.0, votes: 9000 },
      { id: 'no-numbers',    year: 2000, rating: null, votes: null },
      { id: 'low',           year: 2000, rating: 6.0, votes: 9000 },
    ], levels);

    expect(ids(ranked)).toEqual(['more-votes', 'first-of-two', 'second-of-two', 'no-numbers', 'low']);
  });
});

describe('getTopMoviesAllTime', () => {
  it('Case AT-1: rating, movies - the pool above 5,000 votes, each film weighed against the level of its year', async () => {
    // The pool, read in (votes desc) order. "Fresh" has the best rating, but
    // 6,000 votes are 0.6 of the level it is measured against.
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 22, title: 'Settled', releaseDate: '1995-03-01', tmdbRating: 8.8, tmdbVoteCount: 60000 }),
      makeMediaItem({ tmdbId: 33, title: 'Lower',   releaseDate: '1995-09-01', tmdbRating: 7.0, tmdbVoteCount: 30000 }),
      makeMediaItem({ tmdbId: 11, title: 'Fresh',   releaseDate: '2026-02-01', tmdbRating: 9.0, tmdbVoteCount: 6000 }),
    ]);
    // The voted films of the catalogue. The 20th most-voted film of 2026 has
    // 3,000 votes, but the level does not fall below the 10,000 of 1995:
    // against 3,000 "Fresh" would lead.
    mockedMediaFindMany.mockResolvedValueOnce([
      ...votesOfYear(10_000).map((tmdbVoteCount) => makeMediaItem({ releaseDate: '1995-06-15', tmdbVoteCount })),
      ...votesOfYear(3000).map((tmdbVoteCount) => makeMediaItem({ releaseDate: '2026-01-10', tmdbVoteCount })),
    ]);

    const result = await getTopMoviesAllTime({ mediaType: 'movie', sort: 'rating', limit: 10 });

    expect(result.map((r) => r.tmdbId)).toEqual([22, 11, 33]);
    expect(result.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(result[0]).toEqual({
      tmdbId: 22,
      rank: 1,
      mediaItem: expect.objectContaining({ title: 'Settled' }),
    });

    expect(mockedMediaFindMany).toHaveBeenCalledTimes(2);
    // The whole pool above the floor is read (no take), in a stable order.
    const poolCall = mockedMediaFindMany.mock.calls[0][0];
    expect(poolCall.where).toEqual({
      mediaType:     'movie',
      tmdbVoteCount: { gte: 5000 },
      adult:         false,
      tmdbDeletedAt: null,   // discovery filter
    });
    expect(poolCall.orderBy).toEqual([
      { tmdbVoteCount: 'desc' },
      { tmdbId:        'asc'  },
    ]);
    expect(poolCall.take).toBeUndefined();
    // The levels come from every voted film, not from the pool.
    const levelsCall = mockedMediaFindMany.mock.calls[1][0];
    expect(levelsCall.where).toEqual({
      mediaType:     'movie',
      tmdbVoteCount: { gt: 0 },
      adult:         false,
      tmdbDeletedAt: null,
    });
    expect(levelsCall.select).toEqual({ releaseDate: true, tmdbVoteCount: true });
    expect(levelsCall.take).toBeUndefined();
  });

  it('Case AT-2: revenue — filters non-null and orders by revenue desc with tmdbId tiebreaker', async () => {
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 1, revenue: BigInt(2_900_000_000) }),
      makeMediaItem({ tmdbId: 2, revenue: BigInt(2_800_000_000) }),
    ]);

    const result = await getTopMoviesAllTime({ mediaType: 'movie', sort: 'revenue', limit: 10 });

    expect(result).toHaveLength(2);
    expect(result[0].rank).toBe(1);
    expect(result[1].rank).toBe(2);

    const call = mockedMediaFindMany.mock.calls[0][0];
    expect(call.where).toEqual({
      mediaType:     'movie',
      revenue:       { not: null },
      adult:         false,
      tmdbDeletedAt: null,   // discovery filter
    });
    expect(call.orderBy).toEqual([
      { revenue: 'desc' },
      { tmdbId:  'asc'  },
    ]);
  });

  it('Case AT-3: empty result → returns [] (not null), no throw', async () => {
    mockedMediaFindMany.mockResolvedValueOnce([]);

    const result = await getTopMoviesAllTime({ mediaType: 'movie', sort: 'rating', limit: 10 });

    expect(result).toEqual([]);
    // Nothing to weigh, so the levels are not read.
    expect(mockedMediaFindMany).toHaveBeenCalledTimes(1);
  });

  it('Case AT-4: default limit = 100 when not specified', async () => {
    mockedMediaFindMany.mockResolvedValueOnce(
      Array.from({ length: 150 }, (_, i) => makeMediaItem({ tmdbId: 1000 + i, tmdbVoteCount: 20000 + i })),
    );

    const result = await getTopMoviesAllTime({ mediaType: 'movie', sort: 'rating' });

    expect(result).toHaveLength(100);
  });

  it('Case AT-5: rank assigned positionally (1..N) from sort order', async () => {
    mockedMediaFindMany.mockResolvedValueOnce(
      Array.from({ length: 5 }, (_, i) => makeMediaItem({ tmdbId: 100 + i })),
    );

    const result = await getTopMoviesAllTime({ mediaType: 'movie', sort: 'revenue', limit: 5 });

    expect(result.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(result.map((r) => r.tmdbId)).toEqual([100, 101, 102, 103, 104]);
  });

  it('Case AT-6: rating, series - the pool above 1,000 votes by the weighted rating, in one read', async () => {
    // Read in (votes desc) order. The pool's median is 5,000 votes, so the
    // 9.0 from 1,000 votes is pulled under the 8.8 from 9,000; the rule of
    // the movies would leave it first.
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 2, releaseDate: '2010-01-01', tmdbRating: 8.8, tmdbVoteCount: 9000 }),
      makeMediaItem({ tmdbId: 3, releaseDate: '2010-01-01', tmdbRating: 8.0, tmdbVoteCount: 5000 }),
      makeMediaItem({ tmdbId: 1, releaseDate: '2026-01-01', tmdbRating: 9.0, tmdbVoteCount: 1000 }),
    ]);

    const result = await getTopMoviesAllTime({ mediaType: 'tv', sort: 'rating', limit: 10 });

    expect(result.map((r) => r.tmdbId)).toEqual([2, 1, 3]);
    expect(mockedMediaFindMany).toHaveBeenCalledTimes(1);
    expect(mockedMediaFindMany.mock.calls[0][0].where).toEqual({
      mediaType:     'tv',
      tmdbVoteCount: { gte: 1000 },
      adult:         false,
      tmdbDeletedAt: null,
    });
  });
});
