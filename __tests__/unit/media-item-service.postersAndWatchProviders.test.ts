import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Loaders of lib/media-item-service.ts that read TMDb through a column of the
// MediaItem row: getPostersForMediaItem and getWatchProvidersForMediaItem.
// Both follow one pattern - serve the stored value while it is younger than
// the time limit, otherwise ask TMDb and store the answer; a 404 is stored as
// "nothing", and after any other failure the stored value is served with its old
// date, or the failure is thrown on when nothing is stored. The cases they share
// run for both from the LOADERS table; what only one of them does comes after it,
// and last what the posters and the frames make of an answer that cannot be read.
// What the routes answer then: __tests__/integration/tmdb-unavailable.test.ts.

vi.mock('@/lib/prisma', () => ({
  prisma: { mediaItem: { findUnique: vi.fn(), update: vi.fn() } },
}));

// importOriginal keeps the real `TmdbHttpError`: the loaders tell a 404 from
// any other failure with `instanceof`.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  fetchMediaImages:    vi.fn(),
  fetchWatchProviders: vi.fn(),
}));

// Gives no address, so no poster thumbnail is downloaded for a fingerprint.
vi.mock('@/lib/tmdb-image', () => ({
  buildPosterUrl: vi.fn(),
}));

import type { MediaItem } from '@prisma/client';
import { getBackdropsForMediaItem, getPostersForMediaItem, getWatchProvidersForMediaItem } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { fetchMediaImages, fetchWatchProviders, TmdbHttpError, TmdbTimeoutError } from '@/lib/tmdb';

const findUnique = vi.mocked(prisma.mediaItem.findUnique, { partial: true });
const update     = vi.mocked(prisma.mediaItem.update);

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

const TMDB_IMAGES = {
  id: 550,
  posters: [
    { file_path: '/a.jpg', iso_639_1: 'en', width: 800, height: 1200, vote_average: 7.5, vote_count: 100 },
    { file_path: '/b.jpg', iso_639_1: 'fr', width: 800, height: 1200, vote_average: 8.5, vote_count: 50 },
    { file_path: '/c.jpg', iso_639_1: null, width: 800, height: 1200, vote_average: 7.5, vote_count: 200 },
  ],
};

const TMDB_PROVIDERS = {
  id: 550,
  results: {
    US: {
      link: 'https://www.themoviedb.org/movie/550/watch?locale=US',
      flatrate: [
        { logo_path: '/netflix.jpg', provider_id: 8, provider_name: 'Netflix', display_priority: 0 },
      ],
      rent: [
        { logo_path: '/apple.jpg', provider_id: 2, provider_name: 'Apple TV', display_priority: 1 },
      ],
    },
    UA: {
      link: 'https://www.themoviedb.org/movie/550/watch?locale=UA',
      flatrate: [
        { logo_path: '/megogo.jpg', provider_id: 580, provider_name: 'Megogo', display_priority: 0 },
      ],
    },
  },
};

const loadPosters = async (tmdbId: number, mediaType: 'movie' | 'tv') => (await getPostersForMediaItem(tmdbId, mediaType)).images;

// One row per loader: where it keeps its value, how long the value lives, and
// what it makes of a TMDb answer.
const LOADERS = [
  {
    name:           'getPostersForMediaItem',
    load:           loadPosters,
    askTmdb:        vi.mocked(fetchMediaImages),
    jsonColumn:     'postersJson',
    syncedAtColumn: 'postersSyncedAt',
    // TMDb's terms cap a cache at 6 months; posters expire at 150 days.
    ttlDays:        150,
    freshDays:      100,
    staleDays:      160,
    cached:         [{ filePath: '/cached.jpg', iso639_1: 'en', width: 800, height: 1200, voteAverage: 8.0, voteCount: 999 }],
    tmdbAnswer:     TMDB_IMAGES,
    // Best vote first, more votes first among equals: /b.jpg (8.5), then
    // /c.jpg (7.5, 200 votes), then /a.jpg (7.5, 100 votes).
    expectTmdbAnswer: (out: unknown) =>
      expect((out as Array<{ filePath: string }>).map((p) => p.filePath)).toEqual(['/b.jpg', '/c.jpg', '/a.jpg']),
    nothing:        [],
  },
  {
    name:           'getWatchProvidersForMediaItem',
    load:           getWatchProvidersForMediaItem,
    askTmdb:        vi.mocked(fetchWatchProviders),
    jsonColumn:     'watchProvidersJson',
    syncedAtColumn: 'watchProvidersSyncedAt',
    ttlDays:        7,
    freshDays:      5,
    staleDays:      8,
    cached:         { id: 550, results: { US: { link: 'cached', flatrate: [] } } },
    tmdbAnswer:     TMDB_PROVIDERS,
    // The whole answer with every region: the route cuts out the user's
    // region, so one stored row serves all of them.
    expectTmdbAnswer: (out: unknown) => expect(out).toEqual(TMDB_PROVIDERS),
    nothing:        { results: {} },
  },
];

beforeEach(() => {
  vi.resetAllMocks();
});

describe.each(LOADERS)('$name', ({
  load, askTmdb, jsonColumn, syncedAtColumn, ttlDays, freshDays, staleDays,
  cached, tmdbAnswer, expectTmdbAnswer, nothing,
}) => {
  /**
   * The MediaItem row as the loader reads it: the stored value and when it
   * was stored. The two columns differ by loader, so the compiler does not
   * know their names: hence the cast.
   */
  const rowWith = (value: unknown, syncedAt: Date | null) =>
    ({ [jsonColumn]: value, [syncedAtColumn]: syncedAt }) as Partial<MediaItem>;
  /** What the loader wrote to the row. */
  const written = () => update.mock.calls[0][0] as { where: unknown; data: Record<string, unknown> };

  it('returns the cached value from DB without touching TMDb (cache HIT)', async () => {
    findUnique.mockResolvedValue(rowWith(cached, daysAgo(1)));

    const out = await load(550, 'movie');

    expect(out).toEqual(cached);
    expect(askTmdb).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('fetches from TMDb and writes back when MediaItem exists with nothing cached (cache MISS)', async () => {
    findUnique.mockResolvedValue(rowWith(null, null));
    askTmdb.mockResolvedValue(tmdbAnswer);

    const out = await load(550, 'movie');

    expect(askTmdb).toHaveBeenCalledWith(550, 'movie');
    expect(update).toHaveBeenCalledTimes(1);
    expect(written().where).toEqual({ tmdbId_mediaType: { tmdbId: 550, mediaType: 'movie' } });
    expect(written().data[syncedAtColumn]).toBeInstanceOf(Date);
    // What is stored is what is returned.
    expect(written().data[jsonColumn]).toEqual(out);
    expectTmdbAnswer(out);
  });

  it('fetches from TMDb but skips DB write when no MediaItem row exists', async () => {
    findUnique.mockResolvedValue(null);
    askTmdb.mockResolvedValue(tmdbAnswer);

    const out = await load(550, 'movie');

    expect(askTmdb).toHaveBeenCalledWith(550, 'movie');
    expect(update).not.toHaveBeenCalled();
    expectTmdbAnswer(out);
  });

  it('treats syncedAt set + stored value null as a miss (defensive)', async () => {
    findUnique.mockResolvedValue(rowWith(null, new Date()));
    askTmdb.mockResolvedValue(tmdbAnswer);

    await load(550, 'movie');

    expect(askTmdb).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('handles TV mediaType', async () => {
    findUnique.mockResolvedValue(rowWith(null, null));
    askTmdb.mockResolvedValue(tmdbAnswer);

    await load(550, 'tv');

    expect(askTmdb).toHaveBeenCalledWith(550, 'tv');
    expect(written().where).toEqual({ tmdbId_mediaType: { tmdbId: 550, mediaType: 'tv' } });
  });

  // TMDb's own error class with a status: only a 404 is an answer ("nothing
  // for this title"). A plain Error would pass even if a failure of TMDb were
  // stored as an empty result.
  it.each([429, 503])('TMDb answers %i: thrown on, and nothing is stored as the answer', async (status) => {
    findUnique.mockResolvedValue(null);
    askTmdb.mockRejectedValue(new TmdbHttpError(status, '/movie/550'));

    await expect(load(550, 'movie')).rejects.toMatchObject({ name: 'TmdbHttpError', status });
    expect(update).not.toHaveBeenCalled();
  });

  it('no answer from TMDb in time: a stale row is served, and keeps its value and its date', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    findUnique.mockResolvedValue(rowWith(cached, daysAgo(staleDays)));
    askTmdb.mockRejectedValue(new TmdbTimeoutError(15_000, '/movie/550'));

    expect(await load(550, 'movie')).toEqual(cached);
    expect(update).not.toHaveBeenCalled();
  });

  it('caches 404 as "nothing" on existing MediaItem (orphan rows)', async () => {
    findUnique.mockResolvedValue(rowWith(null, null));
    askTmdb.mockRejectedValue(new TmdbHttpError(404, '/movie/1684003'));

    const out = await load(1684003, 'movie');

    expect(out).toEqual(nothing);
    expect(update).toHaveBeenCalledTimes(1);
    expect(written().data[jsonColumn]).toEqual(nothing);
    expect(written().data[syncedAtColumn]).toBeInstanceOf(Date);
  });

  it('returns "nothing" on 404 with no MediaItem row but does not write', async () => {
    findUnique.mockResolvedValue(null);
    askTmdb.mockRejectedValue(new TmdbHttpError(404, '/movie/1684003'));

    const out = await load(1684003, 'movie');

    expect(out).toEqual(nothing);
    expect(update).not.toHaveBeenCalled();
  });

  it('after a 404-cached row, subsequent calls hit the DB and skip TMDb entirely', async () => {
    // The row as it is AFTER a 404 was cached.
    findUnique.mockResolvedValue(rowWith(nothing, new Date()));

    const out = await load(1684003, 'movie');

    expect(out).toEqual(nothing);
    expect(askTmdb).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it(`returns the cached value when synced ${freshDays} days ago, within the ${ttlDays}-day TTL`, async () => {
    findUnique.mockResolvedValue(rowWith(cached, daysAgo(freshDays)));

    const out = await load(550, 'movie');

    expect(out).toEqual(cached);
    expect(askTmdb).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it(`refetches from TMDb and overwrites when synced ${staleDays} days ago, past the ${ttlDays}-day TTL`, async () => {
    const syncedAt = daysAgo(staleDays);
    findUnique.mockResolvedValue(rowWith(cached, syncedAt));
    askTmdb.mockResolvedValue(tmdbAnswer);

    const out = await load(550, 'movie');

    expect(askTmdb).toHaveBeenCalledWith(550, 'movie');
    expect(update).toHaveBeenCalledTimes(1);
    // The fresh TMDb answer, not the stale cache.
    expectTmdbAnswer(out);
    const writtenAt = written().data[syncedAtColumn] as Date;
    expect(writtenAt.getTime()).toBeGreaterThan(syncedAt.getTime());
  });
});

describe('getPostersForMediaItem - posters only', () => {
  it('returns empty list when TMDb returns empty posters', async () => {
    findUnique.mockResolvedValue({ postersJson: null, postersSyncedAt: null });
    vi.mocked(fetchMediaImages).mockResolvedValue({ id: 550, posters: [] });

    const out = await getPostersForMediaItem(550, 'movie');

    expect(out).toEqual({ images: [], outOfDate: false });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ postersJson: [] }),
      }),
    );
  });

  it('treats syncedAt exactly at TTL boundary as stale (defensive)', async () => {
    // 150 days + 1ms ago: an age that is not below the TTL means re-fetch.
    const syncedAt = new Date(Date.now() - (150 * DAY_MS + 1));
    findUnique.mockResolvedValue({
      postersJson:     [{ filePath: '/cached.jpg', iso639_1: 'en', width: 800, height: 1200, voteAverage: 8.0, voteCount: 999 }],
      postersSyncedAt: syncedAt,
    });
    vi.mocked(fetchMediaImages).mockResolvedValue(TMDB_IMAGES);

    await getPostersForMediaItem(550, 'movie');

    expect(fetchMediaImages).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  { list: 'posters',   load: getPostersForMediaItem,   jsonColumn: 'postersJson',   syncedAtColumn: 'postersSyncedAt' },
  { list: 'backdrops', load: getBackdropsForMediaItem, jsonColumn: 'backdropsJson', syncedAtColumn: 'backdropsSyncedAt' },
])('the $list of a title, past their time limit', ({ list, load, jsonColumn, syncedAtColumn }) => {
  const IMAGE  = { file_path: '/new.jpg', iso_639_1: null };
  const STORED = [{ filePath: '/stored.jpg', iso639_1: null, width: 1, height: 1, voteAverage: 8, voteCount: 9 }];
  const rowWith = (value: unknown, syncedAt: Date | null) =>
    ({ [jsonColumn]: value, [syncedAtColumn]: syncedAt }) as Partial<MediaItem>;
  const tmdbAnswers = (answer: unknown) => vi.mocked(fetchMediaImages).mockResolvedValue(answer as never);

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['null',                                       null],
    ['the images of another title',                { id: 551, [list]: [IMAGE] }],
    ['no id',                                      { [list]: [IMAGE] }],
    ['no list',                                    { id: 550 }],
    ['a list that is not one',                     { id: 550, [list]: {} }],
    ['an image without a file, no other',          { id: 550, [list]: [{ iso_639_1: null }] }],
    ['an image without a file beside a good one',  { id: 550, [list]: [IMAGE, { iso_639_1: null }] }],
  ])('an answer that does not tell: the stored list is returned and nothing is written - %s', async (_what, answer) => {
    findUnique.mockResolvedValue(rowWith(STORED, daysAgo(160)));
    tmdbAnswers(answer);

    expect(await load(550, 'movie')).toEqual({ images: STORED, outOfDate: true });
    expect(update).not.toHaveBeenCalled();
  });

  it('a body that is not JSON: the stored list is returned as well, and nothing is written', async () => {
    findUnique.mockResolvedValue(rowWith(STORED, daysAgo(160)));
    vi.mocked(fetchMediaImages).mockRejectedValue(new SyntaxError('Unexpected token <'));

    expect(await load(550, 'movie')).toEqual({ images: STORED, outOfDate: true });
    expect(update).not.toHaveBeenCalled();
  });

  it('an empty list that was read before counts as stored', async () => {
    findUnique.mockResolvedValue(rowWith([], daysAgo(160)));
    tmdbAnswers({ id: 550 });

    expect(await load(550, 'movie')).toEqual({ images: [], outOfDate: true });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ['a list that was never read', rowWith(null, null)],
    ['no row in the catalogue',    null],
  ])('%s: an answer that does not tell is a failure, not an empty list', async (_what, row) => {
    findUnique.mockResolvedValue(row);
    tmdbAnswers({ id: 550, [list]: [IMAGE, null] });

    await expect(load(550, 'movie')).rejects.toThrow(`TMDb answer cannot be read: ${list} of movie 550`);
    expect(update).not.toHaveBeenCalled();
  });

  it('an empty list is an answer: it takes the place of the stored one, with a new date', async () => {
    findUnique.mockResolvedValue(rowWith(STORED, daysAgo(160)));
    tmdbAnswers({ id: 550, [list]: [] });

    expect(await load(550, 'movie')).toEqual({ images: [], outOfDate: false });
    expect(update.mock.calls[0][0].data).toEqual({ [jsonColumn]: [], [syncedAtColumn]: expect.any(Date) });
  });
});
