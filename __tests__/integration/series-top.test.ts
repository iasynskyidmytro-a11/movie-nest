import { describe, it, expect, vi, beforeEach } from 'vitest';
import { signedInAs, notSignedIn } from '../helpers/route-call';

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
// Keep the real `toTopMovieItem` mapper — pure function, no DB. The list
// endpoints under test rely on its exact output shape.
vi.mock('@/lib/ranking-service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/ranking-service')>(),
  getTopMoviesByYear:  vi.fn(),
  getTopMoviesAllTime: vi.fn(),
}));
vi.mock('@/lib/media-item-service', () => ({
  getLibraryStatusByTmdbIds: vi.fn(),
}));

import { GET as getAllTime } from '@/app/api/series/top-all-time/route';
import { GET as getByDecade } from '@/app/api/series/top-by-decade/route';
import {
  getTopMoviesByYear,
  getTopMoviesAllTime,
  type RankingSnapshotEntry,
} from '@/lib/ranking-service';
import { getLibraryStatusByTmdbIds } from '@/lib/media-item-service';

const BASE_ALLTIME = 'http://localhost:3000/api/series/top-all-time';
const BASE_DECADE  = 'http://localhost:3000/api/series/top-by-decade';
const USER_ID = 'user_test_xyz';

// Unless a test says otherwise: signed in, and nothing of the ranking is in
// the user's library - most tests don't need to assert library flags.
beforeEach(() => {
  vi.clearAllMocks();
  signedInAs(USER_ID);
  vi.mocked(getLibraryStatusByTmdbIds).mockResolvedValue(new Map());
});

const req = (url: string) => new Request(url);

function makeEntry(tmdbId: number, rank: number): RankingSnapshotEntry {
  return {
    tmdbId,
    rank,
    mediaItem: {
      tmdbId,
      title:         `Show ${tmdbId}`,
      releaseDate:   '1995-09-22',
      posterPath:    `/p${tmdbId}.jpg`,
      backdropPath:  null,
      tmdbRating:    8.5,
      tmdbVoteCount: 5000,
      overview:      'Overview text',
      budget:        null,
      revenue:       null,
    },
  };
}

describe('the kinds of a top of series', () => {
  it('sort=votes: the most voted, of a decade and of all time', async () => {
    vi.mocked(getTopMoviesByYear).mockResolvedValueOnce([makeEntry(1, 1)]);
    vi.mocked(getTopMoviesAllTime).mockResolvedValueOnce([makeEntry(1, 1)]);

    const ofDecade  = await getByDecade(req(`${BASE_DECADE}?decade=1990&sort=votes&limit=30`));
    const ofAllTime = await getAllTime(req(`${BASE_ALLTIME}?sort=votes`));

    expect(await ofDecade.json()).toMatchObject({ decade: 1990, sort: 'votes', items: [{ tmdbId: 1, voteCount: 5000 }] });
    expect(await ofAllTime.json()).toMatchObject({ sort: 'votes', items: [{ tmdbId: 1 }] });
    expect(getTopMoviesByYear).toHaveBeenCalledWith({ year: 1990, mediaType: 'tv', sort: 'votes', limit: 30 });
    expect(getTopMoviesAllTime).toHaveBeenCalledWith({ mediaType: 'tv', sort: 'votes', limit: 100 });
  });

  it.each(['revenue', 'profit', 'roi', ''])('sort=%s is a 400 that reads nothing', async (sort) => {
    for (const res of [await getByDecade(req(`${BASE_DECADE}?decade=1990&sort=${sort}`)), await getAllTime(req(`${BASE_ALLTIME}?sort=${sort}`))]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Invalid sort - allowed values: rating, votes' });
    }
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
    expect(getTopMoviesAllTime).not.toHaveBeenCalled();
  });
});

describe('GET /api/series/top-all-time', () => {
  it('returns rating-sorted TV with default limit (100), uses mediaType=tv', async () => {
    const entries = Array.from({ length: 3 }, (_, i) => makeEntry(100 + i, i + 1));
    vi.mocked(getTopMoviesAllTime).mockResolvedValueOnce(entries);

    const res = await getAllTime(req(BASE_ALLTIME));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sort).toBe('rating');
    expect(body.items).toHaveLength(3);
    expect(body.items[0]).toMatchObject({
      tmdbId:    100,
      mediaType: 'tv',
      title:     'Show 100',
      year:      '1995',
      ratingRank: 1,
    });

    expect(getTopMoviesAllTime).toHaveBeenCalledWith({
      mediaType: 'tv',
      sort:      'rating',
      limit:     100,
    });

    // Library status is queried for the tv mediaType, not movie.
    expect(getLibraryStatusByTmdbIds).toHaveBeenCalledWith(
      USER_ID,
      [100, 101, 102],
      'tv',
    );
  });

  it('honors limit=10 from query', async () => {
    vi.mocked(getTopMoviesAllTime).mockResolvedValueOnce([]);

    const res = await getAllTime(req(`${BASE_ALLTIME}?limit=10`));

    expect(res.status).toBe(200);
    expect(getTopMoviesAllTime).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 10 }),
    );
  });

  it('honors limit=500 from query', async () => {
    vi.mocked(getTopMoviesAllTime).mockResolvedValueOnce([]);

    const res = await getAllTime(req(`${BASE_ALLTIME}?limit=500`));

    expect(res.status).toBe(200);
    expect(getTopMoviesAllTime).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 500 }),
    );
  });

  it('rejects limit outside allowlist with 400', async () => {
    const res = await getAllTime(req(`${BASE_ALLTIME}?limit=42`));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('limit');
    expect(getTopMoviesAllTime).not.toHaveBeenCalled();
  });

  it('returns empty items array (not error) when no TV in catalog', async () => {
    vi.mocked(getTopMoviesAllTime).mockResolvedValueOnce([]);

    const res = await getAllTime(req(BASE_ALLTIME));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ sort: 'rating', items: [] });
    // Library status not queried when nothing to look up.
    expect(getLibraryStatusByTmdbIds).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests with 401', async () => {
    notSignedIn();

    const res = await getAllTime(req(BASE_ALLTIME));

    expect(res.status).toBe(401);
    expect(getTopMoviesAllTime).not.toHaveBeenCalled();
  });

  it('decorates items with library flags when user owns some', async () => {
    vi.mocked(getTopMoviesAllTime).mockResolvedValueOnce([
      makeEntry(100, 1),
      makeEntry(101, 2),
    ]);
    vi.mocked(getLibraryStatusByTmdbIds).mockResolvedValueOnce(
      new Map([[100, { userMediaId: 'um_1', inWatchList: true, inWishList: false }]]),
    );

    const res = await getAllTime(req(BASE_ALLTIME));
    const body = await res.json();

    expect(body.items[0]).toMatchObject({
      tmdbId:      100,
      inLibrary:   true,
      inWatchList: true,
      inWishList:  false,
      userMediaId: 'um_1',
    });
    expect(body.items[1]).toMatchObject({
      tmdbId:    101,
      inLibrary: false,
    });
  });
});

describe('GET /api/series/top-by-decade', () => {
  it('returns ranking for a supported decade (1990s)', async () => {
    const entries = Array.from({ length: 5 }, (_, i) => makeEntry(200 + i, i + 1));
    vi.mocked(getTopMoviesByYear).mockResolvedValueOnce(entries);

    const res = await getByDecade(req(`${BASE_DECADE}?decade=1990`));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.decade).toBe(1990);
    expect(body.sort).toBe('rating');
    expect(body.items).toHaveLength(5);
    expect(body.items[0].mediaType).toBe('tv');

    expect(getTopMoviesByYear).toHaveBeenCalledWith({
      year:      1990,
      mediaType: 'tv',
      sort:      'rating',
      limit:     10,
    });
  });

  it.each([30, 100])('honors limit=%i', async (limit) => {
    vi.mocked(getTopMoviesByYear).mockResolvedValueOnce([makeEntry(1, 1)]);

    const res = await getByDecade(req(`${BASE_DECADE}?decade=2010&limit=${limit}`));

    expect(res.status).toBe(200);
    expect(getTopMoviesByYear).toHaveBeenCalledWith(
      expect.objectContaining({ limit }),
    );
  });

  it.each([1950, 2030])('rejects unsupported decade (%i) with 400', async (decade) => {
    const res = await getByDecade(req(`${BASE_DECADE}?decade=${decade}`));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('Decade out of range');
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
  });

  it('rejects non-decade year (1995) with 400 — must be a decade start', async () => {
    const res = await getByDecade(req(`${BASE_DECADE}?decade=1995`));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('Decade out of range');
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
  });

  it('rejects malformed decade with 400', async () => {
    const res = await getByDecade(req(`${BASE_DECADE}?decade=abc`));

    expect(res.status).toBe(400);
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
  });

  it('rejects missing decade param with 400', async () => {
    const res = await getByDecade(req(BASE_DECADE));

    expect(res.status).toBe(400);
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
  });

  it('rejects limit outside allowlist with 400', async () => {
    const res = await getByDecade(req(`${BASE_DECADE}?decade=1990&limit=42`));

    expect(res.status).toBe(400);
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
  });

  it('returns 404 when snapshot is missing for the decade (no TMDB fallback)', async () => {
    vi.mocked(getTopMoviesByYear).mockResolvedValueOnce(null);

    // Use a valid decade (1960s = oldest supported) so the test exercises
    // the snapshot-miss branch rather than the param-validation 400 branch.
    const res = await getByDecade(req(`${BASE_DECADE}?decade=1960`));

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toContain('No TV snapshot available');
    expect(body.error).toContain('1960s');
    // Library status not queried when nothing to decorate.
    expect(getLibraryStatusByTmdbIds).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests with 401', async () => {
    notSignedIn();

    const res = await getByDecade(req(`${BASE_DECADE}?decade=1990`));

    expect(res.status).toBe(401);
    expect(getTopMoviesByYear).not.toHaveBeenCalled();
  });

  it('decorates items with library flags using mediaType=tv', async () => {
    vi.mocked(getTopMoviesByYear).mockResolvedValueOnce([
      makeEntry(300, 1),
      makeEntry(301, 2),
    ]);
    vi.mocked(getLibraryStatusByTmdbIds).mockResolvedValueOnce(
      new Map([[301, { userMediaId: 'um_X', inWatchList: false, inWishList: true }]]),
    );

    const res = await getByDecade(req(`${BASE_DECADE}?decade=2000`));
    const body = await res.json();

    expect(getLibraryStatusByTmdbIds).toHaveBeenCalledWith(
      USER_ID,
      [300, 301],
      'tv',
    );
    expect(body.items[1]).toMatchObject({
      tmdbId:      301,
      inLibrary:   true,
      inWishList:  true,
      inWatchList: false,
      userMediaId: 'um_X',
    });
  });
});
