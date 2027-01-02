import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { discoverTitles, discoverTVByDecade } from '@/lib/tmdb';

// We intercept the global fetch to inspect the URL discoverTVByDecade builds.
// `tmdbFetch` is private inside lib/tmdb.ts, so the only safe way to assert
// query-param shape is through the network-call boundary.

const MOCK_RESPONSE = { results: [], page: 1, total_pages: 1, total_results: 0 };

let fetchSpy: MockInstance<typeof fetch>;

beforeEach(() => {
  process.env.TMDB_API_TOKEN = 'test-token';
  fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({
    ok:   true,
    json: async () => MOCK_RESPONSE,
  } as unknown as Response);
});

afterEach(() => {
  fetchSpy.mockRestore();
  delete process.env.TMDB_API_TOKEN;
});

function lastCallUrl(): URL {
  const args = fetchSpy.mock.calls.at(-1);
  expect(args).toBeDefined();
  return new URL(args![0] as string);
}

describe('discoverTVByDecade', () => {
  it('hits TMDB /discover/tv', async () => {
    await discoverTVByDecade({ decade: 1980, voteCountGte: 200 });
    const url = lastCallUrl();
    expect(url.host).toBe('api.themoviedb.org');
    expect(url.pathname).toBe('/3/discover/tv');
  });

  it('builds inclusive date range for the decade', async () => {
    await discoverTVByDecade({ decade: 1980, voteCountGte: 200 });
    const params = lastCallUrl().searchParams;
    expect(params.get('first_air_date.gte')).toBe('1980-01-01');
    expect(params.get('first_air_date.lte')).toBe('1989-12-31');
  });

  it('sorts by rating descending', async () => {
    await discoverTVByDecade({ decade: 2010, voteCountGte: 200 });
    expect(lastCallUrl().searchParams.get('sort_by')).toBe('vote_average.desc');
  });

  it('asks for the vote floor it is given', async () => {
    await discoverTVByDecade({ decade: 1990, voteCountGte: 500 });
    expect(lastCallUrl().searchParams.get('vote_count.gte')).toBe('500');
  });

  it('defaults to page 1 and accepts higher page numbers', async () => {
    await discoverTVByDecade({ decade: 2000, voteCountGte: 200 });
    expect(lastCallUrl().searchParams.get('page')).toBe('1');

    await discoverTVByDecade({ decade: 2000, voteCountGte: 200, page: 5 });
    expect(lastCallUrl().searchParams.get('page')).toBe('5');
  });

  it('clamps invalid page to 1', async () => {
    await discoverTVByDecade({ decade: 2000, voteCountGte: 200, page: 0 });
    expect(lastCallUrl().searchParams.get('page')).toBe('1');

    await discoverTVByDecade({ decade: 2000, voteCountGte: 200, page: -3 });
    expect(lastCallUrl().searchParams.get('page')).toBe('1');
  });

  it('forwards the bearer token in Authorization header', async () => {
    await discoverTVByDecade({ decade: 2000, voteCountGte: 200 });
    const init = fetchSpy.mock.calls.at(-1)![1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token');
  });
});

describe('discoverTitles', () => {
  it.each([
    ['movie', 'votes',   null, { sort_by: 'vote_count.desc' }],
    ['movie', 'revenue', 1994, { sort_by: 'revenue.desc',    primary_release_year: '1994' }],
    ['tv',    'votes',   1990, { sort_by: 'vote_count.desc', 'first_air_date.gte': '1990-01-01', 'first_air_date.lte': '1999-12-31' }],
  ] as const)('%s by %s, %s: the order and the period', async (mediaType, by, year, params) => {
    await discoverTitles({ mediaType, by, year, voteCountGte: 100, page: 3 });
    const { pathname, searchParams } = lastCallUrl();
    expect(pathname).toBe(`/3/discover/${mediaType}`);
    expect(Object.fromEntries(searchParams)).toEqual({
      ...params, 'vote_count.gte': '100', include_adult: 'false', language: 'en-US', page: '3',
    });
  });
});
