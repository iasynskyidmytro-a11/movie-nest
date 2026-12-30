import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { TmdbPersonCredit } from '@/types/tmdb';

// Which works of a person are kept, and what a refresh does with their mark
// `adult`. The refresh deletes all stored works and writes them anew, so what it
// leaves out is lost.

vi.mock('@/lib/prisma', () => ({
  prisma: {
    person:       { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    personCredit: { deleteMany: vi.fn(), createMany: vi.fn() },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
  },
}));
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  getPersonDetails:         vi.fn(),
  getPersonCombinedCredits: vi.fn(),
}));

import { isRelevantCredit, refreshPersonCache } from '@/lib/person-cache';
import { prisma } from '@/lib/prisma';
import { getPersonCombinedCredits, getPersonDetails } from '@/lib/tmdb';

const work = (over: Partial<TmdbPersonCredit> = {}): TmdbPersonCredit =>
  ({ id: 1, credit_id: `c-${over.id ?? 1}-${over.media_type ?? 'movie'}`, media_type: 'movie', title: 'A Film', release_date: '2001-01-01', character: 'Frank', ...over });

describe('isRelevantCredit', () => {
  const nextYear = `${new Date().getFullYear() + 1}-06-01`;

  it.each<[string, Partial<TmdbPersonCredit>, boolean]>([
    ['a role in a film',                     {},                                                             true],
    ['a role in a series',                   { media_type: 'tv', title: undefined, name: 'A Series', release_date: undefined, first_air_date: '2001-01-01' }, true],
    ['a role in an adult film',              { adult: true },                                                true],
    ['neither a film nor a series',          { media_type: 'person' },                                       false],
    ['no date',                              { release_date: '' },                                           false],
    ['a film that is not out yet',           { release_date: nextYear },                                     false],
    ['a talk show',                          { title: 'Jimmy Kimmel Live!' },                                false],
    ['the person as themselves',             { character: 'Self - Guest' },                                  false],
    ['no role named',                        { character: '' },                                              false],
  ])('cast: %s', (_what, change, kept) => {
    expect(isRelevantCredit(work(change), 'cast')).toBe(kept);
  });

  it.each<[string, Partial<TmdbPersonCredit>, boolean]>([
    ['a director',                { job: 'Director', department: 'Directing' },    true],
    ['a writer by the job',       { job: 'Screenplay' },                           true],
    ['a writer by the department', { job: 'Staff Writer', department: 'Writing' }, true],
    ['a director of an adult film', { job: 'Director', adult: true },              true],
    ['a producer',                { job: 'Producer', department: 'Production' },   false],
  ])('crew: %s', (_what, change, kept) => {
    expect(isRelevantCredit(work(change), 'crew')).toBe(kept);
  });
});

describe('refreshPersonCache, the marks', () => {
  type StoredWork = { mediaType: string; mediaId: number; adult: boolean };
  const storedWorks = (...personCredits: StoredWork[]) => {
    const row = { id: 'cuid-42', personCredits };
    vi.mocked(prisma.person.findUnique, { partial: true }).mockResolvedValue(row);
  };
  const film = (adult: boolean): StoredWork => ({ mediaType: 'movie', mediaId: 1, adult });
  const answers = (cast: TmdbPersonCredit[], id: number | undefined = 42) =>
    vi.mocked(getPersonCombinedCredits).mockResolvedValue({ id, cast, crew: [] });
  /** The works that were written, with their marks. */
  const works = () => (vi.mocked(prisma.personCredit.createMany).mock.calls[0][0]!.data as Array<Record<string, unknown>>)
    .map(({ mediaType, mediaId, adult }) => ({ mediaType, mediaId, adult }));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPersonDetails).mockResolvedValue({ id: 42, name: 'A Person' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.mocked(console.error).mockRestore();
  });

  it.each<[string, boolean | undefined, StoredWork[], StoredWork[]]>([
    ['marked now, stored before: written again, with the mark',      true,      [film(false)], [film(true)]],
    ['marked now, not stored before: not written',                   true,      [],            []],
    ['not marked, stored with a mark: the mark is taken back',       false,     [film(true)],  [film(false)]],
    ['not marked, not stored before: written',                       false,     [],            [film(false)]],
    ['no mark in the answer, stored with one: the stored mark stays', undefined, [film(true)],  [film(true)]],
    ['no mark in the answer, stored without one',                    undefined, [film(false)], [film(false)]],
    ['no mark in the answer, not stored before: written without one', undefined, [],            [film(false)]],
  ])('a work %s', async (_what, adult, before, after) => {
    storedWorks(...before);
    answers([work({ adult })]);

    await refreshPersonCache(42);

    expect(works()).toEqual(after);
  });

  it('a series with the number of a stored film is another title', async () => {
    storedWorks(film(true));
    answers([work({ adult: true }), work({ media_type: 'tv', adult: true }), work({ media_type: 'tv', id: 2 })]);

    await refreshPersonCache(42);

    expect(works()).toEqual([film(true), { mediaType: 'tv', mediaId: 2, adult: false }]);
  });

  it.each([true, false])('the flag of the person follows TMDb: %s', async (adult) => {
    storedWorks();
    answers([]);
    vi.mocked(getPersonDetails).mockResolvedValue({ id: 42, name: 'A Person', adult });

    await refreshPersonCache(42);

    expect(vi.mocked(prisma.person.update).mock.calls[0][0].data.adult).toBe(adult);
  });

  it('TMDb does not tell the flag: the stored one stays', async () => {
    storedWorks();
    answers([]);

    await refreshPersonCache(42);

    expect(vi.mocked(prisma.person.update).mock.calls[0][0].data).not.toHaveProperty('adult');
  });

  it.each([
    ['of another person', 43],
    ['without an id',     undefined],
  ])('a filmography %s: the row, the works, the marks and the dates stay, and it is no sign of a deletion', async (_what, id) => {
    storedWorks(film(false));
    vi.mocked(getPersonCombinedCredits).mockResolvedValue({ id, cast: [work({ adult: true })], crew: [] });

    await refreshPersonCache(42);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.person.updateMany).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});
