import { describe, it, expect, vi, beforeEach, type Mock as MockOf } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findUnique: vi.fn(),
      findMany:   vi.fn(),
      count:      vi.fn(async () => 0),
    },
    topMovieRanking: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      findMany:   vi.fn(),
    },
    $transaction: vi.fn(),
    $queryRaw:    vi.fn(),
  },
}));

vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  discoverMoviesByYear: vi.fn(),
  discoverTVByDecade:   vi.fn(),
  discoverTitles:       vi.fn(),
  getMovieDetails:      vi.fn(),
}));

vi.mock('@/lib/media-item-service', () => ({
  getOrCreateMediaItem:    vi.fn(),
  enrichExistingMediaItem: vi.fn(),
  refreshMediaItem:        vi.fn(),
  storeListedRating:       vi.fn(),
}));

import {
  buildYearSnapshot,
  getTopMoviesByYear,
  getTopMoviesAllTime,
  buildEraVoteLevels,
  loadRankingTitles,
} from '@/lib/ranking-service';
import { AdultTitleError } from '@/lib/adult-content';
import { prisma } from '@/lib/prisma';
import { discoverMoviesByYear, discoverTitles, discoverTVByDecade, getMovieDetails, TmdbHttpError } from '@/lib/tmdb';
import {
  getOrCreateMediaItem,
  enrichExistingMediaItem,
  refreshMediaItem,
  storeListedRating,
} from '@/lib/media-item-service';

type Mock = ReturnType<typeof vi.fn>;
// The part of a write of ranking rows, and of a catalogue query, the tests read.
type RankingWrite = { data: { tmdbId: number; rank: number; mediaType: string }[] };
type MediaQuery = { where: { tmdbId: { in: number[] }; mediaType: string }; orderBy?: unknown; take?: number; select?: unknown };

const mockedDiscover = discoverMoviesByYear as unknown as Mock;
const mockedDiscoverTV = discoverTVByDecade as unknown as Mock;
const mockedGetOrCreate = getOrCreateMediaItem as unknown as MockOf<(tmdbId: number, mediaType: string) => Promise<unknown>>;
const mockedEnrich = enrichExistingMediaItem as unknown as Mock;
const mockedRefresh = refreshMediaItem as unknown as Mock;
const mockedDetails = getMovieDetails as unknown as MockOf<(tmdbId: number) => Promise<object>>;
const mockedDiscoverTitles = discoverTitles as unknown as Mock;
const mockedStoreListed = storeListedRating as unknown as MockOf<(tmdbId: number, mediaType: string, listed: { rating: number; votes: number }) => Promise<{ count: number }>>;
const mockedFindUnique = prisma.mediaItem.findUnique as unknown as Mock;
const mockedMediaFindMany = prisma.mediaItem.findMany as unknown as MockOf<(args: MediaQuery) => Promise<{ tmdbId: number }[]>>;
const mockedRankingFindMany = prisma.topMovieRanking.findMany as unknown as Mock;
// The films that the vote level of a year is worked out from.
const mockedLevelFilms = prisma.$queryRaw as unknown as MockOf<() => Promise<{ year: number; votes: number }[]>>;
const mockedDeleteMany = prisma.topMovieRanking.deleteMany as unknown as Mock;
const mockedCreateMany = prisma.topMovieRanking.createMany as unknown as MockOf<(args: RankingWrite) => Promise<{ count: number }>>;
const mockedTransaction = prisma.$transaction as unknown as MockOf<(ops: Promise<unknown>[]) => Promise<unknown[]>>;

// Helper: build a TMDB discover page with N synthetic results.
// Each result has a unique numeric id so by default no deduplication kicks in, and
// a smaller id has a higher rating. A page that is not full is the last one.
function makeDiscoverPage(count: number, startId = 1, date: object = { release_date: '1995-06-01' }) {
  return {
    total_pages: count < 20 ? 1 : 500,
    results: Array.from({ length: count }, (_, i) => ({
      id: startId + i,
      title: `Movie ${startId + i}`,
      vote_average: 9 - (startId + i) / 1000,
      vote_count:   5000,
      ...date,
    })),
  };
}
const aired = (first_air_date: string) => ({ first_air_date });

beforeEach(() => {
  vi.clearAllMocks();
  // Default: every catalog-row check finds nothing → forces getOrCreate path.
  mockedFindUnique.mockResolvedValue(null);
  mockedLevelFilms.mockResolvedValue([]);
  mockedGetOrCreate.mockResolvedValue({ id: 'mi_test', tmdbId: 0, mediaType: 'movie' });
  mockedEnrich.mockResolvedValue('skipped');
  mockedRefresh.mockResolvedValue('updated');
  // A film with a revenue, released in the year whose list was asked for.
  mockedDetails.mockImplementation(async (id) => ({ id, revenue: 1000, release_date: `${mockedDiscover.mock.lastCall![0].year}-06-01` }));
  mockedStoreListed.mockResolvedValue({ count: 1 });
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

    expect(result).toMatchObject({ skipped: false, candidates: 100, inserted: 30 });

    // All 5 pages requested, with the page and the vote floor of the year.
    expect(mockedDiscover).toHaveBeenCalledTimes(5);
    expect(mockedDiscover).toHaveBeenNthCalledWith(1, { year: 1995, sort: 'rating', page: 1, voteCountGte: 100 });
    expect(mockedDiscover).toHaveBeenNthCalledWith(5, { year: 1995, sort: 'rating', page: 5, voteCountGte: 100 });

    expect(mockedCreateMany).toHaveBeenCalledTimes(1);
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toHaveLength(30);
    expect(createCall.data[0]).toEqual({ year: 1995, sort: 'rating', rank: 1, tmdbId: 1, mediaType: 'movie' });
    expect(createCall.data[29]).toEqual({ year: 1995, sort: 'rating', rank: 30, tmdbId: 30, mediaType: 'movie' });
    // Nobody is asked about a film that has no place.
    expect(mockedGetOrCreate).toHaveBeenCalledTimes(30);
  });

  it('a revenue top keeps the 100 places and the order of TMDb, and stores no rating', async () => {
    for (let page = 0; page < 5; page++) {
      const { results } = makeDiscoverPage(20, 1 + page * 20);
      mockedDiscover.mockResolvedValueOnce({ total_pages: 500, results: results.map((film) => ({ ...film, vote_average: film.id / 20, vote_count: 3 })) });
    }

    const result = await buildYearSnapshot({ year: 1949, mediaType: 'movie', sort: 'revenue' });

    expect(result).toMatchObject({ candidates: 100, inserted: 100 });
    expect(mockedDiscover).toHaveBeenNthCalledWith(1, { year: 1949, sort: 'revenue', page: 1 });
    expect(mockedCreateMany.mock.calls[0][0].data.map((r) => r.tmdbId)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    expect(mockedStoreListed).not.toHaveBeenCalled();
  });

  it("a rating top goes by the full rating, then the votes, then the id, and its members get the numbers it was ordered by", async () => {
    const film = (id: number, vote_average: number, vote_count: number) => ({ id, vote_average, vote_count, release_date: '1995-06-01' });
    mockedDiscover.mockResolvedValueOnce({ total_pages: 1, results: [
      film(1, 8.1, 900), film(5, 8.302, 200), film(4, 8.302, 200), film(3, 8.302, 9000), film(2, 8.304, 100),
    ] });

    await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    expect(mockedCreateMany.mock.calls[0][0].data.map((r) => r.tmdbId)).toEqual([2, 3, 4, 5, 1]);
    expect(mockedStoreListed).toHaveBeenCalledTimes(5);
    expect(mockedStoreListed).toHaveBeenCalledWith(3, 'movie', expect.objectContaining({ rating: 8.302, votes: 9000 }));
  });

  it.each([
    ['a tenth of the level of the year, rounded up', 2015, 11_588, 1159],
    ['a whole tenth is not rounded up',              2015, 11_800, 1180],
    ['a new year, without a film in the catalogue',  2027, 11_588, 1159],
    ['a year of low votes: 100 at least',            2015, 900,    100],
    ['a year before the first level',                1950, 11_588, 100],
  ])('the vote floor of a year: %s', async (_name, year, level, floor) => {
    mockedLevelFilms.mockResolvedValue(filmsOfYear(2015, level));
    mockedDiscover.mockResolvedValueOnce({ total_pages: 1, results: [
      { id: 1, vote_average: 9, vote_count: floor - 1, release_date: `${year}-06-01` }, { id: 2, vote_average: 8, vote_count: floor, release_date: `${year}-06-01` },
    ] });

    await buildYearSnapshot({ year, mediaType: 'movie', sort: 'rating' });

    expect(mockedDiscover).toHaveBeenCalledWith({ year, sort: 'rating', page: 1, voteCountGte: floor });
    expect(mockedCreateMany.mock.calls[0][0].data.map((r) => r.tmdbId)).toEqual([2]);
  });

  it('a film that is hidden or no longer on TMDb gives its place to the next one', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(20, 1)).mockResolvedValueOnce(makeDiscoverPage(15, 21));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockedGetOrCreate.mockRejectedValueOnce(new TmdbHttpError(404, '/movie/1'));
    mockedMediaFindMany.mockImplementation(async ({ where }) => (where.tmdbId?.in ?? []).filter((id) => id !== 3).map((tmdbId) => ({ tmdbId })));

    const result = await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    const logged = errSpy.mock.calls.length;
    errSpy.mockRestore();
    expect(result).toMatchObject({ inserted: 30, skipped: false });
    expect(logged).toBe(0);
    const { data } = mockedCreateMany.mock.calls[0][0];
    expect(data.map((r) => r.tmdbId)).toEqual([2, ...Array.from({ length: 29 }, (_, i) => i + 4)]);
    expect(data.map((r) => r.rank)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it.each([
    ['movie', 1995, 'rating'], ['movie', 1995, 'revenue'], ['tv', 1990, 'rating'],
  ] as const)('%s/%i by %s: one title that could not be loaded stops the build, and the old snapshot stays', async (mediaType, year, sort) => {
    (mediaType === 'tv' ? mockedDiscoverTV : mockedDiscover).mockResolvedValueOnce(makeDiscoverPage(3, 1, mediaType === 'tv' ? aired('1995-06-01') : undefined));
    mockedGetOrCreate.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('no answer'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(buildYearSnapshot({ year, mediaType, sort })).rejects.toThrow(`1 of the titles of ${mediaType}/${year} by ${sort} could not be loaded`);

    errSpy.mockRestore();
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDeleteMany).not.toHaveBeenCalled();
    expect(mockedStoreListed).not.toHaveBeenCalled();
  });

  const entry = { id: 30, vote_average: 8, vote_count: 5000 };
  it.each([
    ['no list',                                { total_pages: 2 }],
    ['a list that is no list',                 { total_pages: 2, results: {} }],
    ['no number of pages',                     { results: [entry] }],
    ['an empty page that is not the last one', { total_pages: 3, results: [] }],
    ['an empty last page',                     { total_pages: 2, results: [] }],
    ['an entry without an id',                 { total_pages: 2, results: [entry, { ...entry, id: undefined }] }],
    ['an entry without a rating',              { total_pages: 2, results: [entry, { id: 31, vote_count: 5000 }] }],
    ['an entry without votes',                 { total_pages: 2, results: [entry, { id: 31, vote_average: 8 }] }],
    ['a rating outside of 0 to 10',            { total_pages: 2, results: [{ ...entry, vote_average: 83 }] }],
    ['an entry that is nothing',               { total_pages: 2, results: [null] }],
  ])('a second page with %s is no shorter list: nothing is loaded and nothing written', async (_, page) => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(20, 1)).mockResolvedValueOnce(page);

    await expect(buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' })).rejects.toThrow('page 2 of movie/1995 by rating');

    expect(mockedGetOrCreate).not.toHaveBeenCalled();
    expect(mockedTransaction).not.toHaveBeenCalled();
  });

  it('a short page is not the last one while TMDb says that there are more', async () => {
    mockedDiscover
      .mockResolvedValueOnce({ ...makeDiscoverPage(19, 1), total_pages: 2 })
      .mockResolvedValueOnce({ ...makeDiscoverPage(6, 20), total_pages: 2 });

    const result = await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    expect(mockedDiscover).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ candidates: 25, inserted: 25 });
  });

  it.each([['movie', 1949], ['tv', 1950], ['tv', 1995]] as const)('there is no rating top of %s/%i: nothing is asked and nothing written', async (mediaType, year) => {
    await expect(buildYearSnapshot({ year, mediaType, sort: 'rating' })).rejects.toThrow('There is no rating top');

    expect(mockedDiscover).not.toHaveBeenCalled();
    expect(mockedDiscoverTV).not.toHaveBeenCalled();
    expect(mockedTransaction).not.toHaveBeenCalled();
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

  it('Case 3: by revenue, empty TMDB response → no DB writes, returns skipped=true', async () => {
    mockedDiscover.mockResolvedValueOnce({ total_pages: 1, results: [] });

    const result = await buildYearSnapshot({ year: 1950, mediaType: 'movie', sort: 'revenue' });

    expect(result).toMatchObject({ skipped: true, candidates: 0, inserted: 0 });

    // Critically: no DB writes — empty response should not wipe an existing snapshot.
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDeleteMany).not.toHaveBeenCalled();
    expect(mockedCreateMany).not.toHaveBeenCalled();
    // Catalog ensure is also short-circuited.
    expect(mockedGetOrCreate).not.toHaveBeenCalled();
    expect(mockedEnrich).not.toHaveBeenCalled();
  });

  it.each([
    ['movie', 2026, 'an empty list', []],
    ['tv',    1960, 'an empty list', []],
    ['movie', 2026, 'a list below the vote floor', [{ id: 1, vote_average: 9, vote_count: 99, release_date: '2026-06-01' }]],
  ] as const)('Top Rated of %s/%i: %s empties the top', async (mediaType, year, _name, results) => {
    (mediaType === 'tv' ? mockedDiscoverTV : mockedDiscover).mockResolvedValueOnce({ total_pages: 1, results });

    const result = await buildYearSnapshot({ year, mediaType, sort: 'rating' });

    expect(result).toMatchObject({ inserted: 0, skipped: false });
    expect(mockedGetOrCreate).not.toHaveBeenCalled();
    expect(mockedDeleteMany).toHaveBeenCalledWith({ where: { year, sort: 'rating', mediaType } });
    expect(mockedCreateMany).toHaveBeenCalledWith({ data: [] });
  });

  it.each([
    ['movie', 2026, '2026-', 100], ['tv', 1960, '196', 200],
  ] as const)('Top Rated of %s/%i: an empty list is not believed while the catalogue holds a title for it, and the old top stays', async (mediaType, year, period, floor) => {
    (mediaType === 'tv' ? mockedDiscoverTV : mockedDiscover).mockResolvedValueOnce({ total_pages: 1, results: [] });
    vi.mocked(prisma.mediaItem.count).mockResolvedValueOnce(1);

    await expect(buildYearSnapshot({ year, mediaType, sort: 'rating' })).rejects.toThrow(`TMDb lists no title for ${mediaType}/${year} by rating`);

    expect(prisma.mediaItem.count).toHaveBeenCalledWith({
      where: { mediaType, tmdbDeletedAt: null, adult: false, tmdbVoteCount: { gte: floor }, releaseDate: { startsWith: period } },
    });
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDeleteMany).not.toHaveBeenCalled();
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
        total_pages: 2,
        results: [
          ...makeDiscoverPage(5, 16).results,
          ...makeDiscoverPage(15, 21).results,
        ],
      });

    const result = await buildYearSnapshot({ year: 2010, mediaType: 'movie', sort: 'revenue' });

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
      releaseDate:   { startsWith: '1920-', lte: new Date().toISOString().slice(0, 10) },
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

  it.each([
    ['without a revenue',            { revenue: 0, release_date: '2026-03-01' }],
    ['with an unknown revenue',      { revenue: null, release_date: '2026-03-01' }],
    ['without a release date',       { revenue: 900, release_date: '' }],
    ['with a date still to come',    { revenue: 900, release_date: '2026-06-16' }],
    ['of another year',              { revenue: 900, release_date: '2025-12-31' }],
  ])('Top Grossing: a film %s that TMDb lists is not put into the catalogue', async (_name, details) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') });
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(2, 1));
    mockedDetails.mockResolvedValueOnce({ id: 1, ...details }).mockResolvedValueOnce({ id: 2, revenue: 1, release_date: '2026-06-15' });

    const result = await buildYearSnapshot({ year: 2026, mediaType: 'movie', sort: 'revenue' }).finally(() => vi.useRealTimers());

    expect(mockedGetOrCreate.mock.calls).toEqual([[2, 'movie']]);
    expect(result).toMatchObject({ candidates: 2, inserted: 1 });
    expect(mockedCreateMany.mock.calls[0][0].data).toMatchObject([{ tmdbId: 2, rank: 1 }]);
  });

  it.each([
    ['revenue', { release_date: '1995-06-01' }], ['release date', { revenue: 900 }],
  ])('Top Grossing: an answer that does not tell the %s is a failure and not a film without one: the old top stays', async (_name, details) => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(2, 1));
    mockedDetails.mockResolvedValueOnce({ id: 1, ...details });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'revenue' })).rejects.toThrow('1 of the titles of movie/1995 by revenue could not be loaded');

    errSpy.mockRestore();
    expect(mockedGetOrCreate.mock.calls).toEqual([[2, 'movie']]);
    expect(mockedTransaction).not.toHaveBeenCalled();
  });

  it('Top Grossing: a film that the catalogue holds is read anew, unless it was within a day', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(3, 1));
    mockedFindUnique
      .mockResolvedValueOnce({ tmdbSyncedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .mockResolvedValueOnce({ tmdbSyncedAt: new Date() })
      .mockResolvedValueOnce({ tmdbSyncedAt: null });

    await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'revenue' });

    expect(mockedRefresh.mock.calls).toEqual([[1, 'movie'], [3, 'movie']]);
    expect(mockedGetOrCreate).not.toHaveBeenCalled();
  });

  it('Top Grossing: when no listed film belongs there, the old top goes, and the rest of the list is not asked about', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(20, 1)).mockResolvedValueOnce(makeDiscoverPage(5, 21));
    mockedDetails.mockImplementation(async (id) => ({ id, revenue: 0, release_date: '1925-06-01' }));

    const result = await buildYearSnapshot({ year: 1925, mediaType: 'movie', sort: 'revenue' });

    expect(result).toMatchObject({ inserted: 0, skipped: false });
    expect(mockedDetails).toHaveBeenCalledTimes(20);
    expect(mockedGetOrCreate).not.toHaveBeenCalled();
    expect(mockedDeleteMany).toHaveBeenCalledWith({ where: { year: 1925, sort: 'revenue', mediaType: 'movie' } });
    expect(mockedCreateMany).toHaveBeenCalledWith({ data: [] });
  });

  it.each([
    ['movie', 1995, { release_date: '1994-12-31' }], ['movie', 1995, {}], ['tv', 1990, { first_air_date: '2000-01-01' }],
  ] as const)('Top Rated of %s/%i: a title with the date %o is no candidate', async (mediaType, year, date) => {
    const right = mediaType === 'tv' ? aired('1999-12-31') : undefined;
    (mediaType === 'tv' ? mockedDiscoverTV : mockedDiscover).mockResolvedValueOnce({
      total_pages: 1, results: [...makeDiscoverPage(1, 1, date).results, ...makeDiscoverPage(1, 2, right).results],
    });

    await buildYearSnapshot({ year, mediaType, sort: 'rating' });

    expect(mockedGetOrCreate.mock.calls).toEqual([[2, mediaType]]);
    expect(mockedCreateMany.mock.calls[0][0].data).toMatchObject([{ tmdbId: 2, rank: 1 }]);
  });

  it('Case 9: rating sort leaves out hidden titles and asks nothing about the revenue', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(3, 200));
    mockedMediaFindMany.mockResolvedValueOnce([{ tmdbId: 200 }, { tmdbId: 202 }]);

    await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    expect(mockedMediaFindMany.mock.calls[0][0].where).toEqual({ tmdbId: { in: [200, 201, 202] }, mediaType: 'movie', adult: false, tmdbDeletedAt: null });
    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data).toMatchObject([{ tmdbId: 200, rank: 1 }, { tmdbId: 202, rank: 2 }]);
  });

  it('Case 10: an adult title is no candidate', async () => {
    const page = makeDiscoverPage(20, 1);
    const results = page.results.map((film) => (film.id === 7 ? { ...film, adult: true } : film));
    mockedDiscover.mockResolvedValueOnce({ total_pages: 2, results }).mockResolvedValueOnce(makeDiscoverPage(5, 21));

    const result = await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'revenue' });

    expect(mockedDiscover).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ candidates: 24, inserted: 24 });
    expect(mockedGetOrCreate).not.toHaveBeenCalledWith(7, 'movie');
  });

  it('Case 11: a title that is refused as adult is skipped and is no failure', async () => {
    mockedDiscover.mockResolvedValueOnce(makeDiscoverPage(3, 1));
    mockedGetOrCreate.mockRejectedValueOnce(new AdultTitleError('movie', 1));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await buildYearSnapshot({ year: 1995, mediaType: 'movie', sort: 'rating' });

    const logged = errSpy.mock.calls.length;
    errSpy.mockRestore();
    expect(result).toMatchObject({ candidates: 3, inserted: 2 });
    expect(logged).toBe(0);
  });

  it('Case TV-1: tv branch calls discoverTVByDecade with decade arg, not discoverMoviesByYear', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(20, 1, aired('1990-01-01')));
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(15, 21, aired('1999-12-31'))); // short page → stops

    const result = await buildYearSnapshot({ year: 1990, mediaType: 'tv', sort: 'rating' });

    expect(mockedDiscover).not.toHaveBeenCalled();
    expect(mockedDiscoverTV).toHaveBeenCalledTimes(2);
    // year=1990 from caller maps to decade=1990 inside the helper (1990s)
    expect(mockedDiscoverTV).toHaveBeenNthCalledWith(1, { decade: 1990, page: 1, voteCountGte: 1000 });
    expect(mockedDiscoverTV).toHaveBeenNthCalledWith(2, { decade: 1990, page: 2, voteCountGte: 1000 });

    expect(result).toMatchObject({ skipped: false, candidates: 35, inserted: 30, mediaType: 'tv' });
  });

  it('the vote floor of a decade is 200 up to the 1980s', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(1, 1, aired('1985-06-01')));

    await buildYearSnapshot({ year: 1980, mediaType: 'tv', sort: 'rating' });

    expect(mockedDiscoverTV).toHaveBeenCalledWith({ decade: 1980, page: 1, voteCountGte: 200 });
  });

  it('Case TV-2: tv snapshot rows carry mediaType=tv (not movie) and the right year', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(3, 100, aired('1985-06-01')));

    await buildYearSnapshot({ year: 1980, mediaType: 'tv', sort: 'rating' });

    const createCall = mockedCreateMany.mock.calls[0][0];
    expect(createCall.data[0]).toEqual({
      year: 1980, sort: 'rating', rank: 1, tmdbId: 100, mediaType: 'tv',
    });
    expect(createCall.data[2].mediaType).toBe('tv');
  });

  it('Case TV-3: tv deleteMany scopes by mediaType=tv (does not wipe movie snapshots)', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(2, 1, aired('2015-06-01')));

    await buildYearSnapshot({ year: 2010, mediaType: 'tv', sort: 'rating' });

    expect(mockedDeleteMany).toHaveBeenCalledWith({
      where: { year: 2010, sort: 'rating', mediaType: 'tv' },
    });
  });

  it('Case TV-4: tv branch skips revenue-filter even if revenue sort is somehow attempted', async () => {
    // The assert at function top should reject this, but verify defensively.
    await expect(
      buildYearSnapshot({ year: 1990, mediaType: 'tv', sort: 'revenue' }),
    ).rejects.toThrow(/only rating, votes are supported/);

    // No DB writes attempted before the assert.
    expect(mockedTransaction).not.toHaveBeenCalled();
    expect(mockedDiscoverTV).not.toHaveBeenCalled();
  });

  it('Case TV-5: tv ensures MediaItem with mediaType=tv (not movie)', async () => {
    mockedDiscoverTV.mockResolvedValueOnce(makeDiscoverPage(2, 555, aired('2005-06-01')));

    await buildYearSnapshot({ year: 2000, mediaType: 'tv', sort: 'rating' });

    expect(mockedGetOrCreate).toHaveBeenCalledWith(555, 'tv');
    expect(mockedGetOrCreate).toHaveBeenCalledWith(556, 'tv');
  });
});

// `count` films of one release year whose 20th most-voted has `level` votes:
// the first twenty stand at or above it, the rest below.
function votesOfYear(level: number, count = 25): number[] {
  return Array.from({ length: count }, (_, i) => (i < 20 ? level + (19 - i) : Math.max(1, level - (i - 19))));
}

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

const RATING_ORDER = [
  { tmdbRating:    { sort: 'desc', nulls: 'last' } },
  { tmdbVoteCount: { sort: 'desc', nulls: 'last' } },
  { tmdbId: 'asc' },
];

describe('getTopMoviesByYear', () => {
  it('Case A: a revenue top is in the stored order', async () => {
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

    const result = await getTopMoviesByYear({ year: 1995, mediaType: 'movie', sort: 'revenue', limit: 10 });

    expect(result).not.toBeNull();
    expect(result).toHaveLength(3);
    // Order driven by rankingRows (rank ASC), not by mediaItem fetch order.
    expect(result![0]).toEqual({ tmdbId: 100, rank: 1, mediaItem: expect.objectContaining({ title: 'First' }) });
    expect(result![1]).toEqual({ tmdbId: 200, rank: 2, mediaItem: expect.objectContaining({ title: 'Second' }) });
    expect(result![2]).toEqual({ tmdbId: 300, rank: 3, mediaItem: expect.objectContaining({ title: 'Third' }) });

    // Ranking query was scoped to (year, sort, mediaType=movie), rank ASC.
    // (The limit: Case D.)
    expect(mockedRankingFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where:   { year: 1995, sort: 'revenue', mediaType: 'movie' },
      orderBy: { rank: 'asc' },
    }));

    // MediaItem query is a single batched IN(...) — no N+1.
    expect(mockedMediaFindMany).toHaveBeenCalledTimes(1);
    const mediaCall = mockedMediaFindMany.mock.calls[0][0];
    expect(mediaCall.where.tmdbId.in).toEqual([100, 200, 300]);
    expect(mediaCall.where.mediaType).toBe('movie');
  });

  // That the database then gives them in this order: `rankings-postgres.test.ts`.
  it('a rating top: the limit cuts the members in the order of their present rating and not in the stored one, and no vote floor is worked out', async () => {
    mockedRankingFindMany.mockResolvedValueOnce([{ tmdbId: 100, rank: 1 }, { tmdbId: 200, rank: 2 }, { tmdbId: 300, rank: 3 }]);
    mockedMediaFindMany.mockResolvedValueOnce([makeMediaItem({ tmdbId: 300 }), makeMediaItem({ tmdbId: 100 })]);

    const result = await getTopMoviesByYear({ year: 1995, mediaType: 'movie', sort: 'rating', limit: 2 });

    expect(result!.map(({ tmdbId, rank }) => [tmdbId, rank])).toEqual([[300, 1], [100, 2]]);
    expect(mockedRankingFindMany.mock.calls[0][0]).not.toHaveProperty('take');
    expect(mockedMediaFindMany.mock.calls[0][0]).toMatchObject({
      where:   { tmdbId: { in: [100, 200, 300] }, mediaType: 'movie', adult: false, tmdbDeletedAt: null },
      orderBy: RATING_ORDER,
      take:    2,
    });
    expect(mockedLevelFilms).not.toHaveBeenCalled();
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

  it('Case D: the limit of a revenue top is forwarded to the ranking query', async () => {
    mockedRankingFindMany.mockResolvedValueOnce([{ tmdbId: 1, rank: 1 }]);
    mockedMediaFindMany.mockResolvedValueOnce([makeMediaItem({ tmdbId: 1 })]);

    await getTopMoviesByYear({ year: 1995, mediaType: 'movie', sort: 'revenue', limit: 100 });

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

describe('getTopMoviesAllTime', () => {
  it.each([['movie', 5000], ['tv', 1000]] as const)('rating, %s: everything from %i votes, by the rating as it stands, in one read', async (mediaType, floor) => {
    mockedMediaFindMany.mockResolvedValueOnce([makeMediaItem({ tmdbId: 22, title: 'First' }), makeMediaItem({ tmdbId: 11 })]);

    const result = await getTopMoviesAllTime({ mediaType, sort: 'rating' });

    expect(result.map(({ tmdbId, rank }) => [tmdbId, rank])).toEqual([[22, 1], [11, 2]]);
    expect(result[0].mediaItem).toMatchObject({ title: 'First' });
    expect(mockedMediaFindMany).toHaveBeenCalledTimes(1);
    expect(mockedMediaFindMany.mock.calls[0][0]).toMatchObject({
      where:   { mediaType, tmdbVoteCount: { gte: floor }, adult: false, tmdbDeletedAt: null },
      orderBy: RATING_ORDER,
      take:    100,
    });
  });

  it('Case AT-2: revenue — filters non-null and released, and orders by revenue desc with tmdbId tiebreaker', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') });
    mockedMediaFindMany.mockResolvedValueOnce([
      makeMediaItem({ tmdbId: 1, revenue: BigInt(2_900_000_000) }),
      makeMediaItem({ tmdbId: 2, revenue: BigInt(2_800_000_000) }),
    ]);

    const result = await getTopMoviesAllTime({ mediaType: 'movie', sort: 'revenue', limit: 10 })
      .finally(() => vi.useRealTimers());

    expect(result).toHaveLength(2);
    expect(result[0].rank).toBe(1);
    expect(result[1].rank).toBe(2);

    const call = mockedMediaFindMany.mock.calls[0][0];
    expect(call.where).toEqual({
      mediaType:     'movie',
      revenue:       { not: null },
      releaseDate:   { gt: '', lte: '2026-06-15' },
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

// The tops of series need the list by votes alone. What the list by revenue has to
// reach is decided by the database: `rankings-postgres.test.ts`.
describe('loadRankingTitles', () => {
  const page = (startId: number, votes: number, total_pages = 9) => ({
    total_pages,
    results: makeDiscoverPage(20, startId).results.map((title) => ({ ...title, vote_count: votes })),
  });
  const pagesRead = () => mockedDiscoverTitles.mock.calls.length;

  it('loads the titles that the catalogue does not hold, gives all of them the numbers of the list, and counts one that fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockedDiscoverTitles.mockResolvedValueOnce({ total_pages: 1, results: [
      ...makeDiscoverPage(4, 1).results,
      { id: 99, vote_average: 9, vote_count: 9000, adult: true },
    ] });
    const held = new Set([1]);
    mockedStoreListed.mockImplementation(async (id: number) => ({ count: held.has(id) ? 1 : 0 }));
    mockedGetOrCreate.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error('no answer');
      if (id === 3) throw new AdultTitleError('tv', 3);
      held.add(id);
    });

    const result = await loadRankingTitles({ mediaType: 'tv', year: 1990 });

    errSpy.mockRestore();
    expect(result).toEqual({ listed: 4, added: 1, failed: 1 });
    expect(mockedDiscoverTitles.mock.calls).toEqual([[{ mediaType: 'tv', by: 'votes', year: 1990, voteCountGte: 100, page: 1 }]]);
    expect(mockedGetOrCreate.mock.calls).toEqual([[2, 'tv'], [3, 'tv'], [4, 'tv']]);
    expect(mockedStoreListed).toHaveBeenLastCalledWith(4, 'tv', expect.objectContaining({ rating: 9 - 4 / 1000, votes: 5000 }));
  });

  it('a decade: until there are more titles than places', async () => {
    mockedDiscoverTitles.mockResolvedValueOnce(page(1, 9000)).mockResolvedValueOnce(page(21, 8000));

    await loadRankingTitles({ mediaType: 'tv', year: 1990 });

    expect(pagesRead()).toBe(2);
  });

  it('all time: every title down to 1,000 votes, and no fewer than there are places', async () => {
    for (let i = 0; i < 6; i++) mockedDiscoverTitles.mockResolvedValueOnce(page(1 + 20 * i, 1000));
    mockedDiscoverTitles.mockResolvedValueOnce(page(121, 999));
    await loadRankingTitles({ mediaType: 'tv', year: null });
    expect(pagesRead()).toBe(7);

    mockedDiscoverTitles.mockClear();
    for (let i = 0; i < 6; i++) mockedDiscoverTitles.mockResolvedValueOnce(page(1 + 20 * i, 500));
    await loadRankingTitles({ mediaType: 'tv', year: null });
    expect(pagesRead()).toBe(6);
  });

  it.each([
    [null, [[5, 'movie']]],
    // Of a year the list has a floor of 100 votes, and that many make a film one for Most Voted.
    [2026, [[1, 'movie'], [2, 'movie'], [3, 'movie'], [4, 'movie'], [5, 'movie']]],
  ])('by revenue, year %s: of all time only a released film with a revenue is put into the catalogue', async (year, stored) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') });
    mockedDiscoverTitles.mockResolvedValueOnce({ total_pages: 1, results: [] }).mockResolvedValueOnce({ total_pages: 1, results: makeDiscoverPage(5, 1).results });
    mockedStoreListed.mockResolvedValue({ count: 0 });
    const says: Record<number, object> = {
      1: { revenue: 1_000_000_000, release_date: '' }, 2: { revenue: 900, release_date: null },
      3: { revenue: 800, release_date: '2026-06-16' }, 4: { revenue: 0, release_date: '1994-05-04' }, 5: { revenue: 1, release_date: '2026-06-15' },
    };
    mockedDetails.mockImplementation(async (id) => ({ id, ...says[id] }));

    const result = await loadRankingTitles({ mediaType: 'movie', year }).finally(() => vi.useRealTimers());

    expect(mockedGetOrCreate.mock.calls).toEqual(stored);
    expect(result).toEqual({ listed: 5, added: stored.length, failed: 0 });
  });

  it("a title below 100 votes is not put into the catalogue, whatever TMDb's filter lets through, and one that is there gets its votes", async () => {
    const listed = (votesById: [number, number][]) => ({
      total_pages: 1, results: votesById.map(([id, vote_count]) => ({ ...makeDiscoverPage(1, id).results[0], vote_count })),
    });
    mockedDiscoverTitles.mockResolvedValueOnce(listed([[1, 100], [2, 99]])).mockResolvedValueOnce(listed([[3, 100], [4, 99], [5, 99]]));
    mockedStoreListed.mockImplementation(async (id) => ({ count: id === 5 ? 1 : 0 }));

    const result = await loadRankingTitles({ mediaType: 'movie', year: 1995 });

    expect(mockedGetOrCreate.mock.calls).toEqual([[1, 'movie'], [3, 'movie']]);
    expect(mockedStoreListed).toHaveBeenCalledWith(5, 'movie', expect.objectContaining({ votes: 99 }));
    expect(result).toEqual({ listed: 5, added: 2, failed: 0 });
  });

  it('a page that cannot be read is an error and no shorter list', async () => {
    mockedDiscoverTitles.mockResolvedValueOnce(page(1, 9000, 2)).mockResolvedValueOnce({ total_pages: 2, results: [] });

    await expect(loadRankingTitles({ mediaType: 'tv', year: null })).rejects.toThrow('page 2 of tv/all time by votes');
  });
});
