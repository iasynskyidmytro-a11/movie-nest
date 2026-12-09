import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/tmdb', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tmdb')>('@/lib/tmdb');
  return {
    ...actual,
    fetchTrendingWeek: vi.fn(),
  };
});

import { GET } from '@/app/api/trending/route';
import { __resetTrendingCacheForTests } from '@/lib/trending-cache';
import { getServerSession } from 'next-auth';
import { fetchTrendingWeek } from '@/lib/tmdb';

const USER_ID = 'user_test_trending';

beforeEach(() => {
  vi.clearAllMocks();
  __resetTrendingCacheForTests();
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: USER_ID } } as any);
  vi.useRealTimers();
});

function tmdbPayload() {
  return {
    results: [
      {
        id: 603,
        media_type: 'movie',
        title: 'The Matrix',
        overview: 'A hacker learns the truth.',
        release_date: '1999-03-30',
        poster_path: '/matrix.jpg',
        vote_average: 8.2,
        vote_count: 25000,
      },
      {
        id: 1399,
        media_type: 'tv',
        name: 'Game of Thrones',
        overview: 'Seven kingdoms.',
        first_air_date: '2011-04-17',
        poster_path: '/got.jpg',
        vote_average: 8.4,
        vote_count: 22000,
      },
      // Person results must be filtered out
      { id: 500, media_type: 'person', name: 'Tom Cruise' },
      // Items missing id must be filtered out
      { media_type: 'movie', title: 'Untitled' },
    ],
  };
}

describe('/api/trending GET', () => {
  it('401 when no session', async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce(null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect(fetchTrendingWeek).not.toHaveBeenCalled();
  });

  it('returns transformed items on first call (cache miss)', async () => {
    vi.mocked(fetchTrendingWeek).mockResolvedValueOnce(tmdbPayload());

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(fetchTrendingWeek).toHaveBeenCalledTimes(1);
    expect(typeof body.fetchedAt).toBe('number');
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({
      tmdbId: 603,
      mediaType: 'movie',
      title: 'The Matrix',
      type: 'movie',
      year: '1999',
      tmdbRating: 8.2,
    });
    expect(body.items[1]).toMatchObject({
      tmdbId: 1399,
      mediaType: 'tv',
      title: 'Game of Thrones',
      type: 'series',
      year: '2011',
    });
  });

  it('serves cached items on subsequent calls within TTL', async () => {
    vi.mocked(fetchTrendingWeek).mockResolvedValueOnce(tmdbPayload());

    const res1 = await GET();
    const body1 = await res1.json();

    const res2 = await GET();
    const body2 = await res2.json();

    expect(fetchTrendingWeek).toHaveBeenCalledTimes(1);
    expect(body2.items).toEqual(body1.items);
  });

  it('updates fetchedAt on every response (cache hit included) so client cooldown is per-user', async () => {
    vi.mocked(fetchTrendingWeek).mockResolvedValueOnce(tmdbPayload());

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-10T09:00:00Z'));
    const res1 = await GET();
    const body1 = await res1.json();

    vi.setSystemTime(new Date('2026-05-10T11:30:00Z'));
    const res2 = await GET();
    const body2 = await res2.json();

    expect(body2.fetchedAt).toBeGreaterThan(body1.fetchedAt);
    expect(body2.items).toEqual(body1.items);
    expect(fetchTrendingWeek).toHaveBeenCalledTimes(1);
  });

  it('refetches from TMDB after TTL expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-10T09:00:00Z'));
    vi.mocked(fetchTrendingWeek).mockResolvedValueOnce(tmdbPayload());

    await GET();

    // Advance clock past 6h TTL
    vi.setSystemTime(new Date('2026-05-10T15:30:00Z'));

    const second = { results: [{ id: 999, media_type: 'movie', title: 'New', vote_average: 5 }] };
    vi.mocked(fetchTrendingWeek).mockResolvedValueOnce(second);

    const res = await GET();
    const body = await res.json();

    expect(fetchTrendingWeek).toHaveBeenCalledTimes(2);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].tmdbId).toBe(999);
  });

  it('dedupes concurrent cache misses into one TMDB call', async () => {
    let resolveTmdb: (v: any) => void = () => {};
    vi.mocked(fetchTrendingWeek).mockImplementationOnce(
      () => new Promise((resolve) => { resolveTmdb = resolve; }),
    );

    const p1 = GET();
    const p2 = GET();
    const p3 = GET();

    // Let each GET handler advance past its awaits (session check + into
    // getCachedTrending) so all three observe the same inflight promise.
    await new Promise((r) => setImmediate(r));

    // All three inflight; only one TMDB call should have been issued
    expect(fetchTrendingWeek).toHaveBeenCalledTimes(1);

    resolveTmdb(tmdbPayload());

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    const [b1, b2, b3] = await Promise.all([r1.json(), r2.json(), r3.json()]);

    expect(b1.items).toEqual(b2.items);
    expect(b2.items).toEqual(b3.items);
    expect(fetchTrendingWeek).toHaveBeenCalledTimes(1);
  });

  it('returns 502 on TMDB failure and clears inflight so next call retries', async () => {
    vi.mocked(fetchTrendingWeek)
      .mockRejectedValueOnce(new Error('TMDb request failed: 500'))
      .mockResolvedValueOnce(tmdbPayload());

    const res1 = await GET();
    expect(res1.status).toBe(502);

    const res2 = await GET();
    expect(res2.status).toBe(200);

    expect(fetchTrendingWeek).toHaveBeenCalledTimes(2);
  });
});
