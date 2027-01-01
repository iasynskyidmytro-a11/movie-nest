import { dropHiddenParts, findHiddenParts, isMarkedAdult } from '@/lib/adult-content';
import { errorKind } from '@/lib/error-kind';
import { countCacheRead } from '@/lib/monitoring';
import { prisma } from '@/lib/prisma';
import { getCollection, TmdbHttpError } from '@/lib/tmdb';
import {
  assertAnswerIsFor,
  assertHasName,
  hasVotes,
  isImagePathOrNone,
  isUnreadableAnswer,
  readList,
  UnreadableTmdbAnswerError,
} from '@/lib/tmdb-answer';
import type { BeforeTmdb } from '@/lib/tmdb-request-limit';
import { transformPosters, type SlimPoster } from '@/lib/slim-posters';
import { Prisma, type MovieCollection } from '@prisma/client';
import type { TmdbCollection, TmdbCollectionPart } from '@/types/tmdb';

// Slim part shape stored in `MovieCollection.partsJson` (design:
// docs/project-context/DATABASE.md, "`MovieCollection` and `UserMovieCollection`").
export type MovieCollectionPart = {
  tmdbId:      number;
  title:       string;
  releaseDate: string | null;
  posterPath:  string | null;
  voteAverage: number | null;
};

// Collections grow a few times a year at most (a new sequel ships), so
// 30 days stays fresh without hammering TMDb.
export const COLLECTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// The form of a release date. It keeps the `<= today` string comparison safe from
// a stored value of another form, and is the first half of `isCalendarDate`.
const RELEASE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// True iff the part has a well-formed release date of today or earlier
// (server clock); null, future and malformed dates count as unreleased.
// Every reader that counts or shows parts (franchise visibility, totalParts,
// completion %, the films list) must go through this or the array variant.
export function isReleasedCollectionPart(
  part: Pick<MovieCollectionPart, 'releaseDate'>,
  now: Date = new Date(),
): boolean {
  const rd = part.releaseDate;
  if (!rd) return false;
  if (!RELEASE_DATE_RE.test(rd)) return false;
  // Both sides are ISO YYYY-MM-DD; lexicographic compare == chronological.
  // `now.toISOString()` yields UTC, fine for date-only comparison.
  const todayIso = now.toISOString().slice(0, 10);
  return rd <= todayIso;
}

// Whether the franchise has a part that may be shown, released or announced
// (lib/adult-content.ts). Without one a direct request answers 404; the lists
// ask for two released ones.
export async function hasVisiblePart(row: Pick<MovieCollection, 'partsJson'>): Promise<boolean> {
  return (await dropHiddenParts(row.partsJson as unknown as MovieCollectionPart[])).length > 0;
}

// Array helper — keeps every caller from writing the same .filter loop.
// Generic on `T` so callers carrying extra fields (e.g. libraryStatus)
// don't lose them.
export function getReleasedCollectionParts<T extends Pick<MovieCollectionPart, 'releaseDate'>>(
  parts: T[],
  now: Date = new Date(),
): T[] {
  return parts.filter((p) => isReleasedCollectionPart(p, now));
}

// The complement: parts still to come (future, missing or malformed date).
// /franchises lists them under "Coming" so they can go to Planned early, but
// they never count as franchise films - the >= 2 rule, progress and rating
// use released parts only. Order is partsJson's: by date, undated last.
export function getUpcomingCollectionParts<T extends Pick<MovieCollectionPart, 'releaseDate'>>(
  parts: T[],
  now: Date = new Date(),
): T[] {
  return parts.filter((p) => !isReleasedCollectionPart(p, now));
}

// Vote-weighted average: Σ(voteAverage × voteCount) / Σ(voteCount) over
// parts with usable vote data. Takes RAW TMDb parts because the slim
// partsJson shape drops voteCount.
//
// Returns null (sorted NULLS LAST by readers) when the array is empty or not
// an array, or no part has usable votes (no divide by zero). Never throws.
export function computeWeightedRating(rawParts: unknown): number | null {
  if (!Array.isArray(rawParts) || rawParts.length === 0) return null;
  let sumWeighted = 0;
  let sumVotes = 0;
  for (const p of rawParts) {
    if (!p || typeof p !== 'object') continue;
    const va = (p as { vote_average?: unknown }).vote_average;
    const vc = (p as { vote_count?: unknown }).vote_count;
    // `Number.isFinite` excludes NaN / ±Infinity (which `typeof === 'number'`
    // would let through). Defends the divide-by-zero / NaN-propagation path
    // against any malformed TMDb numeric value.
    if (!Number.isFinite(va) || !Number.isFinite(vc)) continue;
    if ((vc as number) <= 0) continue;
    sumWeighted += (va as number) * (vc as number);
    sumVotes += (vc as number);
  }
  if (sumVotes === 0) return null;
  const result = sumWeighted / sumVotes;
  // Final guard against a non-finite result from floating-point edge cases.
  return Number.isFinite(result) ? result : null;
}

export type MappedCollectionRow = {
  name:           string;
  overview:       string | null;
  posterPath:     string | null;
  backdropPath:   string | null;
  partsJson:      MovieCollectionPart[];
  weightedRating: number | null;
  totalVoteCount: number | null;
  // Slim posters in every language (the poster picker filters by chip),
  // sorted by `transformPosters` (voteAverage DESC, voteCount DESC), so [0]
  // is the community-top pick of the whole list.
  postersJson:    SlimPoster[];
};

// Sum of `vote_count` over RELEASED parts only, from RAW TMDb parts (the
// slim partsJson shape drops voteCount). Released-only is deliberate, while
// `weightedRating` covers all parts (see the comment of `totalVoteCount` in
// prisma/schema.prisma).
//
// Returns null when no part is released yet. Returns 0 (not null) when
// released parts have no usable votes: the franchise-score SQL then gives
// POWER(LOG(0+1),2) * wr = 0, so the row sorts last but before NULL scores.
export function computeTotalVoteCount(rawParts: unknown, now: Date = new Date()): number | null {
  if (!Array.isArray(rawParts) || rawParts.length === 0) return null;
  const todayIso = now.toISOString().slice(0, 10);
  let sum = 0;
  let anyReleased = false;
  for (const p of rawParts) {
    if (!p || typeof p !== 'object') continue;
    const releaseDate = (p as { release_date?: unknown }).release_date;
    if (typeof releaseDate !== 'string') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) continue;
    if (releaseDate > todayIso) continue;
    anyReleased = true;
    const vc = (p as { vote_count?: unknown }).vote_count;
    if (Number.isFinite(vc) && (vc as number) > 0) {
      sum += vc as number;
    }
  }
  return anyReleased ? sum : null;
}

// The community-top file_path from a TMDb /images list, for the row's
// default `posterPath`: vote_average, then vote_count (as transformPosters).
// Only English and language-neutral (`iso_639_1 === null`, the no-title
// variants) images qualify, so the default suits every audience; other
// languages stay pickable from `postersJson`. Falls back to `fallback`
// (TMDb's poster_path) when no such image exists or the list is missing.
function pickBestImage(images: unknown, fallback: string | null): string | null {
  if (!Array.isArray(images) || images.length === 0) return fallback;
  let bestPath: string | null = null;
  let bestVa = -Infinity;
  let bestVc = -Infinity;
  for (const img of images) {
    if (!img || typeof img !== 'object') continue;
    const fp = (img as { file_path?: unknown }).file_path;
    if (typeof fp !== 'string') continue;
    const lang = (img as { iso_639_1?: unknown }).iso_639_1;
    if (lang !== null && lang !== 'en') continue;
    const va = (img as { vote_average?: unknown }).vote_average;
    const vc = (img as { vote_count?: unknown }).vote_count;
    const vaN = Number.isFinite(va) ? (va as number) : 0;
    const vcN = Number.isFinite(vc) ? (vc as number) : 0;
    if (vaN > bestVa || (vaN === bestVa && vcN > bestVc)) {
      bestPath = fp;
      bestVa = vaN;
      bestVc = vcN;
    }
  }
  return bestPath ?? fallback;
}

const partName = (part: TmdbCollectionPart) => part.title ?? part.name;

type ReadablePart = TmdbCollectionPart & {
  id:           number;
  release_date: string;
  poster_path:  string | null;
  vote_average: number;
  vote_count:   number;
};

// Whether the day exists. The form alone lets "0000-00-00" and "2005-02-30" pass,
// and `Date` makes 2 March of the latter instead of refusing it.
function isCalendarDate(date: string): boolean {
  if (!RELEASE_DATE_RE.test(date)) return false;
  const day = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(date);
}

// An empty date is taken for a film without one. A part with no date field is not:
// read as such a film, it would take the date that is stored.
function isReadablePart(part: TmdbCollectionPart | null | undefined): part is ReadablePart {
  if (part == null || typeof part.id !== 'number' || !Number.isInteger(part.id) || part.id <= 0) return false;
  const name = partName(part);
  if (typeof name !== 'string' || name.trim() === '') return false;
  const date = part.release_date;
  if (typeof date !== 'string' || (date !== '' && !isCalendarDate(date))) return false;
  return isImagePathOrNone(part.poster_path) && hasVotes(part);
}

// Maps a raw TMDb /collection/{id} response to the `MovieCollection` row
// with a chronological parts list. Throws `UnreadableTmdbAnswerError` for an
// answer about another collection or without a name, and for one whose images
// or parts cannot be read in full: the row has one date for all of them, so it
// is written from a whole answer or not at all. Used only through
// `getCollectionWithRefresh` below.
async function mapTmdbToMovieCollectionRow(collectionId: number, tmdb: TmdbCollection): Promise<MappedCollectionRow> {
  assertAnswerIsFor('collection', collectionId, tmdb);
  assertHasName('collection', collectionId, tmdb.name);
  if (!isImagePathOrNone(tmdb.poster_path) || !isImagePathOrNone(tmdb.backdrop_path)) {
    throw new UnreadableTmdbAnswerError(`TMDb answer cannot be read: poster or backdrop of collection ${collectionId}`);
  }
  // Every language, for the poster picker.
  const posters: SlimPoster[] = transformPosters(`posters of collection ${collectionId}`, tmdb.images?.posters);
  // Hidden parts are dropped before the list, rating and vote count are
  // built: the ones that TMDb marks as adult here, and the ones whose title the
  // catalogue holds as adult or deleted, whatever this answer says about them.
  // A part without the `adult` field counts as not adult.
  const readable = readList(`parts of collection ${collectionId}`, tmdb.parts, isReadablePart);
  const hidden = await findHiddenParts(readable.map((p) => p.id));
  const rawParts = readable.filter((p) => !isMarkedAdult(p) && !hidden.has(p.id));
  const parts = rawParts.map((p): MovieCollectionPart => ({
    tmdbId:      p.id,
    title:       partName(p) as string,
    releaseDate: p.release_date || null,
    posterPath:  p.poster_path,
    voteAverage: p.vote_average,
  }));
  // Chronological order — natural watch order for a franchise. Missing
  // releaseDate sorts to the end so unreleased entries don't sit at the top.
  parts.sort((a, b) => {
    if (a.releaseDate && b.releaseDate) {
      return a.releaseDate.localeCompare(b.releaseDate);
    }
    if (!a.releaseDate && !b.releaseDate) return 0;
    return a.releaseDate ? -1 : 1;
  });
  // TMDb's default `poster_path` is often weaker than the best-voted image in
  // `images.posters` (appended to the /collection call, see lib/tmdb.ts), so
  // it is only the fallback. The backdrop stays TMDb's default.
  const bestPosterPath = pickBestImage(tmdb.images?.posters, tmdb.poster_path);
  return {
    name:           tmdb.name,
    overview:       typeof tmdb.overview === 'string' ? tmdb.overview : null,
    posterPath:     bestPosterPath,
    backdropPath:   tmdb.backdrop_path,
    partsJson:      parts,
    // Both from the RAW parts (slim partsJson drops voteCount): weightedRating
    // over all parts that are left, totalVoteCount over released parts only.
    weightedRating: computeWeightedRating(rawParts),
    totalVoteCount: computeTotalVoteCount(rawParts),
    postersJson:    posters,
  };
}

// Element-wise equality on partsJson. Both sides come from
// `mapTmdbToMovieCollectionRow`, so element order is deterministic;
// JSON.stringify would trip over key order after a Prisma round-trip.
function partsEqual(a: unknown, b: MovieCollectionPart[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    const ai = a[i] as Partial<MovieCollectionPart> | null | undefined;
    const bi = b[i];
    if (!ai || typeof ai !== 'object') return false;
    if (ai.tmdbId      !== bi.tmdbId)      return false;
    if (ai.title       !== bi.title)       return false;
    if (ai.releaseDate !== bi.releaseDate) return false;
    if (ai.posterPath  !== bi.posterPath)  return false;
    if (ai.voteAverage !== bi.voteAverage) return false;
  }
  return true;
}

// The same for postersJson: both sides come from `transformPosters`, so the
// order is deterministic (voteAverage DESC, voteCount DESC).
function postersEqual(a: unknown, b: SlimPoster[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    const ai = a[i] as Partial<SlimPoster> | null | undefined;
    const bi = b[i];
    if (!ai || typeof ai !== 'object') return false;
    if (ai.filePath    !== bi.filePath)    return false;
    if (ai.iso639_1    !== bi.iso639_1)    return false;
    if (ai.width       !== bi.width)       return false;
    if (ai.height      !== bi.height)      return false;
    if (ai.voteAverage !== bi.voteAverage) return false;
    if (ai.voteCount   !== bi.voteCount)   return false;
  }
  return true;
}

// The only writer of what a `MovieCollection` row holds. `mappedRow === null` soft-deletes:
// stamps `tmdbDeletedAt` and keeps the last-known body with its `syncedAt`.
// Otherwise upserts every field, bumps syncedAt and clears `tmdbDeletedAt`,
// so a 200 from TMDb undeletes the row.
async function persistMovieCollection(
  collectionId: number,
  mappedRow: MappedCollectionRow | null,
): Promise<MovieCollection> {
  if (mappedRow === null) {
    return prisma.movieCollection.update({
      where: { id: collectionId },
      data:  { tmdbDeletedAt: new Date() },
    });
  }
  return prisma.movieCollection.upsert({
    where: { id: collectionId },
    create: {
      id:             collectionId,
      name:           mappedRow.name,
      overview:       mappedRow.overview,
      posterPath:     mappedRow.posterPath,
      backdropPath:   mappedRow.backdropPath,
      partsJson:      mappedRow.partsJson as unknown as Prisma.InputJsonValue,
      weightedRating: mappedRow.weightedRating,
      totalVoteCount: mappedRow.totalVoteCount,
      postersJson:    mappedRow.postersJson as unknown as Prisma.InputJsonValue,
      tmdbDeletedAt:  null,
    },
    update: {
      name:           mappedRow.name,
      overview:       mappedRow.overview,
      posterPath:     mappedRow.posterPath,
      backdropPath:   mappedRow.backdropPath,
      partsJson:      mappedRow.partsJson as unknown as Prisma.InputJsonValue,
      weightedRating: mappedRow.weightedRating,
      totalVoteCount: mappedRow.totalVoteCount,
      postersJson:    mappedRow.postersJson as unknown as Prisma.InputJsonValue,
      syncedAt:       new Date(),
      tmdbDeletedAt:  null,
    },
  });
}

export type CollectionRefreshResult =
  | {
      kind:    'live';
      row:     MovieCollection;
      // 'kept': TMDb gave no answer or one that could not be read, or a request
      // limit did not let it be asked; nothing was written. The row is the stored
      // one with its old date, so the next read asks again.
      outcome: 'cached_fresh' | 'unchanged' | 'updated' | 'created' | 'kept';
    }
  | {
      kind:    'soft_deleted';
      row:     MovieCollection;
      outcome: 'cached_soft_deleted' | 'just_soft_deleted';
    }
  | { kind: 'not_found'; outcome: 'no_row_404' };

export interface GetCollectionWithRefreshOptions {
  // Bypass the TTL check: re-fetch TMDb even if the cached row is fresh. Used
  // by the backfill, by the posters route for a row whose postersJson was
  // never filled, and when a title stops or starts being a visible part
  // (lib/media-item-service.ts); the collection route and the lazy fetch don't.
  // These callers have to know that TMDb did not answer, so that is thrown also
  // when a row is stored.
  forceRefresh?:         boolean;
  // Return soft-deleted rows as `{ kind: 'soft_deleted' }`. The default
  // (false) collapses them into `{ kind: 'not_found' }`: the route answers
  // 404 for both.
  allowSoftDeleted?:     boolean;
  // Skip the write when the existing row equals the freshly mapped one:
  // syncedAt stays and `outcome: 'unchanged'` is returned. The backfill uses
  // it to detect drift; route and lazy-fetch leave it false, because a TTL
  // refresh must bump syncedAt or a stale row would re-fetch on every request.
  skipWriteIfUnchanged?: boolean;
  // The request limit of a route, asked only when TMDb is about to be asked
  // (lib/tmdb-request-limit.ts). Refused, a live row is returned as it is
  // ('kept'). Without one, and with `forceRefresh`, for which the stored row is
  // not enough, the refusal is thrown.
  beforeTmdb?:           BeforeTmdb;
}

// Makes the stored franchise stale, so that its next read asks TMDb. The date
// that the TTL counts from goes back to the edge of the TTL, never forward, so
// it does not claim a later answer than there was. Without a row nothing happens.
export async function expireCollection(collectionId: number): Promise<void> {
  const edge = new Date(Date.now() - COLLECTION_TTL_MS);
  await prisma.movieCollection.updateMany({
    where: { id: collectionId, tmdbDeletedAt: null, syncedAt: { gt: edge } },
    data:  { syncedAt: edge },
  });
  await prisma.movieCollection.updateMany({
    where: { id: collectionId, tmdbDeletedAt: { gt: edge } },
    data:  { tmdbDeletedAt: edge },
  });
}

// Returns a MovieCollection - fresh, soft-deleted or 404, whichever applies:
// cache lookup, TTL check, TMDb fetch, persist.
//
// When TMDb gives no answer (5xx, network, time limit), or one that is about
// something else, is not JSON or cannot be read in full, nothing is written: a
// live row is returned as it is ('kept'), a franchise without a row or a
// soft-deleted one throws. With `forceRefresh` no answer throws in any case, and
// so does a failure to read or write the row. The caller decides: the route
// answers 502, the lazy fetch in lib/media-item-service.ts logs and moves on, the
// backfill counts a failure ('kept' as well).
//
// Race-safe: the Postgres upsert (ON CONFLICT) makes two concurrent calls for
// one id converge on one row instead of a UNIQUE violation.
export async function getCollectionWithRefresh(
  collectionId: number,
  options: GetCollectionWithRefreshOptions = {},
): Promise<CollectionRefreshResult> {
  const {
    forceRefresh         = false,
    allowSoftDeleted     = false,
    skipWriteIfUnchanged = false,
    beforeTmdb,
  } = options;

  const existing = await prisma.movieCollection.findUnique({
    where: { id: collectionId },
  });

  // A soft-deleted row was last asked for at `tmdbDeletedAt`: the 404 leaves
  // `syncedAt` at the last full answer.
  const askedAt = existing?.tmdbDeletedAt ?? existing?.syncedAt;
  const isFresh = askedAt != null && Date.now() - askedAt.getTime() < COLLECTION_TTL_MS;

  // Cache-hit short-circuit: fresh + not forced. Soft-deleted rows pass
  // through here too (no point re-fetching a tombstone while it's fresh —
  // the next stale read will re-check TMDb and undelete on 200).
  if (!forceRefresh) countCacheRead('franchise', !existing ? 'missing' : isFresh ? 'stored' : 'expired');
  if (existing && isFresh && !forceRefresh) {
    if (existing.tmdbDeletedAt) {
      return allowSoftDeleted
        ? { kind: 'soft_deleted', row: existing, outcome: 'cached_soft_deleted' }
        : { kind: 'not_found', outcome: 'no_row_404' };
    }
    return { kind: 'live', row: existing, outcome: 'cached_fresh' };
  }

  try {
    await beforeTmdb?.();
  } catch (refusal) {
    if (existing && !existing.tmdbDeletedAt && !forceRefresh) {
      return { kind: 'live', row: existing, outcome: 'kept' };
    }
    throw refusal;
  }

  let mappedRow: MappedCollectionRow;
  try {
    const tmdb = await getCollection(collectionId);
    mappedRow = await mapTmdbToMovieCollectionRow(collectionId, tmdb);
  } catch (err) {
    if (err instanceof TmdbHttpError && err.status === 404) {
      if (existing) {
        // Was here, now gone from TMDb: soft-delete.
        const updated = await persistMovieCollection(collectionId, null);
        return allowSoftDeleted
          ? { kind: 'soft_deleted', row: updated, outcome: 'just_soft_deleted' }
          : { kind: 'not_found', outcome: 'no_row_404' };
      }
      // Brand-new id 404'd on first contact (e.g. MediaItem.collectionJson
      // points to a collection TMDb has since deleted). Don't write a
      // tombstone — pollutes the table with rows for ids no one ever
      // legitimately cached.
      return { kind: 'not_found', outcome: 'no_row_404' };
    }
    if (existing && !existing.tmdbDeletedAt && (!forceRefresh || isUnreadableAnswer(err))) {
      console.warn(
        `[movie-collection] no usable answer of TMDb for collection ${collectionId} (${errorKind(err)}) - keeping the stored franchise and its date`,
      );
      return { kind: 'live', row: existing, outcome: 'kept' };
    }
    throw err;
  }

  if (existing && skipWriteIfUnchanged) {
    const unchanged =
      existing.tmdbDeletedAt   === null              &&
      existing.name            === mappedRow.name    &&
      existing.overview        === mappedRow.overview &&
      existing.posterPath      === mappedRow.posterPath &&
      existing.backdropPath    === mappedRow.backdropPath &&
      existing.weightedRating  === mappedRow.weightedRating &&
      existing.totalVoteCount  === mappedRow.totalVoteCount &&
      partsEqual(existing.partsJson, mappedRow.partsJson) &&
      postersEqual(existing.postersJson, mappedRow.postersJson);
    if (unchanged) {
      return { kind: 'live', row: existing, outcome: 'unchanged' };
    }
  }

  const written = await persistMovieCollection(collectionId, mappedRow);
  return {
    kind:    'live',
    row:     written,
    outcome: existing ? 'updated' : 'created',
  };
}
