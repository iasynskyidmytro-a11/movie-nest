import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// ── Module mocks (hoisted) ────────────────────────────────────────────────────
//
// We mock searchWithFallback at the lib/media-search boundary so this test
// stays focused on the route's request/response handling — query parsing,
// year validation, error mapping. The orchestration logic (DB-first +
// TMDB fallback + dedup) is exercised in __tests__/unit/media-search.test.ts
// against the same module.

vi.mock('@/lib/media-search', () => ({
  searchWithFallback: vi.fn(),
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

import { GET } from '@/app/api/search/route';
import { searchWithFallback } from '@/lib/media-search';
import { getServerSession } from 'next-auth';

const BASE_URL = 'http://localhost:3000';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'user_1' } } as any);
});

function makeRequest(qs: string): Request {
  return new NextRequest(`${BASE_URL}/api/search${qs ? '?' + qs : ''}`);
}

describe('/api/search GET', () => {
  // The route used to rely on the middleware alone. It now checks the
  // session itself, so a request that reaches it without one is refused.
  it('401 without a session, and the search is never run', async () => {
    vi.mocked(getServerSession).mockResolvedValue(null);

    const res = await GET(makeRequest('query=matrix'));

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Not authenticated' });
    expect(searchWithFallback).not.toHaveBeenCalled();
  });

  it('401 when the session carries no user id (revoked or malformed)', async () => {
    vi.mocked(getServerSession).mockResolvedValue({ user: {} } as any);

    const res = await GET(makeRequest('query=matrix'));

    expect(res.status).toBe(401);
    expect(searchWithFallback).not.toHaveBeenCalled();
  });

  it('400 when query param missing', async () => {
    const res = await GET(makeRequest(''));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/required/i);
    expect(searchWithFallback).not.toHaveBeenCalled();
  });

  it('400 when query is whitespace-only', async () => {
    const res = await GET(makeRequest('query=%20%20%20'));
    expect(res.status).toBe(400);
    expect(searchWithFallback).not.toHaveBeenCalled();
  });

  it('forwards query to searchWithFallback and returns its envelope', async () => {
    vi.mocked(searchWithFallback).mockResolvedValue({
      source: 'db',
      results: [
        {
          id: 'tmdb-movie-603',
          tmdbId: 603,
          mediaType: 'movie',
          title: 'The Matrix',
          overview: null,
          releaseDate: '1999-03-30',
          posterPath: '/p.jpg',
          tmdbRating: 8.2,
          actors: '',
          similarity: 0.92,
        },
      ],
    });

    const res = await GET(makeRequest('query=matrix'));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      source: 'db',
      results: [
        expect.objectContaining({ tmdbId: 603, title: 'The Matrix', similarity: 0.92 }),
      ],
    });
    expect(searchWithFallback).toHaveBeenCalledWith({
      query: 'matrix',
      year: null,
    });
  });

  it('parses 4-digit year param and forwards as number', async () => {
    vi.mocked(searchWithFallback).mockResolvedValue({ source: 'tmdb', results: [] });

    await GET(makeRequest('query=matrix&year=1999'));

    expect(searchWithFallback).toHaveBeenCalledWith({
      query: 'matrix',
      year: 1999,
    });
  });

  it('silently drops malformed year (non-4-digit, non-numeric)', async () => {
    vi.mocked(searchWithFallback).mockResolvedValue({ source: 'tmdb', results: [] });

    await GET(makeRequest('query=matrix&year=abc'));
    expect(searchWithFallback).toHaveBeenCalledWith({ query: 'matrix', year: null });

    await GET(makeRequest('query=matrix&year=99'));
    expect(searchWithFallback).toHaveBeenCalledWith({ query: 'matrix', year: null });
  });

  it('trims surrounding whitespace from query before forwarding', async () => {
    vi.mocked(searchWithFallback).mockResolvedValue({ source: 'tmdb', results: [] });

    await GET(makeRequest('query=%20%20matrix%20%20'));

    expect(searchWithFallback).toHaveBeenCalledWith({
      query: 'matrix',
      year: null,
    });
  });

  it('returns mixed source unchanged when both DB and TMDB contributed', async () => {
    vi.mocked(searchWithFallback).mockResolvedValue({
      source: 'mixed',
      results: [
        {
          id: 'tmdb-movie-603', tmdbId: 603, mediaType: 'movie', title: 'A',
          overview: null, releaseDate: null, posterPath: null, tmdbRating: null, actors: '',
        },
        {
          id: 'tmdb-movie-999', tmdbId: 999, mediaType: 'movie', title: 'B',
          overview: null, releaseDate: null, posterPath: null, tmdbRating: null, actors: '',
        },
      ],
    });

    const res = await GET(makeRequest('query=x'));
    const body = await res.json();
    expect(body.source).toBe('mixed');
    expect(body.results).toHaveLength(2);
  });

  it('500 when searchWithFallback throws unexpectedly', async () => {
    vi.mocked(searchWithFallback).mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await GET(makeRequest('query=matrix'));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/Failed to search/i);
  });
});
