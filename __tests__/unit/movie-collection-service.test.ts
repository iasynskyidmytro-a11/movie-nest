import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MovieCollection } from '@prisma/client';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    movieCollection: { findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    mediaItem:       { findMany: vi.fn() },
  },
}));

vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  getCollection: vi.fn(),
}));

import { getCollectionWithRefresh } from '@/lib/movie-collection-service';
import { prisma } from '@/lib/prisma';
import { getCollection, TmdbHttpError } from '@/lib/tmdb';

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

const FIRST  = { id: 1, title: 'The First',  release_date: '2001-01-01', poster_path: '/1.jpg', vote_average: 8, vote_count: 300 };
const SECOND = { id: 2, title: 'The Second', release_date: '2005-01-01', poster_path: null,     vote_average: 6, vote_count: 100 };
const POSTER = { file_path: '/best.jpg', iso_639_1: 'en', vote_average: 5, vote_count: 10 };
const ANSWER = {
  id: 10, name: 'A Franchise', poster_path: '/default.jpg', backdrop_path: '/wide.jpg',
  parts:  [SECOND, FIRST],
  images: { posters: [POSTER] },
};

/** The stored row of the franchise. */
const stored = (row: Partial<MovieCollection>) => {
  const whole = { id: 10, name: 'A Franchise', tmdbDeletedAt: null, ...row };
  vi.mocked(prisma.movieCollection.findUnique, { partial: true }).mockResolvedValue(whole);
  return whole;
};
/** What was written over the stored row. */
const written = () => vi.mocked(prisma.movieCollection.upsert).mock.calls[0][0].update;
const expectNothingWritten = () => {
  expect(prisma.movieCollection.upsert).not.toHaveBeenCalled();
  expect(prisma.movieCollection.update).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.movieCollection.findUnique).mockResolvedValue(null);
  // No part of the franchise is hidden by its title, unless a test says otherwise.
  vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([]);
  vi.mocked(getCollection).mockResolvedValue(ANSWER);
  vi.mocked(prisma.movieCollection.upsert, { partial: true }).mockResolvedValue({ id: 10 });
  vi.mocked(prisma.movieCollection.update, { partial: true }).mockResolvedValue({ id: 10 });
});

describe('getCollectionWithRefresh, a franchise TMDb no longer has', () => {
  it('is marked as deleted and keeps the date of its last full answer', async () => {
    stored({ syncedAt: daysAgo(31) });
    vi.mocked(getCollection).mockRejectedValue(new TmdbHttpError(404, '/collection/10'));

    expect(await getCollectionWithRefresh(10)).toEqual({ kind: 'not_found', outcome: 'no_row_404' });

    expect(prisma.movieCollection.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { tmdbDeletedAt: expect.any(Date) } });
    expect(prisma.movieCollection.upsert).not.toHaveBeenCalled();
  });

  // Without this an old `syncedAt` would send a request to TMDb on every read.
  it('is not asked for again within 30 days of the 404, however old its last answer is', async () => {
    stored({ syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(29) });

    expect(await getCollectionWithRefresh(10, { allowSoftDeleted: true })).toMatchObject({ kind: 'soft_deleted', outcome: 'cached_soft_deleted' });
    expect(getCollection).not.toHaveBeenCalled();
  });

  it('is asked for again after 30 days, and an answer brings it back', async () => {
    stored({ syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(31) });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'updated' });

    expect(vi.mocked(prisma.movieCollection.upsert).mock.calls[0][0].update).toMatchObject({ syncedAt: expect.any(Date), tmdbDeletedAt: null });
  });
});

describe('getCollectionWithRefresh, an answer that is read in full', () => {
  it('writes the parts by date, the rating by votes, the votes of the released parts and the best poster', async () => {
    stored({ syncedAt: daysAgo(31) });
    // A film without a date, and nobody has voted for it.
    const coming = { id: 3, title: 'The Third', release_date: '', poster_path: null, vote_average: 0, vote_count: 0 };
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, parts: [coming, SECOND, FIRST] });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'updated' });

    expect(written()).toMatchObject({
      posterPath: '/best.jpg', backdropPath: '/wide.jpg', weightedRating: 7.5, totalVoteCount: 400,
      partsJson: [
        { tmdbId: 1, title: 'The First',  releaseDate: '2001-01-01', posterPath: '/1.jpg', voteAverage: 8 },
        { tmdbId: 2, title: 'The Second', releaseDate: '2005-01-01', posterPath: null,     voteAverage: 6 },
        { tmdbId: 3, title: 'The Third',  releaseDate: null,         posterPath: null,     voteAverage: 0 },
      ],
      postersJson: [expect.objectContaining({ filePath: '/best.jpg' })],
      syncedAt: expect.any(Date),
    });
  });

  it('an empty date is an answer: it takes the place of the stored one, and the film counts as not released', async () => {
    stored({ syncedAt: daysAgo(31), partsJson: [{ tmdbId: 1, releaseDate: '2001-01-01' }, { tmdbId: 2, releaseDate: '2005-01-01' }] });
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, parts: [FIRST, { ...SECOND, release_date: '' }] });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'updated' });

    expect(written()).toMatchObject({
      partsJson: [{ tmdbId: 1, releaseDate: '2001-01-01' }, { tmdbId: 2, releaseDate: null }],
      weightedRating: 7.5, totalVoteCount: 300, syncedAt: expect.any(Date),
    });
  });

  it('29 February of a leap year is a date like any other', async () => {
    stored({ syncedAt: daysAgo(31) });
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, parts: [FIRST, { ...SECOND, release_date: '2004-02-29' }] });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'updated' });

    expect(written()).toMatchObject({
      partsJson: [{ tmdbId: 1, releaseDate: '2001-01-01' }, { tmdbId: 2, releaseDate: '2004-02-29' }],
      totalVoteCount: 400, syncedAt: expect.any(Date),
    });
  });

  it("takes the name of a part from `name` too, as TMDb's reference has it", async () => {
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, parts: [{ ...FIRST, title: undefined, name: 'The First' }] });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ outcome: 'created' });

    expect(written().partsJson).toMatchObject([{ tmdbId: 1, title: 'The First' }]);
  });

  it.each([
    ['no parts',                       []],
    ['nothing but parts for adults',   [{ ...FIRST, adult: true }, { ...SECOND, adult: true }]],
  ])('%s and no posters: empty lists are stored, with a new date', async (_what, parts) => {
    stored({ syncedAt: daysAgo(31) });
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, poster_path: null, backdrop_path: null, parts, images: { posters: [] } });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ outcome: 'updated' });

    expect(written()).toMatchObject({
      posterPath: null, backdropPath: null, partsJson: [], weightedRating: null, totalVoteCount: null, postersJson: [], syncedAt: expect.any(Date),
    });
  });
});

describe('getCollectionWithRefresh, a part whose title the catalogue hides', () => {
  it('is left out whatever TMDb says about it, and the rating and the votes come from the rest', async () => {
    stored({ syncedAt: daysAgo(31) });
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, parts: [{ ...FIRST, adult: false }, SECOND] });
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([{ tmdbId: 1 }] as never);

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'updated' });

    expect(vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]?.where).toEqual({
      mediaType: 'movie', tmdbId: { in: expect.arrayContaining([1, 2]) }, OR: [{ adult: true }, { tmdbDeletedAt: { not: null } }],
    });
    expect(written().partsJson).toMatchObject([{ tmdbId: 2 }]);
    expect(written()).toMatchObject({ weightedRating: 6, totalVoteCount: 100 });
  });
});

describe('getCollectionWithRefresh, an answer that cannot be read in full', () => {
  const partsWith = (change: object) => ({ ...ANSWER, parts: [FIRST, { ...SECOND, ...change }] });
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.mocked(console.warn).mockRestore();
  });

  it.each<[string, object]>([
    ['no list of parts',                   { ...ANSWER, parts: undefined }],
    ['parts that are no list',             { ...ANSWER, parts: {} }],
    ['a part that is null',                { ...ANSWER, parts: [FIRST, null] }],
    ['a part without an id',               partsWith({ id: undefined })],
    ['a part with the id 0',               partsWith({ id: 0 })],
    ['a part without a name',              partsWith({ title: undefined })],
    ['a part without a word on its poster', partsWith({ poster_path: undefined })],
    ['a part without a rating',            partsWith({ vote_average: undefined })],
    ['a part without a number of votes',   partsWith({ vote_count: undefined })],
    ['a part with a negative number',      partsWith({ vote_count: -100 })],
    ['a part for adults without an id',    partsWith({ id: undefined, adult: true })],
    ['no images',                          { ...ANSWER, images: undefined }],
    ['no list of posters',                 { ...ANSWER, images: {} }],
    ['a poster without a file',            { ...ANSWER, images: { posters: [POSTER, { iso_639_1: 'en' }] } }],
    ['no word on the main poster',         { ...ANSWER, poster_path: undefined }],
    ['no word on the backdrop',            { ...ANSWER, backdrop_path: undefined }],
  ])('%s: the stored franchise is returned as it is, and nothing is written', async (_what, answer) => {
    const row = stored({ syncedAt: daysAgo(31) });
    vi.mocked(getCollection).mockResolvedValue(answer);

    const result = await getCollectionWithRefresh(10);

    expect(result).toEqual({ kind: 'live', row, outcome: 'kept' });
    expectNothingWritten();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('a franchise that is not stored yet: throws, no row is made', async () => {
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, images: undefined });

    await expect(getCollectionWithRefresh(10)).rejects.toThrow('TMDb answer cannot be read: posters of collection 10');
    expectNothingWritten();
  });

  it('a franchise marked as deleted: throws, the mark stays', async () => {
    stored({ syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(31) });
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, parts: undefined });

    await expect(getCollectionWithRefresh(10)).rejects.toThrow('TMDb answer cannot be read: parts of collection 10');
    expectNothingWritten();
  });
});

describe.each<[string, unknown]>([
  ['is missing',                                    undefined],
  ['is null',                                       null],
  ['is a year alone',                               '2005'],
  ['is not text',                                   20050101],
  ['is all zeros',                                  '0000-00-00'],
  ['has a month that does not exist',               '2005-13-01'],
  ['has a day that does not exist',                 '2005-04-31'],
  ['is 29 February of a year that is no leap year', '2005-02-29'],
])('getCollectionWithRefresh, the date of one part %s', (_what, release_date) => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(getCollection).mockResolvedValue({ ...ANSWER, parts: [FIRST, { ...SECOND, release_date }] } as never);
  });
  afterEach(() => {
    vi.mocked(console.warn).mockRestore();
  });

  it('the stored franchise keeps its parts with their dates, its rating, its votes and the day it was read', async () => {
    const syncedAt = daysAgo(31);
    const kept = {
      syncedAt, weightedRating: 7.2, totalVoteCount: 380,
      partsJson: [
        { tmdbId: 1, title: 'The First',  releaseDate: '2001-01-01', posterPath: '/1.jpg', voteAverage: 7.8 },
        { tmdbId: 2, title: 'The Second', releaseDate: '2005-01-01', posterPath: null,     voteAverage: 5.9 },
      ],
    };
    stored(structuredClone(kept));

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'kept', row: kept });
    expectNothingWritten();
  });

  it('a franchise that is not stored yet: throws, no row is made', async () => {
    await expect(getCollectionWithRefresh(10)).rejects.toThrow('TMDb answer cannot be read: parts of collection 10');
    expectNothingWritten();
  });

  it('a franchise marked as deleted: throws, the mark stays', async () => {
    stored({ syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(31) });

    await expect(getCollectionWithRefresh(10)).rejects.toThrow('TMDb answer cannot be read: parts of collection 10');
    expectNothingWritten();
  });
});

describe.each<[string, unknown, string]>([
  ['another franchise',       { ...ANSWER, id: 11 },                 'TMDb answer for collection 10 is about 11'],
  ['no id',                   { name: 'A Franchise' },               'TMDb answer for collection 10 is about no id'],
  ['an empty name',           { ...ANSWER, name: '' },               'TMDb answer for collection 10 has no name'],
  ['null',                    null,                                  'TMDb answer for collection 10 is about no id'],
  ['a body that is not JSON', new SyntaxError('Unexpected token <'), 'Unexpected token <'],
])('getCollectionWithRefresh, an answer that is not about the franchise: %s', (_what, answer, message) => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    if (answer instanceof Error) vi.mocked(getCollection).mockRejectedValue(answer);
    else vi.mocked(getCollection).mockResolvedValue(answer as never);
  });
  afterEach(() => {
    vi.mocked(console.warn).mockRestore();
  });

  it('the stored franchise is returned as it is, and nothing is written', async () => {
    const row = stored({ syncedAt: daysAgo(31) });

    expect(await getCollectionWithRefresh(10)).toEqual({ kind: 'live', row, outcome: 'kept' });
    expectNothingWritten();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('a franchise that is not stored yet: throws, no row is made', async () => {
    await expect(getCollectionWithRefresh(10)).rejects.toThrow(message);
    expectNothingWritten();
  });

  it('a franchise marked as deleted: throws, the mark stays', async () => {
    stored({ syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(31) });

    await expect(getCollectionWithRefresh(10)).rejects.toThrow(message);
    expectNothingWritten();
  });
});

describe.each([
  ['a refusal of TMDb', new TmdbHttpError(503, '/collection/10')],
  ['a broken network',  new TypeError('fetch failed')],
])('getCollectionWithRefresh, no answer at all: %s', (_what, failure) => {
  beforeEach(() => { vi.mocked(getCollection).mockRejectedValue(failure); });

  it('the stored franchise is returned with its old date, and nothing is written', async () => {
    stored({ syncedAt: daysAgo(31) });

    expect(await getCollectionWithRefresh(10)).toMatchObject({ kind: 'live', outcome: 'kept', row: { id: 10 } });
    expectNothingWritten();
  });

  it.each<[string, Parameters<typeof stored>[0], { forceRefresh?: boolean }]>([
    ['a forced refresh',           { syncedAt: daysAgo(31) },                               { forceRefresh: true }],
    ['a franchise marked deleted', { syncedAt: daysAgo(400), tmdbDeletedAt: daysAgo(31) },  {}],
  ])('%s: throws, and nothing is written', async (_case, row, options) => {
    stored(row);

    await expect(getCollectionWithRefresh(10, options)).rejects.toBe(failure);
    expectNothingWritten();
  });
});
