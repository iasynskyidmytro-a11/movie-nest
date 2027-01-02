import { describe, it, expect, vi, beforeEach } from 'vitest';
import { jsonRequest, signedInAs } from '../helpers/route-call';

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/ranking-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/ranking-service')>(),
  getTopMoviesByYear: vi.fn(),
  getLatestFilledTop: vi.fn(),
}));
vi.mock('@/lib/media-item-service', () => ({ getLibraryStatusByTmdbIds: async () => new Map() }));

import { GET } from '@/app/api/movies/top-by-year/route';
import { getLatestFilledTop, getTopMoviesByYear } from '@/lib/ranking-service';

// Which tops GET /api/movies/top-by-year gives: the years and the lengths.

const ask = async (query: string) => {
  const res = await GET(jsonRequest('GET', `/api/movies/top-by-year?${query}`));
  return { status: res.status, error: (await res.json() as { error?: string }).error };
};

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
    ['year=1994&sort=votes',           'Invalid sort - expected "rating" or "revenue"'],
  ])('%s is a 400 that reads nothing', async (query, error) => {
    expect(await ask(query)).toEqual({ status: 400, error: expect.stringMatching(error) as string });
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
    expect(getLatestFilledTop).not.toHaveBeenCalled();
  });
});
