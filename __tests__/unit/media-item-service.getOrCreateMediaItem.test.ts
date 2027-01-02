import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MediaItem } from '@prisma/client';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem:    { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), createManyAndReturn: vi.fn() },
    person:       { upsert: vi.fn() },
    personCredit: { upsert: vi.fn(), updateMany: vi.fn() },
  },
}));

vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  getMovieDetails: vi.fn(),
  getMovieVideos:  vi.fn(),
}));

vi.mock('@/lib/movie-collection-service', () => ({ getCollectionWithRefresh: vi.fn() }));

import { AdultTitleError } from '@/lib/adult-content';
import { getOrCreateMediaItem } from '@/lib/media-item-service';
import { getCollectionWithRefresh } from '@/lib/movie-collection-service';
import { prisma } from '@/lib/prisma';
import { getMovieDetails, getMovieVideos } from '@/lib/tmdb';

const DETAILS = {
  id: 550,
  adult: false,
  title: 'Fight Club',
  poster_path: '/poster.jpg',
  backdrop_path: null,
  vote_average: 0,
  vote_count: 0,
  budget: 0,
  revenue: 0,
  belongs_to_collection: { id: 10, name: 'A Franchise' },
  credits: { cast: [{ id: 1, name: 'Lee Lead', credit_id: 'c1', character: 'Frank' }], crew: [] },
};
// Only what the function reads of a row, hence the cast.
const ROW = { id: 'cuid-1', tmdbId: 550, mediaType: 'movie', title: 'Fight Club' } as MediaItem;

const { mediaItem, person, personCredit } = prisma;
/** What was given to the insert. */
const inserted = () => (vi.mocked(mediaItem.createManyAndReturn).mock.calls[0][0]!.data as Array<Record<string, unknown>>)[0];

beforeEach(() => {
  vi.clearAllMocks();
  // Unless a test says otherwise: the catalogue does not have the film, TMDb
  // answers both calls, and the insert writes the row.
  vi.mocked(mediaItem.findUnique).mockResolvedValue(null);
  vi.mocked(mediaItem.createManyAndReturn).mockResolvedValue([ROW]);
  vi.mocked(getMovieDetails).mockResolvedValue(DETAILS);
  vi.mocked(getMovieVideos).mockResolvedValue({ id: 550, results: [{ key: 'k', site: 'YouTube', type: 'Trailer' }] });
  vi.mocked(getCollectionWithRefresh).mockResolvedValue({ kind: 'not_found', outcome: 'no_row_404' });
  vi.mocked(person.upsert, { partial: true }).mockResolvedValue({ id: 'person-1' });
});

// That PostgreSQL lets one of several inserts through and refuses none is shown
// in `__tests__/postgres/library-postgres.test.ts`.
describe('getOrCreateMediaItem, a title the catalogue does not have', () => {
  it('writes the row and brings in its franchise and people', async () => {
    expect(await getOrCreateMediaItem(550, 'movie')).toBe(ROW);

    expect(inserted()).toMatchObject({
      tmdbId: 550, mediaType: 'movie', trailerKey: 'k', tmdbSyncedAt: expect.any(Date),
      posterPath: '/poster.jpg', backdropPath: null, tmdbRating: 0, tmdbVoteCount: 0,
    });
    expect(getCollectionWithRefresh).toHaveBeenCalledWith(10);
    expect(person.upsert).toHaveBeenCalledTimes(1);
  });

  it('another request wrote the row first: its row is returned, and its work is not done twice', async () => {
    vi.mocked(mediaItem.createManyAndReturn).mockResolvedValue([]);
    vi.mocked(mediaItem.findUniqueOrThrow).mockResolvedValue(ROW);

    expect(await getOrCreateMediaItem(550, 'movie')).toBe(ROW);

    expect(mediaItem.findUniqueOrThrow).toHaveBeenCalledWith({ where: { tmdbId_mediaType: { tmdbId: 550, mediaType: 'movie' } } });
    expect(getCollectionWithRefresh).not.toHaveBeenCalled();
    expect(person.upsert).not.toHaveBeenCalled();
  });

  it('TMDb confirms that there is no trailer: the row is read in full and has its date', async () => {
    vi.mocked(getMovieVideos).mockResolvedValue({ id: 550, results: [] });

    await getOrCreateMediaItem(550, 'movie');

    expect(inserted()).not.toHaveProperty('trailerKey');
    expect(inserted().tmdbSyncedAt).toBeInstanceOf(Date);
  });

  it('the answer about the videos does not tell: the title is written without a trailer and without a date', async () => {
    vi.mocked(getMovieVideos).mockResolvedValue({ id: 551, results: [{ key: 'k', site: 'YouTube', type: 'Trailer' }] });

    expect(await getOrCreateMediaItem(550, 'movie')).toBe(ROW);

    expect(inserted()).not.toHaveProperty('trailerKey');
    expect(inserted().tmdbSyncedAt).toBeNull();
  });

  it('the details do not tell the poster and the votes: the title is written without them and without a date', async () => {
    vi.mocked(getMovieDetails).mockResolvedValue({ ...DETAILS, poster_path: undefined, vote_count: -1 });

    expect(await getOrCreateMediaItem(550, 'movie')).toBe(ROW);

    expect(inserted()).toMatchObject({ title: 'Fight Club', backdropPath: null });
    for (const field of ['posterPath', 'tmdbRating', 'tmdbVoteCount', 'tmdbSyncedAt']) expect(inserted(), field).not.toHaveProperty(field);
  });

  it('the details do not tell whether the title is adult: it is stored as not adult, without a date, and the log says so', async () => {
    vi.mocked(getMovieDetails).mockResolvedValue({ ...DETAILS, adult: undefined });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(await getOrCreateMediaItem(550, 'movie')).toBe(ROW);

    const warned = warnSpy.mock.calls.map(String);
    warnSpy.mockRestore();
    for (const field of ['adult', 'tmdbSyncedAt']) expect(inserted(), field).not.toHaveProperty(field);
    expect(warned).toEqual([expect.stringContaining('movie/550')]);
  });

  it.each([
    ['another film',  { ...DETAILS, id: 551 },   'TMDb answer for movie 550 is about 551'],
    ['another film, an adult one', { ...DETAILS, id: 551, adult: true }, 'TMDb answer for movie 550 is about 551'],
    ['no title',      { ...DETAILS, title: '' }, 'TMDb answer for movie 550 has no name'],
  ])('the details are of %s: throws and writes nothing', async (_what, details, message) => {
    vi.mocked(getMovieDetails).mockResolvedValue(details);

    await expect(getOrCreateMediaItem(550, 'movie')).rejects.toThrow(message);
    expect(mediaItem.createManyAndReturn).not.toHaveBeenCalled();
    expect(personCredit.updateMany).not.toHaveBeenCalled();
  });
});

describe('getOrCreateMediaItem, an adult title', () => {
  const nothingCreated = () => {
    expect(mediaItem.createManyAndReturn).not.toHaveBeenCalled();
    expect(person.upsert).not.toHaveBeenCalled();
    expect(personCredit.upsert).not.toHaveBeenCalled();
    expect(getCollectionWithRefresh).not.toHaveBeenCalled();
  };

  it('TMDb marks it: refused, no row, people or franchise is created, and the works stored on it are marked', async () => {
    vi.mocked(getMovieDetails).mockResolvedValue({ ...DETAILS, adult: true });

    await expect(getOrCreateMediaItem(550, 'movie')).rejects.toBeInstanceOf(AdultTitleError);

    nothingCreated();
    expect(personCredit.updateMany).toHaveBeenCalledWith({ where: { mediaId: 550, mediaType: 'movie', adult: false }, data: { adult: true } });
  });

  it('the works on it cannot be marked: refused all the same, and the failure is logged', async () => {
    vi.mocked(getMovieDetails).mockResolvedValue({ ...DETAILS, adult: true });
    vi.mocked(personCredit.updateMany).mockRejectedValueOnce(new Error('no database'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(getOrCreateMediaItem(550, 'movie')).rejects.toBeInstanceOf(AdultTitleError);

    const logged = errSpy.mock.calls.length;
    errSpy.mockRestore();
    expect(logged).toBe(1);
    nothingCreated();
  });

  it('the catalogue hides it already: the same refusal, without asking TMDb', async () => {
    vi.mocked(mediaItem.findUnique).mockResolvedValue({ ...ROW, adult: true });

    await expect(getOrCreateMediaItem(550, 'movie')).rejects.toBeInstanceOf(AdultTitleError);

    expect(getMovieDetails).not.toHaveBeenCalled();
    nothingCreated();
  });

  it('another request wrote the row first, and it is hidden: refused', async () => {
    vi.mocked(mediaItem.createManyAndReturn).mockResolvedValue([]);
    vi.mocked(mediaItem.findUniqueOrThrow).mockResolvedValue({ ...ROW, adult: true });

    await expect(getOrCreateMediaItem(550, 'movie')).rejects.toBeInstanceOf(AdultTitleError);
  });
});
