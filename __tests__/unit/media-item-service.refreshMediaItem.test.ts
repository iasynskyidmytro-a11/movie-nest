import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findUnique: vi.fn(),
      update:     vi.fn(),
    },
  },
}));

// Use importOriginal so the real `TmdbHttpError` class survives the mock —
// call sites discriminate via `err instanceof TmdbHttpError` and would
// otherwise crash with "Right-hand side of instanceof is not callable".
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  // Symbols media-item-service imports — most are mocks; we drive details/
  // videos/images explicitly per test to control success vs 404 vs 5xx.
  fetchMediaImages:   vi.fn(),
  fetchWatchProviders: vi.fn(),
  fetchMovieChanges:  vi.fn(),
  fetchTvChanges:     vi.fn(),
  getMovieDetails:    vi.fn(),
  getMovieVideos:     vi.fn(),
  getTVDetails:       vi.fn(),
  getTVVideos:        vi.fn(),
  pickBestTrailer:    vi.fn().mockReturnValue(null),
  buildPosterUrl:     vi.fn(),
  searchMovieByTitle: vi.fn(),
  searchTvByTitle:    vi.fn(),
}));

import { refreshMediaItem } from '@/lib/media-item-service';
import { prisma } from '@/lib/prisma';
import {
  getMovieDetails,
  getMovieVideos,
  getTVDetails,
  getTVVideos,
  fetchMediaImages,
  TmdbHttpError,
} from '@/lib/tmdb';

beforeEach(() => {
  vi.clearAllMocks();
});

// Minimal "valid TMDb response" shapes — enough to satisfy the field
// extractor without filling every column. The mediaItemFromMovieDetails /
// mediaItemFromTVDetails functions are tolerant of nulls.
const VALID_MOVIE_DETAILS = {
  id: 550,
  title: 'Fight Club',
  release_date: '1999-10-15',
  credits: { cast: [], crew: [] },
  production_companies: [],
  spoken_languages: [],
  genres: [],
  external_ids: {},
};
const VALID_TV_DETAILS = {
  id: 1399,
  name: 'Game of Thrones',
  first_air_date: '2011-04-17',
  aggregate_credits: { cast: [], crew: [] },
  created_by: [],
  production_companies: [],
  spoken_languages: [],
  genres: [],
  external_ids: {},
};
const VALID_VIDEOS = { results: [] };
const VALID_IMAGES = { posters: [] };

describe('refreshMediaItem', () => {
  describe('not_found path', () => {
    it("returns 'not_found' when no MediaItem row exists", async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue(null);

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('not_found');
      expect(getMovieDetails).not.toHaveBeenCalled();
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });
  });

  describe('updated path (success on healthy row)', () => {
    it("returns 'updated' and clears tmdbDeletedAt to null on successful refresh (Amendment 2)", async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id:            'cuid-1',
        tmdbId:        550,
        mediaType:     'movie',
        tmdbDeletedAt: null,   // not previously deleted
      } as any);
      vi.mocked(getMovieDetails).mockResolvedValue(VALID_MOVIE_DETAILS);
      vi.mocked(getMovieVideos).mockResolvedValue(VALID_VIDEOS);
      vi.mocked(fetchMediaImages).mockResolvedValue(VALID_IMAGES);

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
      const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
      expect(updateArg.where).toEqual({ tmdbId_mediaType: { tmdbId: 550, mediaType: 'movie' } });
      // The critical Amendment-2 invariant: tmdbDeletedAt: null is in the
      // payload regardless of prior state.
      expect(updateArg.data.tmdbDeletedAt).toBeNull();
    });

    it("clears tmdbDeletedAt back to null when a previously soft-deleted row is now reachable", async () => {
      // Row was soft-deleted last week, TMDb has since restored it.
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id:            'cuid-2',
        tmdbId:        550,
        mediaType:     'movie',
        tmdbDeletedAt: new Date('2026-05-01'),  // previously deleted
      } as any);
      vi.mocked(getMovieDetails).mockResolvedValue(VALID_MOVIE_DETAILS);
      vi.mocked(getMovieVideos).mockResolvedValue(VALID_VIDEOS);
      vi.mocked(fetchMediaImages).mockResolvedValue(VALID_IMAGES);

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
      // Symmetric undelete in action — null overwrites the previous Date.
      expect(updateArg.data.tmdbDeletedAt).toBeNull();
    });

    it('uses TV-specific endpoints when mediaType is tv', async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-3', tmdbId: 1399, mediaType: 'tv', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getTVDetails).mockResolvedValue(VALID_TV_DETAILS);
      vi.mocked(getTVVideos).mockResolvedValue(VALID_VIDEOS);
      vi.mocked(fetchMediaImages).mockResolvedValue(VALID_IMAGES);

      await refreshMediaItem(1399, 'tv');

      expect(getTVDetails).toHaveBeenCalledWith(1399);
      expect(getTVVideos).toHaveBeenCalledWith(1399);
      expect(getMovieDetails).not.toHaveBeenCalled();
    });
  });

  describe('deleted path (TMDb 404)', () => {
    it("returns 'deleted' and sets tmdbDeletedAt when getMovieDetails returns 404", async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-4', tmdbId: 99999, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockRejectedValue(
        new TmdbHttpError(404, '/movie/99999'),
      );

      const result = await refreshMediaItem(99999, 'movie');

      expect(result).toBe('deleted');
      expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
      const updateArg = vi.mocked(prisma.mediaItem.update).mock.calls[0][0];
      // Soft-delete payload — only tmdbDeletedAt is touched, not the
      // catalog fields (no fresh data to write).
      expect(updateArg.data.tmdbDeletedAt).toBeInstanceOf(Date);
      expect(updateArg.data).not.toHaveProperty('overview');
      expect(updateArg.data).not.toHaveProperty('postersJson');
    });

    it("does NOT soft-delete when only getMovieVideos 404s — degrades, still 'updated'", async () => {
      // Only `details` drives soft-delete now. videos is non-critical: a 404
      // (or any error) degrades to "keep existing trailer" while the rest
      // still refreshes. A genuinely missing title fails `details` too, which
      // is covered by the getMovieDetails-404 case above.
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-5', tmdbId: 99999, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockResolvedValue(VALID_MOVIE_DETAILS);
      vi.mocked(getMovieVideos).mockRejectedValue(
        new TmdbHttpError(404, '/movie/99999'),
      );
      vi.mocked(fetchMediaImages).mockResolvedValue(VALID_IMAGES);

      const result = await refreshMediaItem(99999, 'movie');

      expect(result).toBe('updated');
      const data = vi.mocked(prisma.mediaItem.update).mock.calls[0][0].data as Record<string, unknown>;
      // trailer preserved → update must NOT write any trailer* field
      expect('trailerKey' in data).toBe(false);
      expect('trailerSite' in data).toBe(false);
      // still a real refresh — soft-delete cleared, posters written (images ok)
      expect(data.tmdbDeletedAt).toBeNull();
      expect('postersJson' in data).toBe(true);
    });

    it("degrades on a non-JSON /videos body (stale JSONP SyntaxError) — still 'updated', trailer preserved", async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-5b', tmdbId: 8967, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockResolvedValue(VALID_MOVIE_DETAILS);
      vi.mocked(getMovieVideos).mockRejectedValue(
        new SyntaxError('Unexpected token \'m\', "movie_vid"... is not valid JSON'),
      );
      vi.mocked(fetchMediaImages).mockResolvedValue(VALID_IMAGES);

      const result = await refreshMediaItem(8967, 'movie');

      expect(result).toBe('updated');
      const data = vi.mocked(prisma.mediaItem.update).mock.calls[0][0].data as Record<string, unknown>;
      expect('trailerKey' in data).toBe(false);
      expect(data.tmdbDeletedAt).toBeNull();
    });

    // Images are NON-CRITICAL — only details/videos drive the soft-delete
    // decision. A 404 (or any error) from /images must NOT soft-delete; it
    // degrades to "keep existing posters" while the rest still refreshes.
    // (Behavior changed when images was pulled out of the all-or-nothing
    // Promise.all to survive a CDN serving stale JSONP on /images.)
    it("does NOT soft-delete when only fetchMediaImages 404s — degrades, still 'updated'", async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-6', tmdbId: 99999, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockResolvedValue(VALID_MOVIE_DETAILS);
      vi.mocked(getMovieVideos).mockResolvedValue(VALID_VIDEOS);
      vi.mocked(fetchMediaImages).mockRejectedValue(
        new TmdbHttpError(404, '/movie/99999'),
      );

      const result = await refreshMediaItem(99999, 'movie');

      expect(result).toBe('updated');
      // posters preserved → the update must NOT touch postersJson/postersSyncedAt
      const data = vi.mocked(prisma.mediaItem.update).mock.calls[0][0].data as Record<string, unknown>;
      expect('postersJson' in data).toBe(false);
      expect('postersSyncedAt' in data).toBe(false);
      // still a real refresh — soft-delete cleared
      expect(data.tmdbDeletedAt).toBeNull();
    });

    it("degrades on a non-JSON /images body (stale JSONP SyntaxError) — still 'updated', posters preserved", async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-6b', tmdbId: 8967, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockResolvedValue(VALID_MOVIE_DETAILS);
      vi.mocked(getMovieVideos).mockResolvedValue(VALID_VIDEOS);
      // Real observed failure: undici res.json() throws SyntaxError on a
      // JSONP body ("movie_backdrop_image({...})") from a stale CDN/proxy.
      vi.mocked(fetchMediaImages).mockRejectedValue(
        new SyntaxError('Unexpected token \'m\', "movie_back"... is not valid JSON'),
      );

      const result = await refreshMediaItem(8967, 'movie');

      expect(result).toBe('updated');
      const data = vi.mocked(prisma.mediaItem.update).mock.calls[0][0].data as Record<string, unknown>;
      expect('postersJson' in data).toBe(false);
      expect('postersSyncedAt' in data).toBe(false);
      expect(data.tmdbDeletedAt).toBeNull();
    });
  });

  describe('error propagation (non-404)', () => {
    it('throws on 5xx errors without writing to DB', async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-7', tmdbId: 550, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockRejectedValue(
        new Error('TMDb request failed: 502'),
      );

      await expect(refreshMediaItem(550, 'movie')).rejects.toThrow('502');
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });

    it('throws on network errors without writing to DB', async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-8', tmdbId: 550, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockRejectedValue(
        new TypeError('fetch failed'),
      );

      await expect(refreshMediaItem(550, 'movie')).rejects.toThrow('fetch failed');
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });

    it('throws on 401 without setting tmdbDeletedAt (auth error is not deletion)', async () => {
      vi.mocked(prisma.mediaItem.findUnique).mockResolvedValue({
        id: 'cuid-9', tmdbId: 550, mediaType: 'movie', tmdbDeletedAt: null,
      } as any);
      vi.mocked(getMovieDetails).mockRejectedValue(
        new Error('TMDb request failed: 401'),
      );

      await expect(refreshMediaItem(550, 'movie')).rejects.toThrow('401');
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });
  });
});
