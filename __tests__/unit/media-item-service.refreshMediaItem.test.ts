import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: { mediaItem: { findUnique: vi.fn(), update: vi.fn() } },
}));

// Use importOriginal so the real `TmdbHttpError` class survives the mock —
// call sites discriminate via `err instanceof TmdbHttpError` and would
// otherwise crash with "Right-hand side of instanceof is not callable".
// Replaced: the three TMDb calls of a refresh (details, videos, images) and
// the trailer choice.
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  fetchMediaImages: vi.fn(),
  getMovieDetails:  vi.fn(),
  getMovieVideos:   vi.fn(),
  getTVDetails:     vi.fn(),
  getTVVideos:      vi.fn(),
  pickBestTrailer:  vi.fn().mockReturnValue(null),
}));

import type { MediaItem } from '@prisma/client';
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

/** The stored row of the film as `refreshMediaItem` finds it. */
const movieRow = (over: Partial<MediaItem> = {}): Partial<MediaItem> =>
  ({ id: 'cuid-1', tmdbId: 550, mediaType: 'movie', tmdbDeletedAt: null, ...over });

/** What the refresh wrote to the row. */
const writtenData = () => vi.mocked(prisma.mediaItem.update).mock.calls[0][0].data as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  // Unless a test says otherwise: the film's row is there and not marked as
  // deleted, and TMDb answers all three calls.
  vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(movieRow());
  vi.mocked(getMovieDetails).mockResolvedValue(VALID_MOVIE_DETAILS);
  vi.mocked(getMovieVideos).mockResolvedValue(VALID_VIDEOS);
  vi.mocked(fetchMediaImages).mockResolvedValue(VALID_IMAGES);
});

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
      // Row was soft-deleted earlier, TMDb has since restored it.
      vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(movieRow({ tmdbDeletedAt: new Date('2026-05-01') }));

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      // Symmetric undelete in action — null overwrites the previous Date.
      expect(writtenData().tmdbDeletedAt).toBeNull();
    });

    it('uses TV-specific endpoints when mediaType is tv', async () => {
      vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue({
        id: 'cuid-3', tmdbId: 1399, mediaType: 'tv', tmdbDeletedAt: null,
      });
      vi.mocked(getTVDetails).mockResolvedValue(VALID_TV_DETAILS);
      vi.mocked(getTVVideos).mockResolvedValue(VALID_VIDEOS);

      await refreshMediaItem(1399, 'tv');

      expect(getTVDetails).toHaveBeenCalledWith(1399);
      expect(getTVVideos).toHaveBeenCalledWith(1399);
      expect(getMovieDetails).not.toHaveBeenCalled();
    });
  });

  describe('deleted path (TMDb 404)', () => {
    it("returns 'deleted' and sets tmdbDeletedAt when getMovieDetails returns 404", async () => {
      vi.mocked(getMovieDetails).mockRejectedValue(new TmdbHttpError(404, '/movie/550'));

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('deleted');
      expect(prisma.mediaItem.update).toHaveBeenCalledTimes(1);
      // Soft-delete payload — only tmdbDeletedAt is touched, not the
      // catalog fields (no fresh data to write).
      expect(writtenData().tmdbDeletedAt).toBeInstanceOf(Date);
      expect(writtenData()).not.toHaveProperty('overview');
      expect(writtenData()).not.toHaveProperty('postersJson');
    });

    it("does NOT soft-delete when only getMovieVideos 404s — degrades, still 'updated'", async () => {
      // Only `details` drives soft-delete now. videos is non-critical: a 404
      // (or any error) degrades to "keep existing trailer" while the rest
      // still refreshes. A genuinely missing title fails `details` too, which
      // is covered by the getMovieDetails-404 case above.
      vi.mocked(getMovieVideos).mockRejectedValue(new TmdbHttpError(404, '/movie/550/videos'));

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      const data = writtenData();
      // trailer preserved → update must NOT write any trailer* field
      expect('trailerKey' in data).toBe(false);
      expect('trailerSite' in data).toBe(false);
      // still a real refresh — soft-delete cleared, posters written (images ok)
      expect(data.tmdbDeletedAt).toBeNull();
      expect('postersJson' in data).toBe(true);
    });

    it("degrades on a non-JSON /videos body (stale JSONP SyntaxError) — still 'updated', trailer preserved", async () => {
      vi.mocked(getMovieVideos).mockRejectedValue(
        new SyntaxError('Unexpected token \'m\', "movie_vid"... is not valid JSON'),
      );

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      const data = writtenData();
      expect('trailerKey' in data).toBe(false);
      expect(data.tmdbDeletedAt).toBeNull();
    });

    // Images are NON-CRITICAL — only details/videos drive the soft-delete
    // decision. A 404 (or any error) from /images must NOT soft-delete; it
    // degrades to "keep existing posters" while the rest still refreshes.
    // (Behavior changed when images was pulled out of the all-or-nothing
    // Promise.all to survive a CDN serving stale JSONP on /images.)
    it("does NOT soft-delete when only fetchMediaImages 404s — degrades, still 'updated'", async () => {
      vi.mocked(fetchMediaImages).mockRejectedValue(new TmdbHttpError(404, '/movie/550/images'));

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      // posters preserved → the update must NOT touch postersJson/postersSyncedAt
      const data = writtenData();
      expect('postersJson' in data).toBe(false);
      expect('postersSyncedAt' in data).toBe(false);
      // still a real refresh — soft-delete cleared
      expect(data.tmdbDeletedAt).toBeNull();
    });

    it("degrades on a non-JSON /images body (stale JSONP SyntaxError) — still 'updated', posters preserved", async () => {
      // Real observed failure: undici res.json() throws SyntaxError on a
      // JSONP body ("movie_backdrop_image({...})") from a stale CDN/proxy.
      vi.mocked(fetchMediaImages).mockRejectedValue(
        new SyntaxError('Unexpected token \'m\', "movie_back"... is not valid JSON'),
      );

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      const data = writtenData();
      expect('postersJson' in data).toBe(false);
      expect('postersSyncedAt' in data).toBe(false);
      expect(data.tmdbDeletedAt).toBeNull();
    });
  });

  describe('a failure of TMDb that is not a 404', () => {
    // Only a 404 says "this title is gone". Every other answer is a failure
    // of the moment: it is thrown on and the row is not written - above all,
    // not marked as deleted. The error is TMDb's own class with a status, as
    // the client throws it: a plain Error would pass even if the code
    // stopped looking at the status.
    it.each([401, 429, 500, 503])('TMDb answers %i: thrown on, the row is not touched', async (status) => {
      vi.mocked(getMovieDetails).mockRejectedValue(new TmdbHttpError(status, '/movie/550'));

      await expect(refreshMediaItem(550, 'movie')).rejects.toMatchObject({ name: 'TmdbHttpError', status });
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });

    it('throws on network errors without writing to DB', async () => {
      vi.mocked(getMovieDetails).mockRejectedValue(new TypeError('fetch failed'));

      await expect(refreshMediaItem(550, 'movie')).rejects.toThrow('fetch failed');
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });

    it('throws and writes nothing when the answer is not the details of a film', async () => {
      vi.mocked(getMovieDetails, { partial: true }).mockResolvedValue({ id: 550 });

      await expect(refreshMediaItem(550, 'movie')).rejects.toThrow(/neither a film nor a series/);
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });
  });
});
