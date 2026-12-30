import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { signedInAs, jsonRequest } from '../helpers/route-call';

// What the routes of one title answer about an adult one, and the top of a year
// that comes straight from TMDb. The rule and the services are real; the database
// and TMDb are not.

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/rate-limit', () => ({ limitRefusal: async () => null }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem:    { findUnique: vi.fn(), findMany: vi.fn(), createManyAndReturn: vi.fn(), update: vi.fn() },
    personCredit: { updateMany: vi.fn() },
    user:         { findUnique: vi.fn() },
    userMedia:    { findMany: vi.fn(), create: vi.fn() },
    topMovieRanking: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  discoverMoviesByYear: vi.fn(),
  fetchMediaImages:     vi.fn(),
  fetchRecommendations: vi.fn(),
  fetchWatchProviders:  vi.fn(),
  getMovieDetails:      vi.fn(),
  getMovieVideos:       vi.fn(),
}));

import { GET as getCard } from '@/app/api/media/[mediaType]/[tmdbId]/route';
import { GET as getBackdrops } from '@/app/api/media/[mediaType]/[tmdbId]/backdrops/route';
import { GET as getPosters } from '@/app/api/media/[mediaType]/[tmdbId]/posters/route';
import { GET as getRecommendations } from '@/app/api/media/[mediaType]/[tmdbId]/recommendations/route';
import { GET as getWatchProviders } from '@/app/api/media/[mediaType]/[tmdbId]/watch-providers/route';
import { POST as addToLibrary } from '@/app/api/movies/route';
import { GET as getTopOfYear } from '@/app/api/movies/top-by-year/route';
import { prisma } from '@/lib/prisma';
import { discoverMoviesByYear, fetchMediaImages, fetchRecommendations, fetchWatchProviders, getMovieDetails, getMovieVideos, TmdbHttpError } from '@/lib/tmdb';

const { mediaItem, personCredit, userMedia } = prisma;
const HIDDEN = { status: 404, body: { error: 'Title is not available' } };
const says = (adult: boolean | undefined) => vi.mocked(getMovieDetails).mockResolvedValue({ id: 550, title: 'A Film', adult });
const stored = (adult: boolean) => vi.mocked(mediaItem.findUnique, { partial: true }).mockResolvedValue({ id: 'm1', tmdbId: 550, mediaType: 'movie', title: 'A Film', adult });

type Route = (request: ReturnType<typeof jsonRequest>, context: { params: Promise<{ mediaType: string; tmdbId: string }> }) => Promise<Response>;
const ask = async (route: Route) => {
  const res = await route(jsonRequest('GET', '/api/media/movie/550'), { params: Promise.resolve({ mediaType: 'movie', tmdbId: '550' }) });
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  vi.clearAllMocks();
  signedInAs('user_test_adult');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
  vi.mocked(mediaItem.findUnique).mockResolvedValue(null);
  vi.mocked(mediaItem.findMany).mockResolvedValue([]);
  vi.mocked(userMedia.findMany).mockResolvedValue([]);
  vi.mocked(getMovieVideos).mockResolvedValue({ id: 550, results: [] });
  vi.mocked(fetchMediaImages).mockResolvedValue({ id: 550, posters: [], backdrops: [] });
  vi.mocked(fetchWatchProviders).mockResolvedValue({ id: 550, results: {} });
  vi.mocked(fetchRecommendations).mockResolvedValue({ results: [] });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.mocked(console.error).mockRestore();
  vi.unstubAllEnvs();
});

describe.each([
  ['posters',         getPosters as Route,         fetchMediaImages],
  ['backdrops',       getBackdrops as Route,       fetchMediaImages],
  ['watch-providers', getWatchProviders as Route,  fetchWatchProviders],
  ['recommendations', getRecommendations as Route, fetchRecommendations],
])('GET /api/media/[mediaType]/[tmdbId]/%s', (_name, route, askTmdb) => {
  it('a stored adult title: 404, and TMDb is not asked for anything', async () => {
    stored(true);

    expect(await ask(route)).toEqual(HIDDEN);
    expect(getMovieDetails).not.toHaveBeenCalled();
    expect(askTmdb).not.toHaveBeenCalled();
  });

  it('a stored ordinary title: the usual answer, without the details', async () => {
    stored(false);

    expect((await ask(route)).status).toBe(200);
    expect(getMovieDetails).not.toHaveBeenCalled();
  });

  it('a title without a row that TMDb marks: 404, and nothing is asked or stored about it', async () => {
    says(true);

    expect(await ask(route)).toEqual(HIDDEN);
    expect(askTmdb).not.toHaveBeenCalled();
    expect(mediaItem.createManyAndReturn).not.toHaveBeenCalled();
  });

  it.each([['ordinary', false], ['not said', undefined]])('a title without a row, %s: the usual answer', async (_what, adult) => {
    says(adult);

    expect((await ask(route)).status).toBe(200);
    expect(askTmdb).toHaveBeenCalledTimes(1);
  });

  it('a title without a row, and TMDb cannot be asked for its details: 502, not the list', async () => {
    vi.mocked(getMovieDetails).mockRejectedValue(new TmdbHttpError(503, '/movie/550'));

    expect((await ask(route)).status).toBe(502);
    expect(askTmdb).not.toHaveBeenCalled();
  });
});

describe('the recommendations of an ordinary title', () => {
  it('hold neither what TMDb marks nor what the catalogue hides', async () => {
    stored(false);
    vi.mocked(fetchRecommendations).mockResolvedValue({
      results: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, media_type: 'movie', title: `Film ${i + 1}`, poster_path: `/${i + 1}.jpg`, adult: i === 4 })),
    });
    vi.mocked(mediaItem.findMany).mockResolvedValue([{ tmdbId: 9 }] as never);

    const { status, body } = await ask(getRecommendations as Route) as { status: number; body: { items: Array<{ tmdbId: number }> } };

    expect(status).toBe(200);
    expect(body.items.map((item) => item.tmdbId)).toEqual([1, 2, 3, 4, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(JSON.stringify(body)).not.toContain('adult');
  });
});

describe('the top of a year that has no snapshot', () => {
  it('leaves out what TMDb marks and what the catalogue hides, before it is cut to 10', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(discoverMoviesByYear).mockResolvedValue({
      results: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, title: `Film ${i + 1}`, release_date: '2001-01-01', adult: i === 1 })),
    });
    vi.mocked(mediaItem.findMany).mockResolvedValue([{ tmdbId: 4, mediaType: 'movie', adult: true }] as never);

    const res = await getTopOfYear(jsonRequest('GET', '/api/movies/top-by-year?year=2001&sort=rating&limit=10'));
    const { items } = await res.json() as { items: Array<{ tmdbId: number }> };

    vi.mocked(console.warn).mockRestore();
    expect(items.map((item) => item.tmdbId)).toEqual([1, 3, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
});

describe('the ways into the catalogue', () => {
  const add = async () => {
    const res = await addToLibrary(jsonRequest('POST', '/api/movies', { id: 'tmdb-movie-550' }));
    return { status: res.status, body: await res.json() };
  };

  it.each([
    ['the card, a stored title',            () => ask(getCard as Route), () => stored(true)],
    ['the card, a title without a row',     () => ask(getCard as Route), () => says(true)],
    ['an add to a library, a stored title', add,                         () => stored(true)],
    ['an add, a title without a row',       add,                         () => says(true)],
  ])('%s: 404, and no row is created', async (_what, call, given) => {
    given();

    expect(await call()).toEqual(HIDDEN);
    expect(mediaItem.createManyAndReturn).not.toHaveBeenCalled();
    expect(userMedia.create).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('a refused title marks the works of the catalogue on it, so that they are hidden at once', async () => {
    says(true);

    await add();

    expect(personCredit.updateMany).toHaveBeenCalledWith({ where: { mediaId: 550, mediaType: 'movie', adult: false }, data: { adult: true } });
  });
});
