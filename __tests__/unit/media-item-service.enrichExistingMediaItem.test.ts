import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mocks must be declared before importing the SUT so vi can hoist them.
vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findUnique: vi.fn(),
      update:     vi.fn(),
    },
  },
}));

vi.mock('@/lib/tmdb', () => ({
  getMovieDetails: vi.fn(),
  getMovieVideos: vi.fn(),
  getTVDetails:   vi.fn(),
  getTVVideos:    vi.fn(),
  pickBestTrailer: vi.fn().mockReturnValue(null),
}));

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

function makeExisting(overrides: Record<string, unknown> = {}) {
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
  (getMovieDetails as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(TMDB_DETAILS);
  (getMovieVideos  as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ results: [] });
});

describe('enrichExistingMediaItem', () => {
  it('Case 1: existing item without revenue → enrichment adds revenue (and other null fields)', async () => {
    (prisma.mediaItem.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(
      makeExisting(),
    );

    const result = await enrichExistingMediaItem(100, 'movie');

    expect(result).toBe('updated');
    expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);

    const updateCall = (prisma.mediaItem.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(updateCall.where).toEqual({
      tmdbId_mediaType: { tmdbId: 100, mediaType: 'movie' },
    });
    expect(updateCall.data.revenue).toBe(BigInt(5_000_000));
    expect(updateCall.data.budget).toBe(BigInt(1_000_000));
    expect(updateCall.data.runtime).toBe('120 min');
    expect(updateCall.data.tmdbRating).toBe(7.5);
    expect(updateCall.data.tmdbVoteCount).toBe(1234);
    expect(updateCall.data.tmdbSyncedAt).toBeInstanceOf(Date);
  });

  it('Case 2: existing item already has every whitelisted field → returns skipped, no DB write', async () => {
    (prisma.mediaItem.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(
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
    (prisma.mediaItem.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(
      makeExisting({ title: 'My Custom Renamed Title' }),
    );

    const result = await enrichExistingMediaItem(100, 'movie');
    expect(result).toBe('updated');

    const updateCall = (prisma.mediaItem.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
    // None of the user-editable / catalog-stable fields should appear in the
    // patch, even though TMDb has fresh values for some of them.
    expect(updateCall.data.title).toBeUndefined();
    expect(updateCall.data.overview).toBeUndefined();
    expect(updateCall.data.director).toBeUndefined();
    expect(updateCall.data.writer).toBeUndefined();
    expect(updateCall.data.actors).toBeUndefined();
    expect(updateCall.data.genre).toBeUndefined();
    expect(updateCall.data.releaseDate).toBeUndefined();
    expect(updateCall.data.posterPath).toBeUndefined();
    expect(updateCall.data.backdropPath).toBeUndefined();
    expect(updateCall.data.originalTitle).toBeUndefined();
    expect(updateCall.data.originalLanguage).toBeUndefined();
    expect(updateCall.data.imdbId).toBeUndefined();
  });

  it('Case 4: missing MediaItem → returns not_found, no TMDb fetch, no DB write', async () => {
    (prisma.mediaItem.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const result = await enrichExistingMediaItem(999, 'movie');

    expect(result).toBe('not_found');
    expect(getMovieDetails).not.toHaveBeenCalled();
    expect(getMovieVideos).not.toHaveBeenCalled();
    expect(prisma.mediaItem.update).not.toHaveBeenCalled();
  });
});
