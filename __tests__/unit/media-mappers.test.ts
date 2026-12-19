import { describe, it, expect } from 'vitest';
import { Prisma, type MediaItem } from '@prisma/client';
import { formatMediaItem, type ProjectedPeople } from '@/lib/media-item-service';
import {
  formatUserMedia,
  formatUserMediaSlim,
  userMediaSlimSelect,
  type UserMediaSlim,
  type UserMediaWithMediaItem,
} from '@/lib/format-user-media';

// A title leaves the server through three mappers:
//   - formatMediaItem     - a catalogue row, for a title that may not be in
//                           the library;
//   - formatUserMedia     - a library row, the full payload;
//   - formatUserMediaSlim - a library row, the slim payload of the first load
//                           of /nest and /wishlist, read from the database
//                           with `userMediaSlimSelect`.
// A column added to the schema reaches the interface only through them
// ("Mapper synchronization" in AI_DEVELOPMENT_GUIDELINES.md). These tests
// compare the mappers with each other and with the schema, so they fail when
// one of them is changed alone.

type Row = Record<string, unknown>;
type Model = 'MediaItem' | 'UserMedia';

// ── rows built from the schema ──────────────────────────────────────────────
// The columns come from Prisma's own description of the model, so a column
// added to the schema is in these rows without an edit here.

function columnsOf(model: Model) {
  const described = Prisma.dmmf.datamodel.models.find((m) => m.name === model);
  if (!described) throw new Error(`The schema has no model ${model}`);
  return described.fields.filter((field) => field.kind === 'scalar');
}

// A value of the column's type; `n` makes it differ from the other columns,
// so a mapper that reads the wrong column gives a different payload.
function valueFor(type: string, name: string, n: number): unknown {
  switch (type) {
    case 'String':   return `${name} ${n}`;
    case 'Int':      return 1000 + n;
    case 'Float':    return n / 10;
    case 'BigInt':   return BigInt(1_000_000 + n);
    case 'Boolean':  return true;
    case 'DateTime': return new Date(Date.UTC(2020, 0, n, 12));
    // The shape of collectionJson, the one Json column the mappers read.
    case 'Json':     return { id: n, name: `${name} ${n}`, posterPath: `/${name}.jpg`, backdropPath: `/${name}-wide.jpg` };
    default:         throw new Error(`No test value for the ${type} column ${name}`);
  }
}

function rowOf(model: Model, optionalColumns: 'filled' | 'empty'): Row {
  const row: Row = {};
  columnsOf(model).forEach((column, index) => {
    row[column.name] = column.isRequired || optionalColumns === 'filled'
      ? valueFor(column.type, column.name, index + 1)
      : null;
  });
  return row;
}

const FILLED_TITLE: Row = { ...rowOf('MediaItem', 'filled'), mediaType: 'movie', releaseDate: '1999-03-31', year: '1998' };
const FILLED_ROW: Row   = { ...rowOf('UserMedia', 'filled'), mediaItem: FILLED_TITLE };

// Ingestion fills the release date and not `year`; the mappers then take the
// year from the date.
const NO_YEAR_TITLE: Row = { ...FILLED_TITLE, year: null };
const BARE_TITLE: Row    = { ...rowOf('MediaItem', 'empty'), mediaType: 'tv' };

const CASES: Array<{ name: string; title: Row; row: Row }> = [
  { name: 'every column filled',                  title: FILLED_TITLE,  row: FILLED_ROW },
  { name: 'no year column',                       title: NO_YEAR_TITLE, row: { ...FILLED_ROW, mediaItem: NO_YEAR_TITLE } },
  { name: 'only the required columns (a series)', title: BARE_TITLE,    row: { ...rowOf('UserMedia', 'empty'), mediaItem: BARE_TITLE } },
];

const PEOPLE: ProjectedPeople = {
  directors: [{ id: 'person_1', tmdbPersonId: 1, name: 'A Director', profilePath: '/director.jpg' }],
  writers:   [],
  cast:      [{ id: 'person_2', tmdbPersonId: 2, name: 'An Actor', profilePath: null, character: 'A Role' }],
  creators:  [],
};

const catalogue = (title: Row): Row => formatMediaItem(title as unknown as MediaItem, PEOPLE);
const full      = (row: Row): Row => formatUserMedia(row as unknown as UserMediaWithMediaItem, PEOPLE);
const slim      = (row: Row): Row => formatUserMediaSlim(row as unknown as UserMediaSlim);

const without = (payload: Row, fields: string[]): Row =>
  Object.fromEntries(Object.entries(payload).filter(([field]) => !fields.includes(field)));
const only = (payload: Row, fields: string[]): Row =>
  Object.fromEntries(fields.map((field) => [field, payload[field]]));
// A payload as the browser receives it: dates as text.
const asSent = (payload: Row): Row => JSON.parse(JSON.stringify(payload)) as Row;

// ── the deliberate differences between the mappers ──────────────────────────

// The person's own state of the title. The catalogue mapper has no library
// row: it answers "not in the library".
const USER_STATE = ['inWatchList', 'inWishList', 'createdAt'];

// Fields of the library row with no counterpart in the catalogue: the frame
// the person chose behind the details pane, the switch that hides it, and
// when the title entered its list.
const LIBRARY_ONLY = ['backdropPathOverride', 'backdropHidden', 'bucketEnteredAt'];

// A poster the person chose replaces the catalogue poster in the library
// payload.
const POSTER = ['posterPath', 'poster'];

// The slim payload writes a missing text as "" and a missing rating as "0"
// where the full payload has null: the list filters expect text.
const missingAsNull = (payload: Row): Row =>
  Object.fromEntries(Object.entries(payload).map(([field, value]) => [field, value === '' || value === '0' ? null : value]));

describe.each(CASES)('the three mappers on a title with $name', ({ title, row }) => {
  it('the library mapper gives the same catalogue fields as the catalogue mapper', () => {
    const fromCatalogue = catalogue(title);
    const fromLibrary   = full({ ...row, posterPathOverride: null });

    expect(without(fromLibrary, [...USER_STATE, ...LIBRARY_ONLY]))
      .toStrictEqual(without(fromCatalogue, USER_STATE));
  });

  it('every field of the slim payload is a field of the full payload, with the same value', () => {
    const fromSlim = slim(row);
    const fromFull = asSent(full(row));

    expect(Object.keys(fromFull)).toEqual(expect.arrayContaining(Object.keys(fromSlim)));
    expect(missingAsNull(fromSlim)).toStrictEqual(missingAsNull(only(fromFull, Object.keys(fromSlim))));
  });
});

it.todo('a title rated 0 gets the same imdbRating text from the slim mapper and the full mapper');

describe('the deliberate differences between the catalogue payload and the library payload', () => {
  it('what belongs to the person comes from the library row; the catalogue mapper answers "not in the library"', () => {
    expect(only(full(FILLED_ROW), [...USER_STATE, ...LIBRARY_ONLY]))
      .toStrictEqual(only(FILLED_ROW, [...USER_STATE, ...LIBRARY_ONLY]));
    expect(only(catalogue(FILLED_TITLE), USER_STATE))
      .toStrictEqual({ inWatchList: false, inWishList: false, createdAt: null });
  });

  it('a poster the person chose replaces the catalogue poster and changes nothing else', () => {
    const own    = full({ ...FILLED_ROW, posterPathOverride: null });
    const chosen = full(FILLED_ROW);

    expect(own.posterPath).toBe(FILLED_TITLE.posterPath);
    expect(chosen.posterPath).toBe(FILLED_ROW.posterPathOverride);
    expect(chosen.poster).toContain(FILLED_ROW.posterPathOverride);
    expect(without(chosen, POSTER)).toStrictEqual(without(own, POSTER));
  });
});

// ── which columns a payload is built from ───────────────────────────────────
// A column reaches a payload when changing that column alone changes the
// payload.

function changed(value: unknown): unknown {
  if (typeof value === 'string')  return `${value} changed`;
  if (typeof value === 'number')  return value + 1;
  if (typeof value === 'bigint')  return value + BigInt(1);
  if (typeof value === 'boolean') return !value;
  if (value instanceof Date)      return new Date(value.getTime() + 60_000);
  return { ...(value as object), id: -1 };
}

function columnsReaching(model: Model, format: (row: Row) => Row, row: Row): string[] {
  const before = JSON.stringify(format(row));
  const title  = row.mediaItem as Row;
  return columnsOf(model)
    .map((column) => column.name)
    .filter((name) => {
      const other = model === 'UserMedia'
        ? { ...row, [name]: changed(row[name]) }
        : { ...row, mediaItem: { ...title, [name]: changed(title[name]) } };
      return JSON.stringify(format(other)) !== before;
    });
}

describe('the mappers and the schema', () => {
  // Columns that reach no payload of these mappers, each for a reason. A new
  // column must reach the full payload or be named here.
  const KEPT_OUT: Record<Model, string[]> = {
    MediaItem: [
      // The row's own key and bookkeeping; the payload's id is built from
      // tmdbId and mediaType.
      'id', 'createdAt', 'updatedAt', 'tmdbSyncedAt',
      // Caches with routes of their own: posters, frames, recommendations,
      // where to watch.
      'postersJson', 'postersSyncedAt', 'backdropsJson', 'backdropsSyncedAt',
      'recommendationsJson', 'recommendationsSyncedAt', 'watchProvidersJson', 'watchProvidersSyncedAt',
    ],
    UserMedia: [
      // The row's own keys and bookkeeping; the payload names the title, not
      // the row.
      'id', 'userId', 'mediaItemId', 'updatedAt',
      // Nothing in the app reads it.
      'filePath',
    ],
  };

  it.each(['MediaItem', 'UserMedia'] as const)('every %s column reaches the full library payload or is named as kept out of it', (model) => {
    // For the catalogue columns, a row without a chosen poster: a chosen one
    // hides the catalogue poster.
    const row      = model === 'MediaItem' ? { ...FILLED_ROW, posterPathOverride: null } : FILLED_ROW;
    const reaching = columnsReaching(model, full, row);
    const keptOut  = columnsOf(model).map((column) => column.name).filter((name) => !reaching.includes(name));

    expect(keptOut.sort(), `${model} columns that reach no payload`).toEqual([...KEPT_OUT[model]].sort());
  });

  it('the slim payload is built from exactly the columns its select asks for', () => {
    const { mediaItem, ...own } = userMediaSlimSelect;

    expect(columnsReaching('MediaItem', slim, FILLED_ROW).sort()).toEqual(Object.keys(mediaItem.select).sort());
    expect(columnsReaching('UserMedia', slim, FILLED_ROW).sort()).toEqual(Object.keys(own).sort());
  });
});
