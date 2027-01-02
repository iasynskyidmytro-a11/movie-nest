import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jsonRequest, signedInAs } from '../helpers/route-call';

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/ranking-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/ranking-service')>(),
  getTopMoviesByYear:  vi.fn(),
  getLatestFilledTop:  vi.fn(),
  getTopMoviesAllTime: vi.fn(),
}));
vi.mock('@/lib/media-item-service', () => ({ getLibraryStatusByTmdbIds: async () => new Map() }));

import { GET as getAllTime } from '@/app/api/movies/top-all-time/route';
import { GET } from '@/app/api/movies/top-by-year/route';
import { getLatestFilledTop, getTopMoviesAllTime, getTopMoviesByYear } from '@/lib/ranking-service';

// Which tops of movies the two routes give: the kinds, the years and the lengths.

const ask = async (query: string) => {
  const res = await GET(jsonRequest('GET', `/api/movies/top-by-year?${query}`));
  return { status: res.status, error: (await res.json() as { error?: string }).error };
};

const film = { tmdbId: 1, rank: 1, mediaItem: {
  tmdbId: 1, title: 'Film', releaseDate: '1994-05-04', posterPath: null, backdropPath: null,
  tmdbRating: 8, tmdbVoteCount: 500, overview: null, budget: BigInt(100), revenue: BigInt(300),
} };

beforeEach(() => {
  vi.clearAllMocks();
  signedInAs('user');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.mocked(getTopMoviesByYear).mockResolvedValue([]);
  vi.mocked(getLatestFilledTop).mockResolvedValue({ year: 2025, entries: [] });
});

describe('GET /api/movies/top-by-year', () => {
  it.each([
    ['year=1950&sort=rating',            { year: 1950, sort: 'rating',  limit: 10 }],
    ['year=1994&sort=rating&limit=30',   { year: 1994, sort: 'rating',  limit: 30 }],
    ['year=1994&sort=rating&limit=100',  { year: 1994, sort: 'rating',  limit: 100 }],
    ['year=1920&sort=revenue&limit=100', { year: 1920, sort: 'revenue', limit: 100 }],
    ['year=1950&sort=votes',             { year: 1950, sort: 'votes',   limit: 10 }],
    ['year=1994&sort=profit&limit=30',   { year: 1994, sort: 'profit',  limit: 30 }],
    ['year=1994&sort=roi&limit=30',      { year: 1994, sort: 'roi',     limit: 30 }],
  ])('%s is answered', async (query, asked) => {
    expect((await ask(query)).status).toBe(200);
    expect(getTopMoviesByYear).toHaveBeenCalledWith({ mediaType: 'movie', ...asked });
    expect(getLatestFilledTop).not.toHaveBeenCalled();
  });

  it('without a year: the latest filled one, named in the answer', async () => {
    const res = await GET(jsonRequest('GET', '/api/movies/top-by-year?sort=rating&limit=30'));

    expect(await res.json()).toEqual({ year: '2025', sort: 'rating', items: [] });
    expect(getLatestFilledTop).toHaveBeenCalledWith({ sort: 'rating', limit: 30 });
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
  });

  it.each([
    ['rating',  { budget: null, revenue: null }],
    ['votes',   { budget: null, revenue: null }],
    ['revenue', { budget: null, revenue: 300 }],
    ['profit',  { budget: 100,  revenue: 300 }],
    ['roi',     { budget: 100,  revenue: 300 }],
  ])('%s: the money that the top goes by, and no other', async (sort, money) => {
    vi.mocked(getTopMoviesByYear).mockResolvedValue([film]);

    const res = await GET(jsonRequest('GET', `/api/movies/top-by-year?year=1994&sort=${sort}`));

    expect(((await res.json()) as { items: unknown[] }).items[0]).toMatchObject({ voteCount: 500, ...money });
  });

  it('a failure to find that year is a 500 with no detail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getLatestFilledTop).mockRejectedValue(new Error('the address of the database'));

    expect(await ask('sort=rating')).toEqual({ status: 500, error: 'Internal error' });
  });

  it.each([
    ['year=1949&sort=rating',          /^Year out of range - expected 1950\.\./],
    ['year=1919&sort=revenue',         /^Year out of range - expected 1920\.\./],
    ['year=9999&sort=rating',          /^Year out of range - expected 1950\.\./],
    ['year=&sort=rating',              'Invalid year - expected 4-digit number'],
    ['year=latest&sort=rating',        'Invalid year - expected 4-digit number'],
    ['year=1994&sort=rating&limit=50', 'Invalid limit - allowed values: 10, 30, 100'],
    ['year=1949&sort=profit',          /^Year out of range - expected 1950\.\./],
    ['year=1994&sort=popularity',      'Invalid sort - allowed values: rating, votes, revenue, profit, roi'],
    ['year=1994',                      /^Invalid sort/],
  ])('%s is a 400 that reads nothing', async (query, error) => {
    expect(await ask(query)).toEqual({ status: 400, error: expect.stringMatching(error) as string });
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
    expect(getLatestFilledTop).not.toHaveBeenCalled();
  });
});

describe('GET /api/movies/top-all-time', () => {
  const askAllTime = (query: string) => getAllTime(jsonRequest('GET', `/api/movies/top-all-time?${query}`));

  it.each([
    ['sort=rating',           { sort: 'rating',  limit: 100 }, { budget: null, revenue: null }],
    ['sort=votes&limit=10',   { sort: 'votes',   limit: 10 },  { budget: null, revenue: null }],
    ['sort=revenue&limit=10', { sort: 'revenue', limit: 10 },  { budget: null, revenue: 300 }],
    ['sort=profit',           { sort: 'profit',  limit: 100 }, { budget: 100,  revenue: 300 }],
    ['sort=roi&limit=100',    { sort: 'roi',     limit: 100 }, { budget: 100,  revenue: 300 }],
  ])('%s is answered, with the money that the top goes by', async (query, asked, money) => {
    vi.mocked(getTopMoviesAllTime).mockResolvedValue([film]);

    const res = await askAllTime(query);

    expect(await res.json()).toMatchObject({ sort: asked.sort, items: [{ tmdbId: 1, voteCount: 500, ...money }] });
    expect(getTopMoviesAllTime).toHaveBeenCalledWith({ mediaType: 'movie', ...asked });
  });

  it.each([
    ['sort=popularity',     'Invalid sort - allowed values: rating, votes, revenue, profit, roi'],
    ['limit=10',            'Invalid sort - allowed values: rating, votes, revenue, profit, roi'],
    ['sort=votes&limit=30', 'Invalid limit - allowed values: 10, 100'],
  ])('%s is a 400 that reads nothing', async (query, error) => {
    const res = await askAllTime(query);

    expect([res.status, await res.json()]).toEqual([400, { error }]);
    expect(getTopMoviesAllTime).not.toHaveBeenCalled();
  });
});
