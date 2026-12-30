import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { TmdbListItem, TmdbPersonCredit, TmdbPersonListItem } from '@/types/tmdb';
import { signedInAs, jsonRequest } from '../helpers/route-call';

// A person whom TMDb flags as adult, on the page, in the import and in the search
// at TMDb: hidden without an ordinary work, visible with one. The rule for stored
// works is SQL, so here the database is told what it finds (`hasOrdinaryWork`);
// the statement itself runs in `__tests__/postgres/people-search-postgres.test.ts`.

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/rate-limit', () => ({ limitRefusal: async () => null }));
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: vi.fn(),
    person:    { findUnique: vi.fn(), upsert: vi.fn() },
    mediaItem: { findMany: vi.fn() },
    userMedia: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('@/lib/tmdb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/tmdb')>(),
  getPersonDetails:         vi.fn(),
  getPersonCombinedCredits: vi.fn(),
  searchPerson:             vi.fn(),
}));
vi.mock('@/lib/person-cache', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/person-cache')>(),
  refreshPersonCache: vi.fn(),
}));

import { GET as getPersonRoute } from '@/app/api/people/[id]/route';
import { POST as importPersonRoute } from '@/app/api/people/import/route';
import { POST as searchPeople } from '@/app/api/people/search/route';
import { POST as searchTmdb } from '@/app/api/people/search-tmdb/route';
import { refreshPersonCache } from '@/lib/person-cache';
import { prisma } from '@/lib/prisma';
import { getPersonCombinedCredits, getPersonDetails, searchPerson, TmdbHttpError } from '@/lib/tmdb';

const { mediaItem, person } = prisma;
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
const work = (id: number, adult?: boolean): TmdbPersonCredit =>
  ({ id, credit_id: `c${id}`, media_type: 'movie', title: `Film ${id}`, release_date: '2001-01-01', character: 'Frank', adult });

/** The stored person: flagged, everything read today. `works` are the ids of the stored works. */
const row = (over: Record<string, unknown> = {}, works: number[] = [1]) => ({
  id: 'p1', tmdbPersonId: 42, name: 'A Person', adult: true, popularity: 1, tmdbDeletedAt: null,
  detailsSyncedAt: new Date(), creditsSyncedAt: new Date(), birthday: null, deathday: null, alsoKnownAs: [],
  personCredits: works.map((id) => ({ mediaId: id, mediaType: 'movie', title: `Film ${id}`, character: 'Frank', releaseDate: null, adult: false })),
  ...over,
});
const stored = (...rows: Array<ReturnType<typeof row> | null>) => {
  const find = vi.mocked(person.findUnique, { partial: true });
  find.mockResolvedValue(rows.at(-1) as never);
  for (const one of rows.slice(0, -1)) find.mockResolvedValueOnce(one as never);
};
/** The films that the catalogue holds. */
const titles = (...rows: Array<{ tmdbId: number; adult: boolean }>) =>
  vi.mocked(mediaItem.findMany).mockResolvedValue(rows.map((one) => ({ ...one, id: `m${one.tmdbId}`, mediaType: 'movie', tmdbDeletedAt: null })) as never);
/** What the SQL of the rule finds, one answer for each time it is asked. */
const ordinaryWork = (...answers: boolean[]) => {
  for (const found of answers) vi.mocked(prisma.$queryRaw).mockResolvedValueOnce(found ? [{}] : []);
};
const tmdbHas = (adult: boolean | undefined, ...cast: TmdbPersonCredit[]) => {
  vi.mocked(getPersonDetails).mockResolvedValue({ id: 42, name: 'A Person', adult });
  vi.mocked(getPersonCombinedCredits).mockResolvedValue({ id: 42, cast, crew: [] });
};

type Answer = {
  person:  { tmdbPersonId: number; name: string };
  credits: { cast: Array<{ tmdbId: number }> };
};
const page = async () => {
  const res = await getPersonRoute(jsonRequest('GET', '/api/people/42'), { params: Promise.resolve({ id: '42' }) });
  return { status: res.status, body: await res.json() as Answer };
};
const importIt = async () => {
  const res = await importPersonRoute(jsonRequest('POST', '/api/people/import', { tmdbPersonId: 42 }));
  return { status: res.status, body: await res.json() as Answer };
};
const NOT_FOUND = { status: 404, body: { error: 'Person not found' } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
  signedInAs('user_test_people');
  vi.mocked(mediaItem.findMany).mockResolvedValue([]);
  vi.mocked(prisma.userMedia.findMany).mockResolvedValue([]);
  vi.mocked(refreshPersonCache).mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.mocked(console.error).mockRestore();
  vi.unstubAllEnvs();
});

describe.each([
  ['the page',   page],
  ['the import', importIt],
])('%s of a stored person whom TMDb flags', (_name, ask) => {
  it('with an ordinary work: the usual answer, which does not name the flag', async () => {
    stored(row());
    ordinaryWork(true);

    const { status, body } = await ask();

    expect(status).toBe(200);
    expect(body.person).toMatchObject({ tmdbPersonId: 42, name: 'A Person' });
    expect(body.person).not.toHaveProperty('adult');
    expect(refreshPersonCache).not.toHaveBeenCalled();
  });

  it('a person without the flag is not looked at any further', async () => {
    stored(row({ adult: false }));

    expect((await ask()).status).toBe(200);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  // The two intervals of a filmography: 30 days for well-known people, 90 for the rest.
  it.each([
    ['fresh',                       1,  89, 0],
    ['fresh, a well-known person',  10, 29, 0],
    ['old',                         1,  91, 1],
    ['old, a well-known person',    10, 31, 1],
  ])('without an ordinary work: 404, and TMDb is asked first when the filmography is %s', async (_what, popularity, age, refreshes) => {
    stored(row({ popularity, creditsSyncedAt: daysAgo(age) }));
    ordinaryWork(false, false);

    expect(await ask()).toEqual(NOT_FOUND);
    expect(refreshPersonCache).toHaveBeenCalledTimes(refreshes);
    expect(getPersonDetails).not.toHaveBeenCalled();
  });

  it.each([
    ['finds an ordinary work', row(),                 [false, true]],
    ['takes the flag back',    row({ adult: false }), [false]],
  ])('hidden, and the refresh of the old filmography %s: shown in the same request', async (_what, after, answers) => {
    stored(row({ creditsSyncedAt: daysAgo(91) }), after);
    ordinaryWork(...answers);

    expect((await ask()).status).toBe(200);
  });

  it('TMDb no longer has them after that refresh: 404', async () => {
    stored(row({ creditsSyncedAt: daysAgo(91) }), row({ tmdbDeletedAt: new Date() }));
    ordinaryWork(false, false);

    expect((await ask()).status).toBe(404);
  });
});

describe('the page of a stored person', () => {
  it('leaves out the works on hidden titles: the row of the title decides, and without one the mark of the work', async () => {
    const person = row({ adult: false }, [1, 2, 3, 4]);
    for (const credit of person.personCredits) if (credit.mediaId === 2 || credit.mediaId === 4) credit.adult = true;
    stored(person);
    titles({ tmdbId: 3, adult: true }, { tmdbId: 4, adult: false });

    const { body } = await page();

    expect(body.credits.cast.map((c) => c.tmdbId)).toEqual([1, 4]);
    expect(JSON.stringify(body)).not.toContain('adult');
  });

  it('without a stored work the filmography comes from TMDb, without what TMDb marks', async () => {
    stored(row({ adult: false }, []));
    tmdbHas(false, work(1, false), work(2, true), work(3));

    const { status, body } = await page();

    expect(status).toBe(200);
    expect(body.credits.cast.map((c) => c.tmdbId)).toEqual([1, 3]);
  });

  it.each([
    ['of another person', 43],
    ['without an id',     undefined],
  ])('without a stored work, and TMDb answers with a filmography %s: none of it is shown', async (_what, id) => {
    stored(row({ adult: false }, []));
    vi.mocked(getPersonCombinedCredits).mockResolvedValue({ id, cast: [work(1)], crew: [] });

    const { status, body } = await page();

    expect(status).toBe(200);
    expect(body).toMatchObject({ incomplete: true, credits: { cast: [], crew: [] } });
  });
});

describe('a person who is not stored', () => {
  beforeEach(() => {
    stored(null);
    vi.mocked(person.upsert, { partial: true }).mockResolvedValue({ id: 'p1', tmdbPersonId: 42 });
  });
  const written = () => vi.mocked(person.upsert).mock.calls[0][0];

  it.each<[string, boolean | undefined, TmdbPersonCredit[], number]>([
    ['flagged, adult works alone',                      true,      [work(1, true)],                 404],
    ['flagged, no works at all',                        true,      [],                              404],
    ['flagged, an ordinary work among them',            true,      [work(1, true), work(2, false)], 200],
    ['flagged, a work without the mark among them',     true,      [work(1, true), work(2)],        200],
    ['not flagged, adult works alone',                  false,     [work(1, true)],                 200],
    ['TMDb does not tell the flag, adult works alone',  undefined, [work(1, true)],                 200],
  ])('%s: the page and the import agree', async (_what, adult, works, status) => {
    tmdbHas(adult, ...works);

    expect((await page()).status).toBe(status);
    expect((await importIt()).status).toBe(status === 200 ? 201 : 404);
    expect(person.upsert).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it('flagged, and the one work that TMDb calls ordinary is on a title that the catalogue hides: 404', async () => {
    tmdbHas(true, work(1, false));
    titles({ tmdbId: 1, adult: true });

    expect(await page()).toEqual(NOT_FOUND);
    expect(await importIt()).toEqual(NOT_FOUND);
  });

  it('flagged, and the one work that TMDb marks is on a title that the catalogue shows: shown, as with stored works', async () => {
    tmdbHas(true, work(1, true));
    titles({ tmdbId: 1, adult: false });

    expect((await page()).status).toBe(200);
    expect((await importIt()).status).toBe(201);
  });

  it('the import writes the flag, and leaves the date of the filmography empty for the first opening of the page', async () => {
    tmdbHas(true, work(1, false));
    await importIt();
    expect(written().create).toMatchObject({ adult: true, creditsSyncedAt: null });

    vi.mocked(person.upsert).mockClear();
    tmdbHas(false, work(1, false));
    await importIt();
    expect(written().create).toMatchObject({ adult: false, creditsSyncedAt: expect.any(Date) });
  });

  it('was deleted at TMDb and is back, and the answer does not tell the flag: the stored flag decides and stays', async () => {
    stored(row({ tmdbDeletedAt: new Date() }));
    tmdbHas(undefined, work(1, true));
    expect(await importIt()).toEqual(NOT_FOUND);

    tmdbHas(undefined, work(1, false));
    expect((await importIt()).status).toBe(201);
    expect(written().update).toEqual({ tmdbDeletedAt: null, creditsSyncedAt: null });
  });

  const DETAILS = { id: 42, name: 'A Person', adult: true };
  const WORKS = { id: 42, cast: [work(1, false)], crew: [] };
  it.each([
    ['the details of another person',     { ...DETAILS, id: 43 },        WORKS],
    ['details without an id',             { ...DETAILS, id: undefined }, WORKS],
    ['the filmography of another person', DETAILS,                       { ...WORKS, id: 43 }],
    ['a filmography without an id',       DETAILS,                       { ...WORKS, id: undefined }],
  ])('TMDb answers with %s: 502 on the page and in the import, and nothing is written', async (_what, details, credits) => {
    vi.mocked(getPersonDetails).mockResolvedValue(details as typeof DETAILS);
    vi.mocked(getPersonCombinedCredits).mockResolvedValue(credits);

    expect((await page()).status).toBe(502);
    expect((await importIt()).status).toBe(502);
    expect(person.upsert).not.toHaveBeenCalled();
  });

  it('TMDb fails: 502, and nothing is written', async () => {
    vi.mocked(getPersonDetails).mockResolvedValue(DETAILS);
    vi.mocked(getPersonCombinedCredits).mockRejectedValue(new TmdbHttpError(503, '/person/42/combined_credits'));

    expect((await importIt()).status).toBe(502);
    expect(person.upsert).not.toHaveBeenCalled();
  });
});

describe.each([
  ['/api/people/search',      searchPeople, 1],
  ['/api/people/search-tmdb', searchTmdb,   0],
])('the search at TMDb, POST %s', (path, route, localQueries) => {
  const FILM: TmdbListItem = { id: 1, media_type: 'movie', title: 'An Ordinary Film', adult: false };
  const ADULT_FILM: TmdbListItem = { id: 2, media_type: 'movie', title: 'A Made-up Adult Film', adult: true };
  type Mark = { tmdbPersonId: number; adult: boolean; hasOrdinaryWork: boolean; creditsSyncedAt: Date | null; popularity: number | null };

  /** What TMDb finds, and what the catalogue knows about these people. Nobody is found in the catalogue by the name. */
  const search = async (results: TmdbPersonListItem[], ...marks: Mark[]) => {
    vi.mocked(searchPerson).mockResolvedValue({ results });
    for (let i = 0; i < localQueries; i++) vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([]);
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce(marks);
    const res = await route(jsonRequest('POST', path, { query: 'somebody' }));
    expect(res.status).toBe(200);
    const { results: found } = await res.json() as { results: Array<{ tmdbPersonId: number; knownFor?: Array<{ tmdbId: number }> }> };
    return found;
  };
  const ids = (found: Array<{ tmdbPersonId: number }>) => found.map((p) => p.tmdbPersonId);
  const mark = (tmdbPersonId: number, over: Partial<Mark> = {}): Mark =>
    ({ tmdbPersonId, adult: true, hasOrdinaryWork: false, creditsSyncedAt: new Date(), popularity: 1, ...over });

  it('asks for flagged people too, and shows one with an ordinary work, without the adult ones', async () => {
    const found = await search([
      { id: 1, name: 'Plain',              adult: false, known_for: [ADULT_FILM] },
      { id: 2, name: 'Flagged',            adult: true,  known_for: [ADULT_FILM] },
      { id: 3, name: 'Flagged, a film',    adult: true,  known_for: [ADULT_FILM, FILM] },
      { id: 4, name: 'Flagged, no works',  adult: true },
    ]);

    expect(searchPerson).toHaveBeenCalledWith('somebody', { includeAdult: true });
    expect(ids(found)).toEqual([1, 3]);
    expect(JSON.stringify(found)).not.toMatch(/adult/i);
  });

  it('a page of flagged people alone is an empty answer', async () => {
    const page = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, name: `Flagged ${i}`, adult: true, known_for: [ADULT_FILM] }));

    expect(await search(page)).toEqual([]);
  });

  it('a work in known_for whose title the catalogue hides is no ordinary one', async () => {
    titles({ tmdbId: 1, adult: true });

    expect(await search([{ id: 3, name: 'Flagged, a film', adult: true, known_for: [FILM] }])).toEqual([]);
  });

  it('a work in known_for that TMDb marks now is left out although its title is not marked in the catalogue yet', async () => {
    titles({ tmdbId: 1, adult: false }, { tmdbId: 2, adult: false });

    const found = await search([
      { id: 3, name: 'Flagged, a film', adult: true, known_for: [ADULT_FILM, FILM] },
      { id: 4, name: 'Flagged',         adult: true, known_for: [ADULT_FILM] },
    ]);

    expect(ids(found)).toEqual([3]);
    if (path.endsWith('search-tmdb')) expect(found[0].knownFor?.map((work) => work.tmdbId)).toEqual([1]);
  });

  it('a flagged person with an ordinary work in the catalogue is shown, whatever known_for holds', async () => {
    const found = await search([{ id: 5, name: 'Stored', adult: true, known_for: [ADULT_FILM] }], mark(5, { hasOrdinaryWork: true }));

    expect(ids(found)).toEqual([5]);
  });

  it('a person whom the catalogue hides is left out while the page would answer 404 without asking TMDb', async () => {
    const people = [6, 7].map((id) => ({ id, name: `Hidden ${id}`, adult: true, known_for: [FILM] }));

    expect(ids(await search(people, mark(6), mark(7, { creditsSyncedAt: daysAgo(91) })))).toEqual([7]);
  });
});
