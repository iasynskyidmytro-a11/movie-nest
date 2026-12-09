import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mocks must be declared before importing the SUT so vi can hoist them.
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
} from '@/lib/ranking-service';
import { prisma } from '@/lib/prisma';
import { discoverMoviesByYear, discoverTVByDecade } from '@/lib/tmdb';
import {
  getOrCreateMediaItem,
  enrichExistingMediaItem,
} from '@/lib/media-item-service';

type Mock = ReturnType<typeof vi.fn>;

const mockedDiscover = discoverMoviesByYear as unknown as Mock;
const mockedDiscoverTV = discoverTVByDecade as unknown as Mock;
const mockedGetOrCreate = getOrCreateMediaItem as unknown as Mock;
const mockedEnrich = enrichExistingMediaItem as unknown as Mock;
const mockedFindUnique = prisma.mediaItem.findUnique as unknown as Mock;
const mockedDeleteMany = prisma.topMovieRanking.deleteMany as unknown as Mock;
const mockedCreateMany = prisma.topMovieRanking.createMany as unknown as Mock;
const mockedTransaction = prisma.$transaction as unknown as Mock;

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
  (prisma.mediaItem.findMany as unknown as Mock).mockImplementation(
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

    expect(result.skipped).toBe(false);
    expect(result.candidates).toBe(100);
    expect(result.inserted).toBe(100);
    expect(result.catalogFailures).toBe(0);

    // All 5 top-rated pages requested (with page param forwarded), then the
    // most-voted pass - its first page is empty here, so it stops there.
    expect(mockedDiscover).toHaveBeenCalledTimes(6);
    // Movie rating snapshots ask TMDB with their own vote floor (100).
    expect(mockedDiscover).toHaveBeenNthCalledWith(1, { year: 1995, sort: 'rating', page: 1, voteCountGte: 100 });
    expect(mockedDiscover).toHaveBeenNthCalledWith(5, { year: 1995, sort: 'rating', page: 5, voteCountGte: 100 });
    expect(mockedDiscover).toHaveBeenNthCalledWith(6, { year: 1995, sort: 'votes', page: 1, voteCountGte: 100 });

    // createMany called once with 100 rows; ranks 1..100; ids 1..100; mediaType movie.
    expect(mockedCreateMany).toHaveBeenCalledTimes(1);
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toHaveLength(100);
    expect(createCall.data[0]).toEqual({ year: 1995, sort: 'rating', rank: 1, tmdbId: 1, mediaType: 'movie' });
    expect(createCall.data[99]).toEqual({ year: 1995, sort: 'rating', rank: 100, tmdbId: 100, mediaType: 'movie' });
  });

  it('Case 2: deletes previous rows for (year, sort) before insert, atomically', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(5, 1));

    await buildYearSnapshot({ year: 2000, mediaType: 'movie', sort: 'revenue' });

    // Both deleteMany and createMany are passed through $transaction together —
    // not as standalone awaits. Verify the transaction received both ops.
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

    expect(result.skipped).toBe(true);
    expect(result.candidates).toBe(0);
    expect(result.inserted).toBe(0);

    // Critically: no DB writes — empty response should not wipe an existing snapshot.
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDeleteMany).not.toHaveBeenCalled();
    expect(mockedCreateMany).not.toHaveBeenCalled();
    // Catalog ensure is also short-circuited.
    expect(mockedGetOrCreate).not.toHaveBeenCalled();
    expect(mockedEnrich).not.toHaveBeenCalled();
  });

  it('Case 4: partial dataset (<100 rows) → inserts only what exists, stops paging early', async () => {
    // Page 1: full 20. Page 2: 7 rows → signals end of data, loop breaks.
    mockedDiscover
      .mockResolvedValueOnce(makeDiscoverPage(20, 1))
      .mockResolvedValueOnce(makeDiscoverPage(7, 21));

    const result = await buildYearSnapshot({ year: 1932, mediaType: 'movie', sort: 'revenue' });

    expect(result.skipped).toBe(false);
    expect(result.candidates).toBe(27);
    expect(result.inserted).toBe(27);

    // Discover called twice — page 3 never requested because page 2 was short.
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
      .mockResolvedValueOnce({
        results: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, title: `M${i + 1}` })),
      })
      .mockResolvedValueOnce({
        // 5 dupes (ids 16..20) followed by 15 fresh ids 21..35
        results: [
          ...Array.from({ length: 5 }, (_, i) => ({ id: 16 + i, title: 'dupe' })),
          ...Array.from({ length: 15 }, (_, i) => ({ id: 21 + i, title: 'fresh' })),
        ],
      });

    const result = await buildYearSnapshot({ year: 2010, mediaType: 'movie', sort: 'rating' });

    // 20 (page1) + 20 (page2) raw — but 5 dupes drop → 35 unique.
    expect(result.candidates).toBe(35);
    expect(result.inserted).toBe(35);

    const createCall = mockedCreateMany.mock.calls[0][0];
    const insertedTmdbIds = createCall.data.map((r: { tmdbId: number }) => r.tmdbId);
    // No duplicates in the inserted set.
    expect(new Set(insertedTmdbIds).size).toBe(insertedTmdbIds.length);
    // Ranks are dense 1..35 — no gaps left from deduped slots.
    const ranks = createCall.data.map((r: { rank: number }) => r.rank);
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
    const mockedMediaFindManyLocal = prisma.mediaItem.findMany as unknown as Mock;
    mockedMediaFindManyLocal.mockResolvedValueOnce([
      { tmdbId: 101 },
      { tmdbId: 103 },
      { tmdbId: 105 },
    ]);

    const result = await buildYearSnapshot({ year: 1920, mediaType: 'movie', sort: 'revenue' });

    expect(result.candidates).toBe(5);   // total fetched from TMDB
    expect(result.inserted).toBe(3);     // post-filter
    expect(result.skipped).toBe(false);

    // The findMany that backed the filter received the right WHERE clause.
    const findManyCall = mockedMediaFindManyLocal.mock.calls[0][0];
    expect(findManyCall.where).toEqual({
      tmdbId:        { in: [101, 102, 103, 104, 105] },
      mediaType:     'movie',
      revenue:       { gt: 0 },
      tmdbDeletedAt: null,   // Step 7: discovery filter on snapshot creation
    });

    // Only 3 rows inserted, ranks dense 1..3 (no holes from filtered ids),
    // ordering preserved from the original TMDB candidate order.
    expect(mockedCreateMany).toHaveBeenCalledTimes(1);
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toHaveLength(3);
    expect(createCall.data.map((r: { tmdbId: number }) => r.tmdbId)).toEqual([101, 103, 105]);
    expect(createCall.data.map((r: { rank: number }) => r.rank)).toEqual([1, 2, 3]);
  });

  it('Case 9: rating sort skips revenue filter entirely', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(3, 200));

    await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    // No revenue filter for rating sort — findMany was never called from
    // the revenue-filter branch (it may still be called by other code
    // paths in the test setup, but not for the filter purpose).
    const mockedMediaFindManyLocal = prisma.mediaItem.findMany as unknown as Mock;
    expect(mockedMediaFindManyLocal).not.toHaveBeenCalled();

    // All 3 candidates pass through to the snapshot.
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toHaveLength(3);
  });

  // ─── TV branch ─────────────────────────────────────────────────────────────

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

    expect(result.skipped).toBe(false);
    expect(result.candidates).toBe(35);
    expect(result.inserted).toBe(35);
    expect(result.mediaType).toBe('tv');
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

// ─── getTopMoviesByYear ───────────────────────────────────────────────────────
const mockedRankingFindMany = prisma.topMovieRanking.findMany as unknown as Mock;
const mockedMediaFindMany = prisma.mediaItem.findMany as unknown as Mock;

function makeMediaItem(overrides: Partial<{
  tmdbId: number; title: string; releaseDate: string | null;
  posterPath: string | null; tmdbRating: number | null;
  tmdbVoteCount: number | null; overview: string | null;
  revenue: bigint | null;
}> = {}) {
  return {
    tmdbId:        overrides.tmdbId ?? 1,
    title:         overrides.title ?? 'Test Title',
    releaseDate:   overrides.releaseDate ?? '1995-06-15',
    posterPath:    overrides.posterPath ?? '/test.jpg',
    tmdbRating:    overrides.tmdbRating ?? 8.0,
    tmdbVoteCount: overrides.tmdbVoteCount ?? 1000,
    overview:      overrides.overview ?? 'Overview',
    revenue:       overrides.revenue ?? null,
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

    // Ranking query was scoped to (year, sort, mediaType=movie) with rank ASC and limit.
    expect(mockedRankingFindMany).toHaveBeenCalledWith({
      where:   { year: 1995, sort: 'rating', mediaType: 'movie' },
      orderBy: { rank: 'asc' },
      take:    10,
      select:  { tmdbId: true, rank: true },
    });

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
    // Only ids 1 and 3 returned — id 2 is missing.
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

describe('getTopMoviesAllTime', () => {
  it('Case AT-1: rating — vote_count >= 5000 pool, ordered by weighted rating', async () => {
    // Read in (votes desc) order. Every movie here is past the 10,000-vote
    // cap of the weighted rating, so more votes give no edge and the plain
    // rating decides: 9.0 from 12,000 stays above 8.8 from 60,000.
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 22, title: 'Many votes', tmdbRating: 8.8, tmdbVoteCount: 60000 }),
      makeMediaItem({ tmdbId: 33, title: 'Lower',      tmdbRating: 8.0, tmdbVoteCount: 30000 }),
      makeMediaItem({ tmdbId: 11, title: 'Fewer votes', tmdbRating: 9.0, tmdbVoteCount: 12000 }),
    ]);

    const result = await getTopMoviesAllTime({ mediaType: 'movie', sort: 'rating', limit: 10 });

    expect(result.map((r) => r.tmdbId)).toEqual([11, 22, 33]);
    expect(result.map((r) => r.rank)).toEqual([1, 2, 3]);
    expect(result[0]).toEqual({
      tmdbId: 11,
      rank: 1,
      mediaItem: expect.objectContaining({ title: 'Fewer votes' }),
    });

    // The whole pool above the floor is read (no take), in a stable order.
    expect(mockedMediaFindMany).toHaveBeenCalledTimes(1);
    const call = mockedMediaFindMany.mock.calls[0][0];
    expect(call.where).toEqual({
      mediaType:     'movie',
      tmdbVoteCount: { gte: 5000 },
      tmdbDeletedAt: null,   // Step 7: discovery filter
    });
    expect(call.orderBy).toEqual([
      { tmdbVoteCount: 'desc' },
      { tmdbId:        'asc'  },
    ]);
    expect(call.take).toBeUndefined();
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
      tmdbDeletedAt: null,   // Step 7: discovery filter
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
});
