import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: { mediaItem: { findUnique: vi.fn(), update: vi.fn() } },
}));

// Every case here is a film: only these two TMDb calls can be reached.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  getMovieDetails: vi.fn(),
  getMovieVideos:  vi.fn(),
}));

import type { MediaItem } from '@prisma/client';
import { enrichExistingMediaItem } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import { getMovieDetails, getMovieVideos } from '@/lib/tmdb';

const TMDB_DETAILS = {
  id:           100,
  title:        'TMDb Canonical Title',
  overview:     'TMDb canonical overview',
  revenue:      5_000_000,
  budget:       1_000_000,
  runtime:      120,
  vote_average: 7.5,
  vote_count:   1234,
};

function makeExisting(overrides: Partial<MediaItem> = {}): Partial<MediaItem> {
  // A MediaItem row with all whitelisted fields NULL by default — Case 1's
  // baseline. Trailer is pre-populated so the videos branch stays inert
  // unless a test explicitly opts in.
  return {
    id:               'mi_test',
    tmdbId:           100,
    mediaType:        'movie',
    title:            'Custom Title',
    overview:         'Existing overview',
    director:         'Existing director',
    writer:           'Existing writer',
    actors:           'Existing actors',
    genre:            'Existing genre',
    releaseDate:      '2020-01-01',
    posterPath:       '/existing-poster.jpg',
    backdropPath:     '/existing-backdrop.jpg',
    originalTitle:    'Original',
    originalLanguage: 'en',
    imdbId:           'tt0000001',
    revenue:          null,
    budget:           null,
    runtime:          null,
    tmdbRating:       null,
    tmdbVoteCount:    null,
    trailerKey:       'preexisting-key', // suppress videos fetch
    trailerSite:      'YouTube',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getMovieDetails).mockResolvedValue(TMDB_DETAILS);
  vi.mocked(getMovieVideos).mockResolvedValue({ id: 100, results: [] });
});

describe('enrichExistingMediaItem', () => {
  it('Case 1: existing item without revenue → enrichment adds revenue (and other null fields)', async () => {
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(makeExisting());

    const result = await enrichExistingMediaItem(100, 'movie');

    expect(result).toBe('updated');
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);

    const updateCall = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(updateCall.where).toEqual({
      tmdbId_mediaType: { tmdbId: 100, mediaType: 'movie' },
    });
    expect(updateCall.data.revenue).toBe(BigInt(5_000_000));
    expect(updateCall.data.budget).toBe(BigInt(1_000_000));
    expect(updateCall.data.runtime).toBe('120 min');
    expect(updateCall.data.tmdbRating).toBe(7.5);
    expect(updateCall.data.tmdbVoteCount).toBe(1234);
    // Only the empty fields were filled, so the row does not count as read in full.
    expect(updateCall.data).not.toHaveProperty('tmdbSyncedAt');
  });

  it('a row without a trailer: the trailer is filled, the date of the last full reading stays', async () => {
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(makeExisting({ trailerKey: null, trailerSite: null }));
    vi.mocked(getMovieVideos).mockResolvedValue({ id: 100, results: [{ key: 'found', site: 'YouTube', type: 'Trailer' }] });

    expect(await enrichExistingMediaItem(100, 'movie')).toBe('updated');

    const { data } = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
    expect(data).toMatchObject({ trailerKey: 'found', trailerSite: 'YouTube', trailerType: 'Trailer' });
    expect(data).not.toHaveProperty('tmdbSyncedAt');
  });

  it('details of another title: throws and writes nothing', async () => {
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(makeExisting());
    vi.mocked(getMovieDetails).mockResolvedValue({ ...TMDB_DETAILS, id: 101 });

    await expect(enrichExistingMediaItem(100, 'movie')).rejects.toThrow('TMDb answer for movie 100 is about 101');
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('Case 2: existing item already has every whitelisted field → returns skipped, no DB write', async () => {
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(
      makeExisting({
        revenue:       BigInt(2_000_000),
        budget:        BigInt(500_000),
        runtime:       '90 min',
        tmdbRating:    8.0,
        tmdbVoteCount: 999,
      }),
    );

    const result = await enrichExistingMediaItem(100, 'movie');

    expect(result).toBe('skipped');
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });

  it('Case 3: existing item with custom title → title and other user-visible fields are NOT in the patch', async () => {
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(makeExisting({ title: 'My Custom Renamed Title' }));

    const result = await enrichExistingMediaItem(100, 'movie');
    expect(result).toBe('updated');

    const data = vi.mocked(prisma.mediaItem.update).mock.calls[0][0].data as Record<string, unknown>;
    // None of the user-editable / catalog-stable fields should appear in the
    // patch, even though TMDb has fresh values for some of them.
    for (const field of [
      'title', 'overview', 'director', 'writer', 'actors', 'genre', 'releaseDate',
      'posterPath', 'backdropPath', 'originalTitle', 'originalLanguage', 'imdbId',
    ]) {
      expect(data[field], field).toBeUndefined();
    }
  });

  it('Case 4: missing MediaItem → returns not_found, no TMDb fetch, no DB write', async () => {
    vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(null);

    const result = await enrichExistingMediaItem(999, 'movie');

    expect(result).toBe('not_found');
    expect(getMovieDetails).not.toHaveBeenCalled();
    expect(getMovieVideos).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });
});
