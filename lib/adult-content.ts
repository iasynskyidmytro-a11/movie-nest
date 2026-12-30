// What TMDb marks as adult: when a title, a person or a part of a franchise is
// hidden. The queries that write the condition themselves are named in the
// document below. The filter is always on. A hidden row stays in
// the database with everything that belongs to it, and is shown again when the
// mark is taken back. The rule in words: docs/project-context/DATABASE.md,
// "Adult content".
//
// The marks never go out in an answer of the API.

import { Prisma, type MediaItem, type Person } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { buildLibraryId } from '@/lib/library-id';
import type { MediaTypeKey } from '@/lib/media-item-service';

/**
 * TMDb marks the title as adult, so it is not taken into the catalogue, or it is
 * hidden there. The routes answer 404; a job skips the title and does not count
 * a failure.
 */
export class AdultTitleError extends Error {
  constructor(mediaType: string, tmdbId: number) {
    super(`${mediaType} ${tmdbId} is marked as adult`);
    this.name = 'AdultTitleError';
  }
}

// ─── The marks in an answer of TMDb ───────────────────────────────────────────

/** The mark for a write. Empty when the answer does not tell: that is no `false`, and what is stored stays. */
export function adultMark(answer: { adult?: unknown }): { adult?: boolean } {
  return typeof answer.adult === 'boolean' ? { adult: answer.adult } : {};
}

/** Whether the entry is marked. One without the field is not: an unknown mark hides nothing. */
export function isMarkedAdult(entry: { adult?: unknown } | null | undefined): boolean {
  return entry?.adult === true;
}

// ─── Titles ───────────────────────────────────────────────────────────────────

/** The titles that may be shown, as a condition on `MediaItem`. */
export const VISIBLE_TITLE = { adult: false } satisfies Prisma.MediaItemWhereInput;

type TitleEntry = { id?: number; media_type?: string; adult?: boolean };

/** The entries of an answer of TMDb, each with the mark of its row in the catalogue. */
async function withStoredMarks<T extends TitleEntry>(
  entries: T[],
  mediaType?: MediaTypeKey,
): Promise<Array<{ entry: T; stored: boolean | undefined }>> {
  const titles = entries.map((entry) => {
    const type = mediaType ?? entry.media_type;
    return typeof entry.id === 'number' && (type === 'movie' || type === 'tv')
      ? { entry, id: entry.id, type: type as MediaTypeKey }
      : { entry };
  });
  const inCatalogue = (['movie', 'tv'] as const).flatMap((type) => {
    const ids = new Set(titles.flatMap((title) => (title.type === type ? [title.id] : [])));
    return ids.size > 0 ? [{ mediaType: type, tmdbId: { in: [...ids] } }] : [];
  });
  const rows = inCatalogue.length === 0 ? [] : await prisma.mediaItem.findMany({
    where:  { OR: inCatalogue },
    select: { tmdbId: true, mediaType: true, adult: true },
  });
  const marks = new Map(rows.map((row) => [buildLibraryId(row.tmdbId, row.mediaType as MediaTypeKey), row.adult]));
  return titles.map((title) => ({
    entry:  title.entry,
    stored: title.type ? marks.get(buildLibraryId(title.id, title.type)) : undefined,
  }));
}

/**
 * The entries of a fresh list of TMDb whose title may be shown. A mark in the
 * answer hides the title although its row does not have it yet. A title that the
 * catalogue hides stays hidden until its row is refreshed, also when the answer
 * says `false`: opened, it would be a 404. `mediaType` is for a list that does
 * not name it.
 */
export async function dropAdultTitles<T extends TitleEntry>(entries: T[], mediaType?: MediaTypeKey): Promise<T[]> {
  return (await withStoredMarks(entries, mediaType))
    .filter(({ entry, stored }) => !stored && !isMarkedAdult(entry))
    .map(({ entry }) => entry);
}

/**
 * Whether one of the works in an answer of TMDb is an ordinary one. As with the
 * stored works (`HAS_ORDINARY_WORK`) the row of the title decides, and without
 * one the mark of the work.
 */
export async function includesOrdinaryWork(works: TitleEntry[]): Promise<boolean> {
  return (await withStoredMarks(works)).some(({ entry, stored }) => !(stored ?? isMarkedAdult(entry)));
}

// ─── Parts of a franchise ─────────────────────────────────────────────────────
// A part is hidden when its title is adult or deleted in TMDb. One without a row
// is visible, and released and announced parts count alike.

/** The titles that are no visible part, as a condition on `MediaItem`. Discovery lists leave the same ones out. */
export const ADULT_OR_DELETED = { OR: [{ adult: true }, { tmdbDeletedAt: { not: null } }] } satisfies Prisma.MediaItemWhereInput;

/** The same in raw SQL, on `MediaItem` as `m`. */
export const IS_HIDDEN_PART = Prisma.sql`(m.adult OR m."tmdbDeletedAt" IS NOT NULL)`;

/** The same for a row at hand. */
export function isHiddenPart(title: Pick<MediaItem, 'adult' | 'tmdbDeletedAt'>): boolean {
  return title.adult || title.tmdbDeletedAt != null;
}

/** Of these films, the ones that are no visible part. */
export async function findHiddenParts(tmdbIds: number[]): Promise<Set<number>> {
  if (tmdbIds.length === 0) return new Set();
  const rows = await prisma.mediaItem.findMany({
    where:  { mediaType: 'movie', tmdbId: { in: [...new Set(tmdbIds)] }, ...ADULT_OR_DELETED },
    select: { tmdbId: true },
  });
  return new Set(rows.map((row) => row.tmdbId));
}

/** The parts that may be shown. */
export async function dropHiddenParts<T extends { tmdbId: number }>(parts: T[]): Promise<T[]> {
  const hidden = await findHiddenParts(parts.map((part) => part.tmdbId));
  return parts.filter((part) => !hidden.has(part.tmdbId));
}

// ─── People ───────────────────────────────────────────────────────────────────
// TMDb also flags people who play in ordinary films. So a person is hidden only
// when they are flagged AND none of the stored works is an ordinary one.

// About a stored work the row of its title decides, and without one the mark of
// the work itself.
const HAS_ORDINARY_WORK = Prisma.sql`EXISTS (
    SELECT 1 FROM "PersonCredit" c
    WHERE c."personId" = p.id
      AND NOT COALESCE(
        (SELECT m.adult FROM "MediaItem" m
         WHERE m."tmdbId" = c."mediaId" AND m."mediaType" = c."mediaType"),
        c.adult))`;

/** The people who may be shown, in raw SQL on `Person` as `p`. */
export const PERSON_IS_VISIBLE = Prisma.sql`(p.adult = false OR ${HAS_ORDINARY_WORK})`;

/** Whether the stored person is hidden. */
export async function isPersonHidden(person: Pick<Person, 'id' | 'adult'>): Promise<boolean> {
  if (!person.adult) return false;
  const visible = await prisma.$queryRaw<unknown[]>`
    SELECT 1 FROM "Person" p WHERE p.id = ${person.id} AND ${PERSON_IS_VISIBLE}
  `;
  return visible.length === 0;
}

export type StoredPersonMark = Pick<Person, 'tmdbPersonId' | 'adult' | 'creditsSyncedAt' | 'popularity'> & {
  hasOrdinaryWork: boolean;
};

/** What the catalogue knows about these people, by the id of TMDb. */
export async function readPersonMarks(tmdbPersonIds: number[]): Promise<Map<number, StoredPersonMark>> {
  if (tmdbPersonIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<StoredPersonMark[]>`
    SELECT p."tmdbPersonId", p.adult, p."creditsSyncedAt", p.popularity, ${HAS_ORDINARY_WORK} AS "hasOrdinaryWork"
    FROM "Person" p
    WHERE p."tmdbPersonId" IN (${Prisma.join(tmdbPersonIds)})
  `;
  return new Map(rows.map((row) => [row.tmdbPersonId, row]));
}
