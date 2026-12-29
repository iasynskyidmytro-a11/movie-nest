import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MediaItem, Prisma } from '@prisma/client';
import type { TmdbMovieDetails } from '@/types/tmdb';

const { db } = vi.hoisted(() => ({
  db: {
    mediaItem:    { update: vi.fn<(args: Prisma.MediaItemUpdateArgs) => Promise<unknown>>() },
    person:       { upsert: vi.fn() },
    personCredit: { upsert: vi.fn<(args: Prisma.PersonCreditUpsertArgs) => Promise<unknown>>() },
  },
}));
vi.mock('@/lib/prisma', () => ({ prisma: db }));

import { refreshCastAndCreators, syncPeopleCreditsForMediaItem } from '@/lib/media-item-service';

// 12 cast entries — exercises the cap. Names crafted so a top-5 vs top-10
// slice produces visibly different join strings.
function makeCastBlock(): { id: number; name: string; credit_id: string; character: string; order: number }[] {
  return [
    { id: 1,  name: 'Actor One',   credit_id: 'c1',  character: 'Hero',   order: 0 },
    { id: 2,  name: 'Actor Two',   credit_id: 'c2',  character: 'Villain',order: 1 },
    { id: 3,  name: 'Actor Three', credit_id: 'c3',  character: 'Friend', order: 2 },
    { id: 4,  name: 'Actor Four',  credit_id: 'c4',  character: 'Mentor', order: 3 },
    { id: 5,  name: 'Actor Five',  credit_id: 'c5',  character: 'Sidekick',order: 4 },
    { id: 6,  name: 'Actor Six',   credit_id: 'c6',  character: 'Rival',  order: 5 },
    { id: 7,  name: 'Actor Seven', credit_id: 'c7',  character: 'Boss',   order: 6 },
    { id: 8,  name: 'Actor Eight', credit_id: 'c8',  character: 'Aunt',   order: 7 },
    { id: 9,  name: 'Actor Nine',  credit_id: 'c9',  character: 'Cousin', order: 8 },
    { id: 10, name: 'Actor Ten',   credit_id: 'c10', character: 'Cop',    order: 9 },
    { id: 11, name: 'Actor 11',    credit_id: 'c11', character: 'Extra',  order: 10 },
    { id: 12, name: 'Actor 12',    credit_id: 'c12', character: 'Extra',  order: 11 },
  ];
}

// The stored cast of a row to widen (the first five of makeCastBlock) and of
// one that is up to date (the first ten, the cap).
const TOP_5_CAST  = 'Actor One * Actor Two * Actor Three * Actor Four * Actor Five';
const TOP_10_CAST = 'Actor One * Actor Two * Actor Three * Actor Four * Actor Five * Actor Six * Actor Seven * Actor Eight * Actor Nine * Actor Ten';

function movieDetailsWithFullCast() {
  return {
    id: 999,
    title: 'Test Movie',
    overview: '...',
    release_date: '2024-01-01',
    runtime: 120,
    poster_path: '/p.jpg',
    backdrop_path: '/b.jpg',
    vote_average: 7.5,
    vote_count: 1000,
    revenue: 0,
    budget: 0,
    production_countries: [],
    production_companies: [],
    genres: [{ name: 'Drama' }],
    original_language: 'en',
    original_title: 'Test Movie',
    external_ids: { imdb_id: 'tt0000999' },
    credits: {
      cast: makeCastBlock(),
      crew: [
        { id: 50, name: 'The Director', credit_id: 'cd1', job: 'Director', department: 'Directing', profile_path: null },
      ],
    },
  };
}

function tvDetailsWithMultipleCreators() {
  return {
    id: 555,
    name: 'Test Show',
    overview: '...',
    first_air_date: '2024-01-01',
    poster_path: '/p.jpg',
    backdrop_path: '/b.jpg',
    vote_average: 8.0,
    vote_count: 500,
    production_countries: [],
    production_companies: [],
    genres: [{ name: 'Comedy' }],
    original_language: 'en',
    original_name: 'Test Show',
    number_of_seasons: 3,
    number_of_episodes: 24,
    episode_run_time: [30],
    external_ids: { imdb_id: 'tt0000555' },
    created_by: [
      { id: 100, name: 'Creator A', credit_id: 'cb1', profile_path: null },
      { id: 101, name: 'Creator B', credit_id: 'cb2', profile_path: null },
    ],
    aggregate_credits: {
      cast: makeCastBlock().map((c) => ({
        ...c,
        roles: [{ credit_id: c.credit_id, character: c.character, episode_count: 24 }],
      })),
    },
  };
}

// The two rows hold what the function reads of a MediaItem, not every column:
// hence the casts.
function makeExistingMovieRow(overrides: Partial<MediaItem> = {}) {
  return {
    id:               'mi_movie',
    tmdbId:           999,
    mediaType:        'movie',
    title:            'Test Movie',
    overview:         '...',
    releaseDate:      '2024-01-01',
    posterPath:       '/p.jpg',
    runtime:          '120 min',
    genre:            'Drama',
    director:         'The Director',
    writer:           null,
    actors:           TOP_5_CAST,
    ...overrides,
  } as MediaItem;
}

function makeExistingTvRow(overrides: Partial<MediaItem> = {}) {
  return {
    id:               'mi_tv',
    tmdbId:           555,
    mediaType:        'tv',
    title:            'Test Show',
    overview:         '...',
    releaseDate:      '2024-01-01',
    posterPath:       '/p.jpg',
    runtime:          '30 min',
    genre:            'Comedy',
    // only the first creator
    director:         'Creator A',
    writer:           null,
    actors:           TOP_5_CAST,
    ...overrides,
  } as MediaItem;
}

/** What was written to the MediaItem row: `where` and `data` of the one update. */
const written = () => db.mediaItem.update.mock.calls[0][0];

beforeEach(() => {
  vi.clearAllMocks();
  // syncPeopleCreditsForMediaItem upsert paths return non-throwing values.
  db.person.upsert.mockImplementation(
    async ({ where }: { where: { tmdbPersonId: number } }) => ({ id: `p_${where.tmdbPersonId}`, ...where }),
  );
  db.personCredit.upsert.mockResolvedValue({});
  db.mediaItem.update.mockResolvedValue({});
});

describe('refreshCastAndCreators — movies', () => {
  it('applies new top-10 cast string when prior had top-5', async () => {
    const row = makeExistingMovieRow();

    const result = await refreshCastAndCreators(row, movieDetailsWithFullCast());

    expect(result).toBe('updated');
    expect(db.mediaItem.update).toHaveBeenCalledTimes(1);
    expect(written().where).toEqual({ id: 'mi_movie' });
    expect(written().data.actors).toContain('Actor Six');
    expect(written().data.actors).toContain('Actor Ten');
    expect(written().data.actors).not.toContain('Actor 11');
    expect(written().data.actors).not.toContain('Actor 12');
  });

  it('does NOT include director in the patch (movies director unchanged)', async () => {
    const row = makeExistingMovieRow();

    await refreshCastAndCreators(row, movieDetailsWithFullCast());

    expect(written().data.director).toBeUndefined();
  });

  it('regression: only actors is patched — no genre / runtime / posterPath / overview', async () => {
    const row = makeExistingMovieRow();

    await refreshCastAndCreators(row, movieDetailsWithFullCast());

    expect(Object.keys(written().data).sort()).toEqual(['actors']);
  });

  it('idempotent: a row already at top-10 returns unchanged with no UPDATE', async () => {
    const row = makeExistingMovieRow({
      actors: TOP_10_CAST,
    });

    const result = await refreshCastAndCreators(row, movieDetailsWithFullCast());

    expect(result).toBe('unchanged');
    expect(db.mediaItem.update).not.toHaveBeenCalled();
  });
});

describe('refreshCastAndCreators — TV', () => {
  it('expands director from first creator to joined creators', async () => {
    const row = makeExistingTvRow();   // director: 'Creator A'

    const result = await refreshCastAndCreators(row, tvDetailsWithMultipleCreators());

    expect(result).toBe('updated');
    expect(written().data.director).toBe('Creator A * Creator B');
  });

  it('also widens the cast in the same call', async () => {
    const row = makeExistingTvRow();

    await refreshCastAndCreators(row, tvDetailsWithMultipleCreators());

    expect(written().data.actors).toContain('Actor Ten');
    expect(written().data.actors).not.toContain('Actor 11');
  });

  it('regression: only actors and director are patched, nothing else', async () => {
    const row = makeExistingTvRow();

    await refreshCastAndCreators(row, tvDetailsWithMultipleCreators());

    expect(Object.keys(written().data).sort()).toEqual(['actors', 'director']);
  });

  it('idempotent: a row already at full creators + top-10 cast returns unchanged', async () => {
    const row = makeExistingTvRow({
      director: 'Creator A * Creator B',
      actors:   TOP_10_CAST,
    });

    const result = await refreshCastAndCreators(row, tvDetailsWithMultipleCreators());

    expect(result).toBe('unchanged');
    expect(db.mediaItem.update).not.toHaveBeenCalled();
  });

  it('director-only change (cast already correct): patches director, NOT actors', async () => {
    const row = makeExistingTvRow({
      director: 'Creator A',   // single — needs widening
      actors:   TOP_10_CAST,
    });

    await refreshCastAndCreators(row, tvDetailsWithMultipleCreators());

    expect(written().data.director).toBe('Creator A * Creator B');
    expect(written().data.actors).toBeUndefined();
  });
});

describe('details that are not those of the title', () => {
  it.each([
    ['a series\' details for a film', makeExistingMovieRow, tvDetailsWithMultipleCreators],
    ['a film\'s details for a series', makeExistingTvRow, movieDetailsWithFullCast],
    ['an answer that is null', makeExistingMovieRow, () => null as unknown as TmdbMovieDetails],
    ['the details of another film', makeExistingMovieRow, () => ({ ...movieDetailsWithFullCast(), id: 998 })],
  ])('%s: refused by the refresh, skipped by the people sync - nothing is written', async (_name, row, details) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(refreshCastAndCreators(row(), details())).rejects.toThrow(/given for a title of type|is about 998/);
    await expect(syncPeopleCreditsForMediaItem(row(), details())).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledTimes(1);
    expect(db.mediaItem.update).not.toHaveBeenCalled();
    expect(db.person.upsert).not.toHaveBeenCalled();
    expect(db.personCredit.upsert).not.toHaveBeenCalled();
    logged.mockRestore();
  });
});

// The Person row is shared by every title: one bad entry would empty the name everywhere.
describe('people whose name in the credits is empty', () => {
  const film = () => {
    const details = movieDetailsWithFullCast();
    details.credits.cast[0].name = '';
    details.credits.crew[0].name = '   ';
    return details;
  };
  const series = () => {
    const details = tvDetailsWithMultipleCreators();
    details.aggregate_credits.cast[0].name = '';
    details.created_by[0].name = '   ';
    return details;
  };

  it.each([
    ['a film: actor and director', makeExistingMovieRow, film, [1, 50]],
    ['a series: actor and creator', makeExistingTvRow, series, [1, 100]],
  ])('%s keep the stored name, the others are written', async (_name, row, details, nameless) => {
    const names = new Map([...nameless, 2].map((id) => [id, 'Stored Name']));
    db.person.upsert.mockImplementation(async ({ where, create, update }: Prisma.PersonUpsertArgs) => {
      const id = where.tmdbPersonId as number;
      names.set(id, (names.has(id) ? update : create).name as string);
      return { id: `p_${id}` };
    });

    await syncPeopleCreditsForMediaItem(row(), details());

    for (const id of nameless) expect(names.get(id)).toBe('Stored Name');
    expect(names.get(2)).toBe('Actor Two');
    expect(names.get(3)).toBe('Actor Three');
  });
});

describe('refreshCastAndCreators — PersonCredit sync side-effect', () => {
  it('always runs syncPeopleCreditsForMediaItem (additive PersonCredit upserts)', async () => {
    const row = makeExistingMovieRow();

    await refreshCastAndCreators(row, movieDetailsWithFullCast());

    // Top-10 cast + 1 director ⇒ at least 11 person upserts.
    expect(db.person.upsert.mock.calls.length).toBeGreaterThanOrEqual(11);
    // Same number of personCredit upserts (one per credit).
    expect(db.personCredit.upsert.mock.calls.length).toBeGreaterThanOrEqual(11);
  });

  it('PersonCredit upserts use update: {} (idempotent — no overwrite)', async () => {
    const row = makeExistingMovieRow();

    await refreshCastAndCreators(row, movieDetailsWithFullCast());

    expect(db.personCredit.upsert.mock.calls[0][0].update).toEqual({});
  });
});
