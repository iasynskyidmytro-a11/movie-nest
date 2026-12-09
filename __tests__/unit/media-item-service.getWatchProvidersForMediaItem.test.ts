import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findUnique: vi.fn(),
      update:     vi.fn(),
    },
  },
}));

// importOriginal preserves the real `TmdbHttpError` class so call sites can
// `instanceof`-check against the same constructor object.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  fetchWatchProviders: vi.fn(),
  // Symbols media-item-service imports — kept as no-op mocks so the module
  // loads cleanly without pulling real TMDb code.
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

import { getWatchProvidersForMediaItem } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { fetchWatchProviders, TmdbHttpError } from '@/lib/tmdb';

beforeEach(() => {
  vi.clearAllMocks();
});

const RAW_TMDB = {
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

describe('getWatchProvidersForMediaItem', () => {
  it('returns cached payload from DB without touching TMDb (cache HIT)', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     RAW_TMDB,
      watchProvidersSyncedAt: new Date(),
    } as any);

    const out = await getWatchProvidersForMediaItem(550, 'movie');

    expect(out).toEqual(RAW_TMDB);
    expect(fetchWatchProviders).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('fetches from TMDb and writes back when MediaItem exists with no cached providers (cache MISS)', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     null,
      watchProvidersSyncedAt: null,
    } as any);
    vi.mocked(fetchWatchProviders).mockResolvedValue(RAW_TMDB);

    const out = await getWatchProvidersForMediaItem(550, 'movie');

    expect(fetchWatchProviders).toHaveBeenCalledWith(550, 'movie');
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);

    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateArg.where).toEqual({ tmdbId_mediaType: { tmdbId: 550, mediaType: 'movie' } });
    expect(updateArg.data.watchProvidersSyncedAt).toBeInstanceOf(Date);
    expect(updateArg.data.watchProvidersJson).toEqual(RAW_TMDB);

    // Helper returns the FULL multi-region payload — slicing happens in the
    // route, not here. This is what lets one cache row serve every region.
    expect(out).toEqual(RAW_TMDB);
    expect(Object.keys((out.results ?? {}))).toEqual(expect.arrayContaining(['US', 'UA']));
  });

  it('fetches from TMDb but skips DB write when no MediaItem row exists', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(fetchWatchProviders).mockResolvedValue(RAW_TMDB);

    const out = await getWatchProvidersForMediaItem(99999, 'movie');

    expect(fetchWatchProviders).toHaveBeenCalledWith(99999, 'movie');
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    expect(out).toEqual(RAW_TMDB);
  });

  it('treats syncedAt set + watchProvidersJson null as a miss (defensive)', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     null,
      watchProvidersSyncedAt: new Date(),
    } as any);
    vi.mocked(fetchWatchProviders).mockResolvedValue(RAW_TMDB);

    await getWatchProvidersForMediaItem(550, 'movie');

    expect(fetchWatchProviders).toHaveBeenCalledTimes(1);
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
  });

  it('handles TV mediaType', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     null,
      watchProvidersSyncedAt: null,
    } as any);
    vi.mocked(fetchWatchProviders).mockResolvedValue(RAW_TMDB);

    await getWatchProvidersForMediaItem(1399, 'tv');

    expect(fetchWatchProviders).toHaveBeenCalledWith(1399, 'tv');
    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateArg.where).toEqual({ tmdbId_mediaType: { tmdbId: 1399, mediaType: 'tv' } });
  });

  it('propagates non-404 TMDb errors on cache miss', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(fetchWatchProviders).mockRejectedValue(new Error('TMDb request failed: 502'));

    await expect(getWatchProvidersForMediaItem(550, 'movie')).rejects.toThrow('502');
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('caches 404 as empty results on existing MediaItem (orphan rows)', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     null,
      watchProvidersSyncedAt: null,
    } as any);
    vi.mocked(fetchWatchProviders).mockRejectedValue(
      new TmdbHttpError(404, '/movie/1684003/watch/providers'),
    );

    const out = await getWatchProvidersForMediaItem(1684003, 'movie');

    expect(out).toEqual({ results: {} });
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateArg.data.watchProvidersJson).toEqual({ results: {} });
    expect(updateArg.data.watchProvidersSyncedAt).toBeInstanceOf(Date);
  });

  it('returns empty results on 404 with no MediaItem row but does not write', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(fetchWatchProviders).mockRejectedValue(
      new TmdbHttpError(404, '/movie/1684003/watch/providers'),
    );

    const out = await getWatchProvidersForMediaItem(1684003, 'movie');

    expect(out).toEqual({ results: {} });
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('after a 404-cached row, subsequent calls hit the DB and skip TMDb entirely', async () => {
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     { results: {} },
      watchProvidersSyncedAt: new Date(),
    } as any);

    const out = await getWatchProvidersForMediaItem(1684003, 'movie');

    expect(out).toEqual({ results: {} });
    expect(fetchWatchProviders).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  // ── TTL: 7-day cap (well under TMDb ToU §1.C 6-month limit) ──

  it('returns cached payload when synced within 7-day TTL', async () => {
    // 5 days ago — within the 7-day TTL.
    const syncedAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     RAW_TMDB,
      watchProvidersSyncedAt: syncedAt,
    } as any);

    const out = await getWatchProvidersForMediaItem(550, 'movie');

    expect(out).toEqual(RAW_TMDB);
    expect(fetchWatchProviders).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('refetches from TMDb when cached payload exceeds 7-day TTL', async () => {
    const stalePayload = { id: 550, results: { US: { link: 'old', flatrate: [] } } };
    // 8 days ago — past the 7-day TTL.
    const syncedAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
      watchProvidersJson:     stalePayload,
      watchProvidersSyncedAt: syncedAt,
    } as any);
    vi.mocked(fetchWatchProviders).mockResolvedValue(RAW_TMDB);

    const out = await getWatchProvidersForMediaItem(550, 'movie');

    expect(fetchWatchProviders).toHaveBeenCalledWith(550, 'movie');
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
    expect(out).toEqual(RAW_TMDB);

    const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    const writtenAt = updateArg.data.watchProvidersSyncedAt as Date;
    expect(writtenAt.getTime()).toBeGreaterThan(syncedAt.getTime());
  });
});
