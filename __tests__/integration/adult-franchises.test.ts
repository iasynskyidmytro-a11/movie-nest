import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { signedInAs, jsonRequest } from '../helpers/route-call';

// The three routes of one franchise when titles of its parts are hidden, by the
// mark `adult` or because TMDb no longer has them. The service and the rule are
// real; the database is not. TMDb is asked only in the last group: elsewhere the
// franchise is fresh.

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/rate-limit', () => ({ limitRefusal: async () => null }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    movieCollection:     { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), upsert: vi.fn() },
    mediaItem:           { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    userMedia:           { findMany: vi.fn(async () => []) },
    userMovieCollection: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  },
}));
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  fetchMediaImages: vi.fn(),
  getCollection:    vi.fn(),
  getMovieDetails:  vi.fn(),
  getMovieVideos:   vi.fn(),
}));

import type { MediaItem, MovieCollection } from '@prisma/client';
import type { CollectionJson } from '@/types/movie';
import type { TmdbCollection } from '@/types/tmdb';
import { GET as getFranchise } from '@/app/api/collections/[id]/route';
import { GET as getPosters } from '@/app/api/collections/[id]/posters/route';
import { PATCH as choosePoster } from '@/app/api/collections/[id]/poster-override/route';
import { prisma } from '@/lib/prisma';
import { attachFranchiseReleasedCounts } from '@/lib/format-user-media';
import { refreshMediaItem } from '@/lib/media-item-service';
import { fetchMediaImages, getCollection, getMovieDetails, getMovieVideos, TmdbHttpError } from '@/lib/tmdb';

const { mediaItem, movieCollection, userMovieCollection } = prisma;
const params = { params: Promise.resolve({ id: '10' }) };
const NEXT_YEAR = `${new Date().getFullYear() + 1}-06-01`;
const part = (tmdbId: number, releaseDate: string) => ({ tmdbId, title: `Part ${tmdbId}`, releaseDate, posterPath: null, voteAverage: 7 });

/** The rows of the catalogue that the parts have; a part without one is visible. */
function titles(...rows: Array<Partial<MediaItem> & { tmdbId: number }>) {
  const all = rows.map((row) => ({ id: `m${row.tmdbId}`, mediaType: 'movie', adult: false, tmdbDeletedAt: null, ...row }));
  vi.mocked(mediaItem.findMany).mockImplementation((async ({ where }: { where: { OR?: unknown } }) =>
    where.OR ? all.filter((row) => row.adult || row.tmdbDeletedAt) : all) as never);
}

const read   = () => getFranchise(jsonRequest('GET', '/api/collections/10'), params);
const list   = () => getPosters(jsonRequest('GET', '/api/collections/10/posters'), params);
const choose = (posterPath: string | null) => choosePoster(jsonRequest('PATCH', '/api/collections/10/poster-override', { posterPath }), params);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
  signedInAs('user_test_franchise');
  vi.mocked(movieCollection.findUnique, { partial: true }).mockResolvedValue({
    id: 10, name: 'A Franchise', posterPath: '/shared.jpg', syncedAt: new Date(), tmdbDeletedAt: null, hiddenReason: null,
    partsJson: [part(1, '2001-01-01'), part(2, '2005-01-01'), part(3, NEXT_YEAR)],
    postersJson: [{ filePath: '/shared.jpg' }],
  });
  vi.mocked(userMovieCollection.findUnique, { partial: true }).mockResolvedValue({ posterPathOverride: '/chosen.jpg' });
});

afterEach(() => vi.unstubAllEnvs());

describe('a franchise without a visible part', () => {
  beforeEach(() => titles({ tmdbId: 1, adult: true }, { tmdbId: 2, tmdbDeletedAt: new Date() }, { tmdbId: 3, adult: true }));

  it('all three routes answer 404', async () => {
    for (const ask of [read, list, () => choose('/new.jpg'), () => choose(null)]) expect((await ask()).status).toBe(404);
  });

  it('the poster a person chose is neither replaced nor reset', async () => {
    await choose('/new.jpg');
    await choose(null);

    expect(userMovieCollection.upsert).not.toHaveBeenCalled();
    expect(userMovieCollection.deleteMany).not.toHaveBeenCalled();
  });
});

describe('a franchise with one visible part', () => {
  it.each([
    ['a released one',            [{ tmdbId: 2, adult: true }, { tmdbId: 3, tmdbDeletedAt: new Date() }], [1], []],
    ['one that is not out yet',   [{ tmdbId: 1, tmdbDeletedAt: new Date() }, { tmdbId: 2, adult: true }], [], [3]],
  ])('%s: the usual answer, with that part alone', async (_what, rows, released, upcoming) => {
    titles(...rows);

    const res = await read();

    expect(res.status).toBe(200);
    const body = await res.json() as { posterPath: string; parts: Array<{ tmdbId: number }>; upcomingParts: Array<{ tmdbId: number }> };
    expect(body.posterPath).toBe('/chosen.jpg');
    expect(body.parts.map((p) => p.tmdbId)).toEqual(released);
    expect(body.upcomingParts.map((p) => p.tmdbId)).toEqual(upcoming);
    expect((await list()).status).toBe(200);
    expect((await choose('/new.jpg')).status).toBe(200);
    expect(userMovieCollection.upsert).toHaveBeenCalledTimes(1);
  });

  it('a mark that was taken back opens the franchise and the part again', async () => {
    titles({ tmdbId: 1, adult: true }, { tmdbId: 2, adult: true }, { tmdbId: 3, adult: true });
    expect((await read()).status).toBe(404);

    titles({ tmdbId: 1 }, { tmdbId: 2, adult: true }, { tmdbId: 3, adult: true });
    const res = await read();

    expect(res.status).toBe(200);
    expect((await res.json()).parts).toMatchObject([{ tmdbId: 1 }]);
  });
});

// The heading of a title in Nest and Wishlist names the franchise from two released parts on.
describe('the number of released parts on Nest and Wishlist', () => {
  it.each([
    ['no part is hidden',             [],                                       2],
    ['an adult part is not counted',  [{ tmdbId: 1, adult: true }],             1],
    ['a deleted part neither',        [{ tmdbId: 2, tmdbDeletedAt: new Date() }], 1],
  ])('%s', async (_what, rows, count) => {
    const row = { id: 10, partsJson: [part(1, '2001-01-01'), part(2, '2005-01-01'), part(3, NEXT_YEAR)] };
    vi.mocked(movieCollection.findMany).mockResolvedValue([row] as never);
    titles(...rows);

    const items = await attachFranchiseReleasedCounts([{ collectionJson: { id: 10, name: 'A Franchise' } as CollectionJson }]);

    expect(items[0].collectionJson.releasedPartsCount).toBe(count);
  });
});

// Hiding a title takes it out of the stored parts, so only TMDb's answer brings
// it back there.
describe('a title that may be shown again, and its franchise cannot be read from TMDb at that moment', () => {
  const FULL: TmdbCollection = {
    id: 10, name: 'A Franchise', poster_path: '/shared.jpg', backdrop_path: null, images: { posters: [] },
    parts: [{ id: 1, title: 'Part 1', release_date: '2001-01-01', poster_path: null, vote_average: 7, vote_count: 100 }],
  };
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const down = () => vi.mocked(getCollection).mockRejectedValueOnce(new TmdbHttpError(503, '/collection/10'));

  it.each<[string, Partial<MediaItem>, Partial<MovieCollection>, () => unknown]>([
    ['the mark is taken back, TMDb fails',              { adult: true },               { syncedAt: daysAgo(1) },                              down],
    ['the mark is taken back, the answer is no answer', { adult: true },               { syncedAt: daysAgo(1) },                              () => vi.mocked(getCollection).mockResolvedValueOnce({ id: 10 })],
    ['TMDb has the title again, and fails',             { tmdbDeletedAt: daysAgo(1) }, { syncedAt: daysAgo(1) },                              down],
    ['the franchise was gone from TMDb as well',        { tmdbDeletedAt: daysAgo(1) }, { syncedAt: daysAgo(40), tmdbDeletedAt: daysAgo(1) }, down],
  ])('%s: the next opening asks again and shows it, the one after that does not ask', async (_what, hidden, dates, failure) => {
    let title = { id: 'm1', tmdbId: 1, mediaType: 'movie', adult: false, tmdbDeletedAt: null, collectionJson: { id: 10, name: 'A Franchise' }, ...hidden } as Partial<MediaItem>;
    let franchise = { id: 10, name: 'A Franchise', posterPath: '/shared.jpg', hiddenReason: null, tmdbDeletedAt: null, partsJson: [], postersJson: [], ...dates } as Partial<MovieCollection>;
    vi.mocked(mediaItem.findUnique).mockImplementation((async () => title) as never);
    vi.mocked(mediaItem.update).mockImplementation((async ({ data }: { data: Partial<MediaItem> }) => (title = { ...title, ...data })) as never);
    vi.mocked(mediaItem.findMany).mockImplementation((async ({ where }: { where: { OR?: unknown } }) =>
      (where.OR && !title.adult && !title.tmdbDeletedAt ? [] : [title])) as never);
    vi.mocked(movieCollection.findUnique).mockImplementation((async () => franchise) as never);
    vi.mocked(movieCollection.upsert).mockImplementation((async ({ update }: { update: Partial<MovieCollection> }) => (franchise = { ...franchise, ...update })) as never);
    vi.mocked(movieCollection.updateMany).mockImplementation((async ({ where, data }: { where: { syncedAt?: { gt: Date }; tmdbDeletedAt?: { gt: Date } | null }; data: Partial<MovieCollection> }) => {
      const newer = (date: Date | null | undefined, than: { gt: Date }) => date != null && date > than.gt;
      const hit = (where.tmdbDeletedAt === null ? franchise.tmdbDeletedAt === null : !where.tmdbDeletedAt || newer(franchise.tmdbDeletedAt, where.tmdbDeletedAt))
        && (!where.syncedAt || newer(franchise.syncedAt, where.syncedAt));
      if (hit) franchise = { ...franchise, ...data };
      return { count: hit ? 1 : 0 };
    }) as never);
    vi.mocked(getMovieDetails).mockResolvedValue({ id: 1, title: 'Part 1', adult: false, belongs_to_collection: { id: 10, name: 'A Franchise' } });
    vi.mocked(getMovieVideos).mockResolvedValue({ id: 1, results: [] });
    vi.mocked(fetchMediaImages).mockResolvedValue({ id: 1, posters: [] });
    vi.mocked(getCollection).mockResolvedValue(FULL);
    failure();
    for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);

    expect(await refreshMediaItem(1, 'movie')).toBe('updated');
    expect(franchise.partsJson).toEqual([]);

    const res = await read();
    expect(res.status).toBe(200);
    expect((await res.json()).parts).toMatchObject([{ tmdbId: 1 }]);
    expect((await read()).status).toBe(200);
    expect(getCollection).toHaveBeenCalledTimes(2);

    for (const level of ['warn', 'error'] as const) vi.mocked(console[level]).mockRestore();
  });
});
