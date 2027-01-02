import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: { mediaItem: { findUnique: vi.fn(), update: vi.fn() } },
}));

// Use importOriginal so the real `TmdbHttpError` class survives the mock —
// call sites discriminate via `err instanceof TmdbHttpError` and would
// otherwise crash with "Right-hand side of instanceof is not callable".
// Replaced: the three TMDb calls of a refresh (details, videos, images).
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  fetchMediaImages: vi.fn(),
  getMovieDetails:  vi.fn(),
  getMovieVideos:   vi.fn(),
  getTVDetails:     vi.fn(),
  getTVVideos:      vi.fn(),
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
  TmdbTimeoutError,
} from '@/lib/tmdb';

// Minimal "valid TMDb response" shapes — enough to satisfy the field
// extractor without filling every column. The mediaItemFromMovieDetails /
// mediaItemFromTVDetails functions are tolerant of nulls.
const VALID_MOVIE_DETAILS = {
  id: 550,
  adult: false,
  title: 'Fight Club',
  release_date: '1999-10-15',
  budget: 63_000_000,
  revenue: 100_853_753,
  poster_path: '/poster.jpg',
  backdrop_path: '/backdrop.jpg',
  vote_average: 8.4,
  vote_count: 30_000,
  credits: { cast: [], crew: [] },
  production_companies: [],
  spoken_languages: [],
  genres: [],
  external_ids: {},
};
const VALID_TV_DETAILS = {
  id: 1399,
  adult: false,
  name: 'Game of Thrones',
  first_air_date: '2011-04-17',
  poster_path: '/poster.jpg',
  backdrop_path: '/backdrop.jpg',
  vote_average: 8.4,
  vote_count: 25_000,
  aggregate_credits: { cast: [], crew: [] },
  created_by: [],
  production_companies: [],
  spoken_languages: [],
  genres: [],
  external_ids: {},
};
const VALID_VIDEOS = { id: 550, results: [] };
const TRAILER_FIELDS = ['trailerSite', 'trailerKey', 'trailerType', 'trailerName', 'trailerOfficial', 'trailerPublishedAt'];
const VALID_IMAGES = { id: 550, posters: [{ file_path: '/new.jpg', iso_639_1: 'en' }] };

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
      // `tmdbDeletedAt: null` is in the payload regardless of prior state.
      expect(updateArg.data.tmdbDeletedAt).toBeNull();
    });

    it("clears tmdbDeletedAt back to null when a previously soft-deleted row is now reachable", async () => {
      vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue(movieRow({ tmdbDeletedAt: new Date('2026-05-01') }));

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      expect(writtenData().tmdbDeletedAt).toBeNull();
    });

    it('uses TV-specific endpoints when mediaType is tv', async () => {
      vi.mocked(prisma.mediaItem.findUnique, { partial: true }).mockResolvedValue({
        id: 'cuid-3', tmdbId: 1399, mediaType: 'tv', tmdbDeletedAt: null,
      });
      vi.mocked(getTVDetails).mockResolvedValue(VALID_TV_DETAILS);
      vi.mocked(getTVVideos).mockResolvedValue({ id: 1399, results: [] });
      vi.mocked(fetchMediaImages).mockResolvedValue({ ...VALID_IMAGES, id: 1399 });

      await refreshMediaItem(1399, 'tv');

      expect(getTVDetails).toHaveBeenCalledWith(1399);
      expect(getTVVideos).toHaveBeenCalledWith(1399);
      expect(getMovieDetails).not.toHaveBeenCalled();
      expect(writtenData()).toMatchObject({
        posterPath: '/poster.jpg', backdropPath: '/backdrop.jpg', tmdbRating: 8.4, tmdbVoteCount: 25_000,
        postersJson: [expect.objectContaining({ filePath: '/new.jpg' })], tmdbSyncedAt: expect.any(Date),
      });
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
      // Only `details` drives soft-delete. videos is non-critical: a 404 (or any
      // error) degrades to "keep existing trailer" while the rest still
      // refreshes. A genuinely missing title fails `details` too, which is
      // covered by the getMovieDetails-404 case above.
      vi.mocked(getMovieVideos).mockRejectedValue(new TmdbHttpError(404, '/movie/550/videos'));

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      const data = writtenData();
      // trailer preserved → update must NOT write any trailer* field
      expect('trailerKey' in data).toBe(false);
      expect('trailerSite' in data).toBe(false);
      // ...and the row was not read in full, so its date stays as well
      expect('tmdbSyncedAt' in data).toBe(false);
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
      expect('tmdbSyncedAt' in data).toBe(false);
      expect(data.tmdbDeletedAt).toBeNull();
    });

    // Images are NON-CRITICAL - only `details` drives the soft-delete decision.
    // A 404 (or any error) from /images must NOT soft-delete; it degrades to
    // "keep existing posters" while the rest still refreshes.
    it("does NOT soft-delete when only fetchMediaImages 404s — degrades, still 'updated'", async () => {
      vi.mocked(fetchMediaImages).mockRejectedValue(new TmdbHttpError(404, '/movie/550/images'));

      const result = await refreshMediaItem(550, 'movie');

      expect(result).toBe('updated');
      // posters preserved → the update must NOT touch postersJson/postersSyncedAt
      const data = writtenData();
      expect('postersJson' in data).toBe(false);
      expect('postersSyncedAt' in data).toBe(false);
      // the posters have a date of their own: the title's moves
      expect(data.tmdbSyncedAt).toBeInstanceOf(Date);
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

  describe('the trailer', () => {
    it('is replaced by the best of the listed videos, and the date moves', async () => {
      vi.mocked(getMovieVideos).mockResolvedValue({ id: 550, results: [
        { key: 'a-clip',  site: 'YouTube', type: 'Clip' },
        { key: 'the-one', site: 'YouTube', type: 'Trailer', name: 'Official Trailer', official: true, published_at: '1999-09-01' },
      ] });

      await refreshMediaItem(550, 'movie');

      expect(writtenData()).toMatchObject({
        trailerSite: 'YouTube', trailerKey: 'the-one', trailerType: 'Trailer', trailerName: 'Official Trailer', trailerOfficial: true, trailerPublishedAt: '1999-09-01',
        tmdbSyncedAt: expect.any(Date),
      });
    });

    // The whole block goes: a key without its site, or the other way round, would be half a trailer.
    it.each([
      ['an empty list',                      []],
      ['a list in which no video is usable', [{ key: '', site: 'YouTube', type: 'Trailer' }, { key: 'k', site: '', type: 'Clip' }]],
    ])('is removed when TMDb confirms that there is none: %s', async (_what, results) => {
      vi.mocked(getMovieVideos).mockResolvedValue({ id: 550, results });

      expect(await refreshMediaItem(550, 'movie')).toBe('updated');

      const data = writtenData();
      for (const field of TRAILER_FIELDS) expect(data[field], field).toBeNull();
      expect(data.tmdbSyncedAt).toBeInstanceOf(Date);
    });

    const USABLE = { key: 'k', site: 'YouTube', type: 'Trailer' };
    it.each([
      ['the videos of another title',             { id: 551, results: [USABLE] }],
      ['an empty list of another title',          { id: 551, results: [] }],
      ['no id',                                   { results: [] }],
      ['no list',                                 { id: 550 }],
      ['a list that is not one',                  { id: 550, results: {} }],
      ['an entry without a key, nothing usable',  { id: 550, results: [{ site: 'YouTube', type: 'Trailer' }] }],
      ['an entry that is null, nothing usable',   { id: 550, results: [null] }],
      ['a usable entry before a malformed one',   { id: 550, results: [USABLE, { site: 'YouTube', type: 'Trailer' }] }],
      ['a usable entry after one that is null',   { id: 550, results: [null, USABLE] }],
      ['null',                                    null],
    ])('stays, with the date of the last full reading, when the answer does not tell: %s', async (_what, answer) => {
      vi.mocked(getMovieVideos).mockResolvedValue(answer as never);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const result = await refreshMediaItem(550, 'movie');

      const warned = warnSpy.mock.calls.length;
      warnSpy.mockRestore();
      expect(result).toBe('updated');
      const data = writtenData();
      for (const field of [...TRAILER_FIELDS, 'tmdbSyncedAt']) expect(data, field).not.toHaveProperty(field);
      // The rest of the refresh goes through.
      expect(data).toMatchObject({ releaseDate: '1999-10-15', postersSyncedAt: expect.any(Date) });
      expect(warned).toBe(1);
    });
  });

  describe('the list of posters', () => {
    const POSTER = { file_path: '/new.jpg', iso_639_1: 'en' };

    it('an empty list is an answer: it is stored, with a new date', async () => {
      vi.mocked(fetchMediaImages).mockResolvedValue({ id: 550, posters: [] });

      await refreshMediaItem(550, 'movie');

      expect(writtenData()).toMatchObject({ postersJson: [], postersSyncedAt: expect.any(Date) });
    });

    it.each([
      ['the images of another title',            { id: 551, posters: [POSTER] }],
      ['no list',                                { id: 550 }],
      ['a list that is not one',                 { id: 550, posters: {} }],
      ['an image without a file, no other',      { id: 550, posters: [{ iso_639_1: 'en' }] }],
      ['an image without a file after a good one', { id: 550, posters: [POSTER, { iso_639_1: 'en' }] }],
      ['null before a good one',                 { id: 550, posters: [null, POSTER] }],
      ['null',                                   null],
    ])('stays with its date when the answer does not tell, and the rest is refreshed: %s', async (_what, answer) => {
      vi.mocked(fetchMediaImages).mockResolvedValue(answer as never);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const result = await refreshMediaItem(550, 'movie');

      const warned = warnSpy.mock.calls.length;
      warnSpy.mockRestore();
      expect(result).toBe('updated');
      const data = writtenData();
      for (const field of ['postersJson', 'postersSyncedAt']) expect(data, field).not.toHaveProperty(field);
      // The posters have a date of their own, so the title's moves.
      expect(data).toMatchObject({ posterPath: '/poster.jpg', tmdbSyncedAt: expect.any(Date) });
      expect(warned).toBe(1);
    });
  });

  describe('the poster, the backdrop, the votes and the money in the details', () => {
    const COLUMNS = {
      posterPath: '/poster.jpg', backdropPath: '/backdrop.jpg', tmdbRating: 8.4, tmdbVoteCount: 30_000,
      budget: BigInt(63_000_000), revenue: BigInt(100_853_753),
    };
    const VOTES: Array<keyof typeof COLUMNS> = ['tmdbRating', 'tmdbVoteCount'];

    it('no image, no vote and no money are answers: they are stored, and the date moves', async () => {
      vi.mocked(getMovieDetails).mockResolvedValue({ ...VALID_MOVIE_DETAILS, poster_path: null, backdrop_path: null, vote_average: 0, vote_count: 0, budget: 0, revenue: 0 });

      await refreshMediaItem(550, 'movie');

      expect(writtenData()).toMatchObject({ posterPath: null, backdropPath: null, tmdbRating: 0, tmdbVoteCount: 0, budget: null, revenue: null, tmdbSyncedAt: expect.any(Date) });
    });

    it.each<[string, object, Array<keyof typeof COLUMNS>]>([
      ['no poster',                { poster_path: undefined },   ['posterPath']],
      ['a poster that is no path', { poster_path: 7 },           ['posterPath']],
      ['an empty path',            { poster_path: '' },          ['posterPath']],
      ['no backdrop',              { backdrop_path: undefined }, ['backdropPath']],
      ['no rating',                { vote_average: undefined },  VOTES],
      ['a rating of null',         { vote_average: null },       VOTES],
      ['a rating that is text',    { vote_average: '8.4' },      VOTES],
      ['a rating above 10',        { vote_average: 84 },         VOTES],
      ['a rating below 0',         { vote_average: -1 },         VOTES],
      ['a rating that is NaN',     { vote_average: NaN },        VOTES],
      ['no number of votes',       { vote_count: undefined },    VOTES],
      ['a negative number',        { vote_count: -1 },           VOTES],
      ['a part of a vote',         { vote_count: 10.5 },         VOTES],
      ['an endless number',        { vote_count: Infinity },     VOTES],
      ['no budget',                { budget: undefined },        ['budget']],
      ['no revenue',               { revenue: undefined },       ['revenue']],
    ])('what the answer does not tell stays, with the date of the last full reading: %s', async (_what, change, kept) => {
      vi.mocked(getMovieDetails).mockResolvedValue({ ...VALID_MOVIE_DETAILS, ...change });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const result = await refreshMediaItem(550, 'movie');

      const warned = warnSpy.mock.calls.length;
      warnSpy.mockRestore();
      expect(result).toBe('updated');
      const data = writtenData();
      for (const field of [...kept, 'tmdbSyncedAt']) expect(data, field).not.toHaveProperty(field);
      const told = Object.fromEntries(Object.entries(COLUMNS).filter(([column]) => !kept.includes(column as keyof typeof COLUMNS)));
      expect(data).toMatchObject({ ...told, releaseDate: '1999-10-15', postersSyncedAt: expect.any(Date) });
      expect(warned).toBe(1);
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

    it.each([
      ['a network error',            new TypeError('fetch failed')],
      ['no answer from TMDb in time', new TmdbTimeoutError(15_000, '/movie/550')],
    ])('%s: thrown on without writing to DB', async (_what, failure) => {
      vi.mocked(getMovieDetails).mockRejectedValue(failure);

      await expect(refreshMediaItem(550, 'movie')).rejects.toBe(failure);
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });

    it.each([
      ['is not the details of a film', { id: 550 },                             /neither a film nor a series/],
      ['is about another film',        { ...VALID_MOVIE_DETAILS, id: 551 },     /is about 551/],
      ['has an empty title',           { ...VALID_MOVIE_DETAILS, title: '' },   /has no name/],
    ])('throws and writes nothing when the answer %s', async (_what, answer, message) => {
      vi.mocked(getMovieDetails, { partial: true }).mockResolvedValue(answer);

      await expect(refreshMediaItem(550, 'movie')).rejects.toThrow(message);
      expect(prisma.mediaItem.update).not.toHaveBeenCalled();
    });
  });
});
