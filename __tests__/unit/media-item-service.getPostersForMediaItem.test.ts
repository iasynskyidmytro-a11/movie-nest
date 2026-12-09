import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findUnique: vi.fn(),
      update:     vi.fn(),
    },
  },
}));

// importOriginal preserves the real `TmdbHttpError` class — the call site's
// `instanceof TmdbHttpError` check needs the same constructor object.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  // Only the symbols media-item-service touches; everything else stays
  // unmocked-but-unused at module load.
  fetchMediaImages: vi.fn(),
  getMovieDetails: vi.fn(),
  getMovieVideos: vi.fn(),
  getTVDetails:   vi.fn(),
  getTVVideos:    vi.fn(),
  pickBestTrailer: vi.fn().mockReturnValue(null),
  buildPosterUrl: vi.fn(),
  searchMovieByTitle: vi.fn(),
  searchTvByTitle: vi.fn(),
}));

import { getPostersForMediaItem } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { fetchMediaImages, TmdbHttpError } from '@/lib/tmdb';

beforeEach(() => {
  vi.clearAllMocks();
});

const RAW_TMDB = {
  posters: [
    { file_path: '/a.jpg', iso_639_1: 'en', width: 800, height: 1200, vote_average: 7.5, vote_count: 100 },
    { file_path: '/b.jpg', iso_639_1: 'fr', width: 800, height: 1200, vote_average: 8.5, vote_count: 50 },
    { file_path: '/c.jpg', iso_639_1: null, width: 800, height: 1200, vote_average: 7.5, vote_count: 200 },
    // Filtered out — missing file_path
    { iso_639_1: 'de', vote_average: 9.0 },
  ],
};

describe('getPostersForMediaItem', () => {
  it('returns cached posters from DB without touching TMDb (cache HIT)', async () => {
    const cached = [
      { filePath: '/cached.jpg', iso639_1: 'en', width: 800, height: 1200, voteAverage: 8.0, voteCount: 999 },
    ];
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     cached,
      postersSyncedAt: new Date(Date.now() - 24 * 60 * 60 * 1000), // relative: an absolute date here crossed the 150-day TTL once
    } as any);

    const out = await getPostersForMediaItem(550, 'movie');

    expect(out).toEqual(cached);
    expect(fetchMediaImages).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('fetches from TMDb and writes back when MediaItem exists with no cached posters (cache MISS)', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     null,
      postersSyncedAt: null,
    } as any);
    vi.mocked(fetchMediaImages).mockResolvedValue(RAW_TMDB);

    const out = await getPostersForMediaItem(550, 'movie');

    expect(fetchMediaImages).toHaveBeenCalledWith(550, 'movie');
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);

    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateArg.where).toEqual({ tmdbId_mediaType: { tmdbId: 550, mediaType: 'movie' } });
    expect(updateArg.data.postersSyncedAt).toBeInstanceOf(Date);
    expect(Array.isArray(updateArg.data.postersJson)).toBe(true);

    // Sort: vote_average DESC, vote_count DESC ties.
    // /b.jpg (8.5) → /c.jpg (7.5, 200 votes) → /a.jpg (7.5, 100 votes).
    // /d.jpg (no file_path) is filtered out.
    expect(out.map((p) => p.filePath)).toEqual(['/b.jpg', '/c.jpg', '/a.jpg']);
    expect(out).toHaveLength(3);
  });

  it('fetches from TMDb but skips DB write when no MediaItem row exists', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(fetchMediaImages).mockResolvedValue(RAW_TMDB);

    const out = await getPostersForMediaItem(99999, 'movie');

    expect(fetchMediaImages).toHaveBeenCalledWith(99999, 'movie');
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    expect(out).toHaveLength(3);
  });

  it('treats syncedAt set + postersJson null as a miss (defensive)', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     null,
      postersSyncedAt: new Date(),
    } as any);
    vi.mocked(fetchMediaImages).mockResolvedValue(RAW_TMDB);

    await getPostersForMediaItem(550, 'movie');

    expect(fetchMediaImages).toHaveBeenCalledTimes(1);
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
  });

  it('returns empty list when TMDb returns empty posters', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     null,
      postersSyncedAt: null,
    } as any);
    vi.mocked(fetchMediaImages).mockResolvedValue({ posters: [] });

    const out = await getPostersForMediaItem(550, 'movie');

    expect(out).toEqual([]);
    expect(prisma.mediaItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ postersJson: [] }),
      }),
    );
  });

  it('handles TV mediaType', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     null,
      postersSyncedAt: null,
    } as any);
    vi.mocked(fetchMediaImages).mockResolvedValue(RAW_TMDB);

    await getPostersForMediaItem(1399, 'tv');

    expect(fetchMediaImages).toHaveBeenCalledWith(1399, 'tv');
    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateArg.where).toEqual({ tmdbId_mediaType: { tmdbId: 1399, mediaType: 'tv' } });
  });

  it('propagates non-404 TMDb errors on cache miss', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(fetchMediaImages).mockRejectedValue(new Error('TMDb request failed: 502'));

    await expect(getPostersForMediaItem(550, 'movie')).rejects.toThrow('502');
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('caches 404 as empty posters on existing MediaItem (orphan rows)', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     null,
      postersSyncedAt: null,
    } as any);
    vi.mocked(fetchMediaImages).mockRejectedValue(
      new TmdbHttpError(404, '/movie/1684003/images'),
    );

    const out = await getPostersForMediaItem(1684003, 'movie');

    expect(out).toEqual([]);
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateArg.data.postersJson).toEqual([]);
    expect(updateArg.data.postersSyncedAt).toBeInstanceOf(Date);
  });

  it('returns [] on 404 with no MediaItem row but does not write', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(fetchMediaImages).mockRejectedValue(
      new TmdbHttpError(404, '/movie/1684003/images'),
    );

    const out = await getPostersForMediaItem(1684003, 'movie');

    expect(out).toEqual([]);
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('after a 404-cached row, subsequent calls hit the DB and skip TMDb entirely', async () => {
    // Simulate the row state AFTER a 404 was cached.
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     [],
      postersSyncedAt: new Date(),
    } as any);

    const out = await getPostersForMediaItem(1684003, 'movie');

    expect(out).toEqual([]);
    expect(fetchMediaImages).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  // ── TTL: TMDb ToU §1.C caps cache at 6 months. Helper expires at 150 days. ──

  it('returns cached posters from DB when synced within 150-day TTL', async () => {
    const cached = [
      { filePath: '/cached.jpg', iso639_1: 'en', width: 800, height: 1200, voteAverage: 8.0, voteCount: 999 },
    ];
    // 100 days ago — comfortably within the 150-day TTL.
    const syncedAt = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     cached,
      postersSyncedAt: syncedAt,
    } as any);

    const out = await getPostersForMediaItem(550, 'movie');

    expect(out).toEqual(cached);
    expect(fetchMediaImages).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('refetches from TMDb and overwrites when cached posters exceed 150-day TTL', async () => {
    const stalePosters = [
      { filePath: '/old.jpg', iso639_1: 'en', width: 800, height: 1200, voteAverage: 7.0, voteCount: 100 },
    ];
    // 160 days ago — past the 150-day TTL, must re-fetch.
    const syncedAt = new Date(Date.now() - 160 * 24 * 60 * 60 * 1000);
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     stalePosters,
      postersSyncedAt: syncedAt,
    } as any);
    vi.mocked(fetchMediaImages).mockResolvedValue(RAW_TMDB);

    const out = await getPostersForMediaItem(550, 'movie');

    expect(fetchMediaImages).toHaveBeenCalledWith(550, 'movie');
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
    // Returns the fresh TMDb data, not the stale cache.
    expect(out.map((p) => p.filePath)).toEqual(['/b.jpg', '/c.jpg', '/a.jpg']);

    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateArg.data.postersSyncedAt).toBeInstanceOf(Date);
    const writtenAt = updateArg.data.postersSyncedAt as Date;
    expect(writtenAt.getTime()).toBeGreaterThan(syncedAt.getTime());
  });

  it('treats syncedAt exactly at TTL boundary as stale (defensive)', async () => {
    const cached = [
      { filePath: '/cached.jpg', iso639_1: 'en', width: 800, height: 1200, voteAverage: 8.0, voteCount: 999 },
    ];
    // Exactly 150 days + 1ms ago — should be stale (age >= TTL means re-fetch).
    const syncedAt = new Date(Date.now() - (150 * 24 * 60 * 60 * 1000 + 1));
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      postersJson:     cached,
      postersSyncedAt: syncedAt,
    } as any);
    vi.mocked(fetchMediaImages).mockResolvedValue(RAW_TMDB);

    await getPostersForMediaItem(550, 'movie');

    expect(fetchMediaImages).toHaveBeenCalledTimes(1);
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
  });
});
