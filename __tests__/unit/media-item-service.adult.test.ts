import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { MediaItem } from '@prisma/client';

// What a mark `adult` in an answer of TMDb changes about a title that is stored:
// the row, its franchise and its people. A title that is not stored yet:
// `media-item-service.getOrCreateMediaItem.test.ts`.

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem:    { findUnique: vi.fn(), update: vi.fn() },
    person:       { upsert: vi.fn() },
    personCredit: { upsert: vi.fn() },
  },
}));
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  fetchMediaImages: vi.fn(),
  getMovieDetails:  vi.fn(),
  getMovieVideos:   vi.fn(),
  getTVDetails:     vi.fn(),
}));
vi.mock('@/lib/movie-collection-service', () => ({ expireCollection: vi.fn(), getCollectionWithRefresh: vi.fn() }));

import { enrichExistingMediaItem, isTitleHidden, refreshMediaItem, syncPeopleCreditsForMediaItem } from '@/lib/media-item-service';
import { expireCollection, getCollectionWithRefresh } from '@/lib/movie-collection-service';
import { prisma } from '@/lib/prisma';
import { fetchMediaImages, getMovieDetails, getMovieVideos, getTVDetails, TmdbHttpError } from '@/lib/tmdb';

const { mediaItem, person, personCredit } = prisma;
const FRANCHISE = { id: 10, name: 'A Franchise' };
const DETAILS = {
  id: 550, title: 'Fight Club', poster_path: null, backdrop_path: null, vote_average: 8, vote_count: 100,
  belongs_to_collection: FRANCHISE,
  credits: {
    cast: [{ id: 1, name: 'Flagged Actor', credit_id: 'c1', adult: true }, { id: 2, name: 'Actor', credit_id: 'c2', adult: false }, { id: 3, name: 'Unknown', credit_id: 'c3' }],
    crew: [],
  },
};

/** The stored row. Every field the enrichment fills is there, so the mark alone can change it. */
const stored = (over: Partial<MediaItem> = {}) => {
  const row = {
    id: 'cuid-1', tmdbId: 550, mediaType: 'movie', adult: false, tmdbDeletedAt: null, collectionJson: FRANCHISE,
    revenue: 1n, budget: 1n, runtime: '90 min', tmdbRating: 8, tmdbVoteCount: 100, trailerKey: 'k', ...over,
  } as Partial<MediaItem>;
  vi.mocked(mediaItem.findUnique, { partial: true }).mockResolvedValue(row);
  return row as MediaItem;
};
const says = (adult: boolean | undefined) => vi.mocked(getMovieDetails).mockResolvedValue({ ...DETAILS, adult });
const written = () => vi.mocked(mediaItem.update).mock.calls[0][0].data;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getMovieVideos).mockResolvedValue({ id: 550, results: [] });
  vi.mocked(fetchMediaImages).mockResolvedValue({ id: 550, posters: [] });
  vi.mocked(getCollectionWithRefresh).mockResolvedValue({ kind: 'not_found', outcome: 'no_row_404' });
  vi.mocked(person.upsert, { partial: true }).mockResolvedValue({ id: 'person-1' });
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.mocked(console.warn).mockRestore();
  vi.mocked(console.error).mockRestore();
});

describe.each([
  ['refreshMediaItem', refreshMediaItem],
  ['enrichExistingMediaItem', enrichExistingMediaItem],
])('%s, the mark of a stored title', (_name, run) => {
  it.each([
    ['is set when TMDb sets it, and the log names the title',  false, true,  1],
    ['is taken back when TMDb takes it back',                  true,  false, 0],
  ])('%s; the franchise is asked anew, after the title was written', async (_what, before, after, lines) => {
    stored({ adult: before });
    says(after);

    expect(await run(550, 'movie')).toBe('updated');

    expect(written()).toMatchObject({ adult: after });
    expect(getCollectionWithRefresh).toHaveBeenCalledExactlyOnceWith(10, { forceRefresh: true });
    expect(vi.mocked(mediaItem.update).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(getCollectionWithRefresh).mock.invocationCallOrder[0]);
    // Only a part that is back can be missing in the stored list: `adult-franchises.test.ts`.
    expect(expireCollection).toHaveBeenCalledTimes(after ? 0 : 1);
    const hidden = vi.mocked(console.warn).mock.calls.map(String).filter((line) => line.includes('marks movie/550 as adult'));
    expect(hidden).toHaveLength(lines);
  });

  it.each([
    ['the same mark',  true,  true],
    ['no mark',        true,  undefined],
    ['the same "no"',  false, false],
    ['no mark either', false, undefined],
  ])('TMDb says %s: what is stored holds, and the franchise is not asked', async (_what, before, after) => {
    stored({ adult: before });
    says(after);

    await run(550, 'movie');

    for (const [{ data }] of vi.mocked(mediaItem.update).mock.calls) expect((data.adult ?? before)).toBe(before);
    expect(getCollectionWithRefresh).not.toHaveBeenCalled();
  });

  it('the franchise cannot be asked: the title keeps its new mark, and the failure is logged', async () => {
    stored();
    says(true);
    vi.mocked(getCollectionWithRefresh).mockRejectedValue(new TmdbHttpError(503, '/collection/10'));

    expect(await run(550, 'movie')).toBe('updated');

    expect(written()).toMatchObject({ adult: true });
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});

describe('refreshMediaItem, a title that stops or starts being a visible part', () => {
  it('an answer without the mark leaves the date of the last full reading', async () => {
    stored();
    says(undefined);

    await refreshMediaItem(550, 'movie');

    for (const field of ['adult', 'tmdbSyncedAt']) expect(written(), field).not.toHaveProperty(field);
  });

  const gone = () => vi.mocked(getMovieDetails).mockRejectedValue(new TmdbHttpError(404, '/movie/550'));
  it.each<[string, Partial<MediaItem>, () => unknown, number]>([
    ['TMDb no longer has it: asked',                             {},                                          gone,               1],
    ['TMDb still does not have it: not asked again',             { tmdbDeletedAt: new Date() },               gone,               0],
    ['TMDb has it again: asked',                                 { tmdbDeletedAt: new Date() },               () => says(false),  1],
    ['TMDb has it again, now as an adult title: not asked',      { tmdbDeletedAt: new Date() },               () => says(true),   0],
    ['a deleted adult title is gone still: not asked',           { tmdbDeletedAt: new Date(), adult: true },  gone,               0],
    ['a title without a franchise: there is nothing to ask',     { collectionJson: null },                    gone,               0],
  ])('%s', async (_what, row, answer, times) => {
    stored(row);
    answer();

    await refreshMediaItem(550, 'movie');

    expect(getCollectionWithRefresh).toHaveBeenCalledTimes(times);
  });
});

describe('syncPeopleCreditsForMediaItem', () => {
  it.each([
    ['TMDb marks the title',                                 false, true],
    ['TMDb does not say, and the stored title is marked',    true,  undefined],
  ])('writes nobody: %s', async (_what, before, adult) => {
    await syncPeopleCreditsForMediaItem(stored({ adult: before }), { ...DETAILS, adult });

    expect(person.upsert).not.toHaveBeenCalled();
    expect(personCredit.upsert).not.toHaveBeenCalled();
  });

  it('writes the flag of a person as TMDb gives it, and leaves it alone when TMDb does not', async () => {
    await syncPeopleCreditsForMediaItem(stored(), { ...DETAILS, adult: false });

    const flags = vi.mocked(person.upsert).mock.calls.map(([{ create, update }]) => [create.adult, update.adult]);
    expect(flags).toEqual([[true, true], [false, false], [undefined, undefined]]);
    expect(vi.mocked(person.upsert).mock.calls[2][0].update).not.toHaveProperty('adult');
  });

  it('a person stands in the answer twice, once without the flag: the flag is written', async () => {
    const [flagged] = DETAILS.credits.cast;
    const crew = [{ id: flagged.id, name: flagged.name, credit_id: 'd1', job: 'Director', department: 'Directing' }];

    await syncPeopleCreditsForMediaItem(stored(), { ...DETAILS, adult: false, credits: { cast: [flagged], crew } });

    expect(vi.mocked(person.upsert).mock.calls.map(([{ create }]) => create.adult)).toEqual([true]);
  });
});

describe('isTitleHidden', () => {
  it.each([true, false])('the title has a row: its mark decides (%s), and TMDb is not asked', async (adult) => {
    stored({ adult });

    expect(await isTitleHidden(550, 'movie')).toBe(adult);
    expect(getMovieDetails).not.toHaveBeenCalled();
  });

  it.each([[true, true], [false, false], [undefined, false]])('no row, and TMDb says %s: %s', async (adult, hidden) => {
    vi.mocked(mediaItem.findUnique).mockResolvedValue(null);
    says(adult);

    expect(await isTitleHidden(550, 'movie')).toBe(hidden);
  });

  it('a series is asked for as a series', async () => {
    vi.mocked(mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(getTVDetails, { partial: true }).mockResolvedValue({ id: 550, name: 'A Series', adult: true });

    expect(await isTitleHidden(550, 'tv')).toBe(true);
    expect(getMovieDetails).not.toHaveBeenCalled();
  });

  it('a title that TMDb does not know is not adult; a failure of TMDb, or an answer about another title, is thrown', async () => {
    vi.mocked(mediaItem.findUnique).mockResolvedValue(null);
    vi.mocked(getMovieDetails).mockRejectedValueOnce(new TmdbHttpError(404, '/movie/550'));
    expect(await isTitleHidden(550, 'movie')).toBe(false);

    vi.mocked(getMovieDetails).mockRejectedValueOnce(new TmdbHttpError(503, '/movie/550'));
    await expect(isTitleHidden(550, 'movie')).rejects.toMatchObject({ status: 503 });

    vi.mocked(getMovieDetails).mockResolvedValueOnce({ ...DETAILS, id: 551 });
    await expect(isTitleHidden(550, 'movie')).rejects.toThrow('is about 551');
  });
});
