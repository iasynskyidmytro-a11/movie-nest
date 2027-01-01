import {
  adultMark,
  AdultTitleError,
  isHiddenPart,
  isMarkedAdult,
  VISIBLE_TITLE,
} from '@/lib/adult-content';
import { errorKind } from '@/lib/error-kind';
import { logError } from '@/lib/log-error';
import { countCacheRead } from '@/lib/monitoring';
import { prisma } from '@/lib/prisma';
import {
  getMovieDetails,
  getTVDetails,
  getMovieVideos,
  getTVVideos,
  readTrailer,
  searchMovieByTitle,
  searchTvByTitle,
  fetchMediaImages,
  fetchWatchProviders,
  fetchRecommendations,
  TmdbHttpError,
  type TrailerMeta,
} from '@/lib/tmdb';
import {
  assertAnswerIsFor,
  assertHasName,
  hasVotes,
  isImagePathOrNone,
  UnreadableTmdbAnswerError,
} from '@/lib/tmdb-answer';
import { buildPosterUrl } from '@/lib/tmdb-image';
import type { BeforeTmdb } from '@/lib/tmdb-request-limit';
import { addPosterFingerprints } from '@/lib/poster-fingerprint';
import {
  enrichmentFieldsForMovie,
  enrichmentFieldsForTV,
} from '@/lib/tmdb-enrichment';
import { buildLibraryId } from '@/lib/library-id';
import { joinPeopleNames } from '@/lib/people-names';
import { transformPosters, type SlimPoster } from '@/lib/slim-posters';
import { expireCollection, getCollectionWithRefresh } from '@/lib/movie-collection-service';
import { Prisma, type MediaItem } from '@prisma/client';
import type { CollectionJson } from '@/types/movie';
import type { SlimRecommendation } from '@/types/recommendations';
import type {
  TmdbBelongsToCollection,
  TmdbImages,
  TmdbList,
  TmdbListItem,
  TmdbMovieDetails,
  TmdbTVDetails,
  TmdbWatchProvidersResponse,
} from '@/types/tmdb';

export type MediaTypeKey = 'movie' | 'tv';

// TMDb returns the same person multiple times when they hold multiple roles
// (e.g., James Cameron as Director and again as Writer on Aliens), which
// otherwise leaks into MediaItem.director/writer/actors as "Cameron * ... * Cameron".
// Case-insensitive dedup, original ordering and capitalization preserved.
function uniqueNamesInOrder(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    const key = n.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

// Cap on cast persisted to MediaItem.actors and PersonCredit per title. TMDb
// sorts cast by billing order, so the first N are the most prominent. Every
// cast call site reads this constant.
export const MAX_CAST_PER_MEDIA = 10;

// Read side of MediaItem.collectionJson (see prisma/schema.prisma), used by
// `formatMediaItem` and `formatUserMedia`. Unlike the write side below, it
// returns null for a malformed value: a corrupted row should only hide the
// Franchise row, not crash MediaDetails.
export function parseCollectionJson(raw: unknown): CollectionJson | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'number') return null;
  if (typeof r.name !== 'string') return null;
  return {
    id:           r.id,
    name:         r.name,
    posterPath:   typeof r.posterPath === 'string' ? r.posterPath : null,
    backdropPath: typeof r.backdropPath === 'string' ? r.backdropPath : null,
  };
}

// Write side: TMDb's `belongs_to_collection` → the slim camelCase shape.
//   - `raw == null` (not in a collection, most movies) → `Prisma.JsonNull`,
//     the sentinel for SQL NULL in a `Json?` column (Prisma rejects JS null).
//   - malformed `id` / `name` → throws: both are stable in TMDb, so this is
//     upstream drift to surface, not flatten to NULL. Refreshes propagate
//     it; per-row backfill scripts log and continue.
//   - a missing or mistyped poster / backdrop path → null.
function pickCollection(
  raw: TmdbBelongsToCollection | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (raw == null) return Prisma.JsonNull;
  if (typeof raw !== 'object') {
    throw new Error(
      `belongs_to_collection has unexpected type "${typeof raw}", ` +
        `expected object or null`,
    );
  }
  if (typeof raw.id !== 'number') {
    throw new Error(
      `belongs_to_collection.id is "${typeof raw.id}", expected number`,
    );
  }
  if (typeof raw.name !== 'string') {
    throw new Error(
      `belongs_to_collection.name is "${typeof raw.name}", expected string`,
    );
  }
  return {
    id:           raw.id,
    name:         raw.name,
    posterPath:   typeof raw.poster_path === 'string' ? raw.poster_path : null,
    backdropPath: typeof raw.backdrop_path === 'string' ? raw.backdrop_path : null,
  };
}

// ─── MediaItem field mappers from TMDb detail responses ───────────────────────
// TMDb → MediaItem normalization for the add-to-library and preview flows.

// Neither answer names its media type, but a film's has a `title` and a
// series' a `name`, never both. Throws for details that are not those of
// `title` - neither a film's nor a series', of the other media type, of
// another id, without a name: a title's row must not be filled from them.
// Every write from details goes through here.
export function isTVDetails(
  details: TmdbMovieDetails | TmdbTVDetails,
  { tmdbId, mediaType }: { tmdbId: number; mediaType: string },
): details is TmdbTVDetails {
  const answer: { title?: unknown; name?: unknown } | null = details;
  const isFilm   = typeof answer?.title === 'string' && answer.name === undefined;
  const isSeries = typeof answer?.name === 'string' && answer.title === undefined;
  if (!isFilm && !isSeries) {
    throw new Error(`TMDb details of neither a film nor a series given for a title of type "${mediaType}"`);
  }
  if (mediaType !== (isSeries ? 'tv' : 'movie')) {
    throw new Error(`TMDb details of ${isSeries ? 'a series' : 'a film'} given for a title of type "${mediaType}" (TMDb id ${details.id})`);
  }
  assertAnswerIsFor(mediaType, tmdbId, details);
  assertHasName(mediaType, tmdbId, isSeries ? answer.name : answer.title);
  return isSeries;
}

// The mark `adult` of a title, its two images, its rating with the number of
// votes, and the date that says the details were read in full. What the answer
// does not tell is left out, and the date with it: an update then keeps what is
// stored, and a new row is still to be synced.
function markImagesAndVotes(d: TmdbMovieDetails | TmdbTVDetails) {
  const told = {
    ...adultMark(d),
    ...(isImagePathOrNone(d.poster_path)   && { posterPath:   d.poster_path }),
    ...(isImagePathOrNone(d.backdrop_path) && { backdropPath: d.backdrop_path }),
    ...(hasVotes(d) && { tmdbRating: d.vote_average, tmdbVoteCount: d.vote_count }),
  };
  const inFull = 'adult' in told && 'posterPath' in told && 'backdropPath' in told && 'tmdbRating' in told;
  return { ...told, ...(inFull && { tmdbSyncedAt: new Date() }) };
}

function mediaItemFromMovieDetails(d: TmdbMovieDetails) {
  const directorNames = d.credits?.crew?.filter((c) => c.job === 'Director').map((c) => c.name) ?? [];
  const writerNames   = d.credits?.crew?.filter((c) => ['Writer', 'Screenplay', 'Story'].includes(c.job)).map((c) => c.name) ?? [];
  const actorNames    = d.credits?.cast?.slice(0, MAX_CAST_PER_MEDIA).map((c) => c.name) ?? [];
  return {
    tmdbId:           d.id,
    imdbId:           d.external_ids?.imdb_id ?? null,
    mediaType:        'movie',
    title:            d.title,
    originalTitle:    d.original_title ?? null,
    overview:         d.overview ?? null,
    releaseDate:      d.release_date ?? null,
    runtime:          d.runtime ? `${d.runtime} min` : null,
    genre:            d.genres?.map((g) => g.name).join(', ') || null,
    director:         joinPeopleNames(uniqueNamesInOrder(directorNames)) || null,
    writer:           joinPeopleNames(uniqueNamesInOrder(writerNames)) || null,
    actors:           joinPeopleNames(uniqueNamesInOrder(actorNames)) || null,
    country:          d.production_countries?.map((c) => c.name).join(', ') || null,
    originalLanguage: d.original_language ?? null,
    collectionJson:   pickCollection(d.belongs_to_collection),
    ...markImagesAndVotes(d),
    ...enrichmentFieldsForMovie(d),
  };
}

function mediaItemFromTVDetails(d: TmdbTVDetails) {
  return {
    tmdbId:           d.id,
    imdbId:           d.external_ids?.imdb_id ?? null,
    mediaType:        'tv',
    title:            d.name,
    originalTitle:    d.original_name ?? null,
    overview:         d.overview ?? null,
    releaseDate:      d.first_air_date ?? null,
    runtime:          d.episode_run_time?.[0] ? `${d.episode_run_time[0]} min` : null,
    genre:            d.genres?.map((g) => g.name).join(', ') || null,
    director:         joinPeopleNames(uniqueNamesInOrder(
      (d.created_by ?? [])
        .map((c) => c?.name)
        .filter((n) => typeof n === 'string' && n.length > 0),
    )) || null,
    writer:           null,
    actors:           joinPeopleNames(uniqueNamesInOrder(d.aggregate_credits?.cast?.slice(0, MAX_CAST_PER_MEDIA).map((c) => c.name) ?? [])) || null,
    country:          d.production_countries?.map((c) => c.name).join(', ') || null,
    originalLanguage: d.original_language ?? null,
    ...markImagesAndVotes(d),
    ...enrichmentFieldsForTV(d),
  };
}

// The row, unless the title is hidden: to who asks for it, it is not there.
function visibleRow(row: MediaItem): MediaItem {
  if (row.adult) throw new AdultTitleError(row.mediaType, row.tmdbId);
  return row;
}

// Returns a MediaItem for (tmdbId, mediaType) — DB cache hit or TMDb fallback.
// Strictly does NOT touch UserMedia. The cache-hit short-circuit avoids one
// TMDb round-trip per duplicate request. Of concurrent callers for a title the
// catalog does not hold yet, one writes the row and every one gets it.
//
// Throws `AdultTitleError` for a title that TMDb marks as adult, and creates
// nothing for it: no row, no people, no franchise.
//
// `beforeTmdb` (here and in the functions below) is the request limit of a route,
// asked only when the database has no answer (lib/tmdb-request-limit.ts). Scripts
// pass none. What it throws is passed on, unless a function says otherwise.
export async function getOrCreateMediaItem(
  tmdbId: number,
  mediaType: MediaTypeKey,
  beforeTmdb?: BeforeTmdb,
): Promise<MediaItem> {
  const cached = await prisma.mediaItem.findUnique({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
  });
  countCacheRead('title', cached ? 'stored' : 'missing');
  if (cached) return visibleRow(cached);

  await beforeTmdb?.();
  const isTV = mediaType === 'tv';
  const [details, videos] = await Promise.all([
    isTV ? getTVDetails(tmdbId) : getMovieDetails(tmdbId),
    isTV ? getTVVideos(tmdbId)  : getMovieVideos(tmdbId),
  ]);
  const fromDetails = isTVDetails(details, { tmdbId, mediaType }) ? mediaItemFromTVDetails(details) : mediaItemFromMovieDetails(details);
  if (isMarkedAdult(details)) {
    await markStoredWorks(tmdbId, mediaType);
    throw new AdultTitleError(mediaType, tmdbId);
  }
  const trailer = readTrailer(tmdbId, videos);
  const data = {
    ...fromDetails,
    ...trailer,
    // The trailer is not known: the row was not read in full, so it has no date.
    ...(trailer === undefined && { tmdbSyncedAt: null }),
  };

  // INSERT ... ON CONFLICT DO NOTHING. Not an upsert: Prisma runs one with an
  // empty `update` as a SELECT and then an INSERT, and of two callers at the
  // same moment one fails with a unique violation.
  const inserted = await prisma.mediaItem.createManyAndReturn({ data: [data], skipDuplicates: true });
  if (inserted.length === 0) {
    // Another caller wrote the row first; the franchise and the people are its work too.
    return visibleRow(await prisma.mediaItem.findUniqueOrThrow({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
    }));
  }
  const [mediaItem] = inserted;
  if (!('adult' in data)) {
    console.warn(`[getOrCreateMediaItem] TMDb does not say whether ${mediaType}/${tmdbId} is adult - stored as not adult`);
  }

  // Fetch the franchise's MovieCollection in the background, so the film's
  // franchise appears on /franchises without a manual step. Fire-and-forget:
  // it must never block POST /api/movies. Runs only on a cache miss and only
  // for a movie with a collection ref. `'collectionJson' in data` narrows to
  // the movie variant; parseCollectionJson handles the Prisma.JsonNull
  // sentinel and malformed payloads.
  if ('collectionJson' in data) {
    const parsedCollection = parseCollectionJson(data.collectionJson);
    if (parsedCollection) {
      const collectionId = parsedCollection.id;
      // Default options: the TTL check spares a TMDb call when another caller
      // already cached the row. The result is not needed.
      void getCollectionWithRefresh(collectionId).catch((err: unknown) => {
        logError(`Background MovieCollection fetch failed for ${collectionId}`, err, 'Background MovieCollection fetch failed');
      });
    }
  }

  // Best-effort enrichment of the shared people catalog from the same TMDb
  // payload we already fetched. Cache-hit branch above skips this entirely,
  // so steady-state cost is zero. The helper never throws — see its impl.
  await syncPeopleCreditsForMediaItem(mediaItem, details);

  return mediaItem;
}

// A refused title has no row that could hide it in the filmographies: there the
// mark of the work decides. Failing to write it changes nothing about the
// refusal, so it is only logged.
async function markStoredWorks(tmdbId: number, mediaType: MediaTypeKey): Promise<void> {
  try {
    await prisma.personCredit.updateMany({
      where: { mediaId: tmdbId, mediaType, adult: false },
      data:  { adult: true },
    });
  } catch (err) {
    logError(`Stored works on ${mediaType}/${tmdbId} not marked as adult`, err, 'Stored works on a title not marked as adult');
  }
}

// What follows when a row was written with another `adult` or `tmdbDeletedAt`
// than before. A title that stops or starts being a visible part of its
// franchise changes the rating and the votes of the franchise, which only
// TMDb's answer can give: the stored parts hold no number of votes. Call it
// after the write, or the franchise is worked out with the old state. A failure
// is logged:
//   - a part that is hidden now is left out on reading, and the rating follows
//     with the next refresh of the franchise;
//   - a part that is visible again may be missing in the stored list. So the
//     franchise is made stale before it is asked: until TMDb has answered, every
//     opening asks again.
async function afterVisibilityWrite(
  before: MediaItem,
  after: { adult?: boolean; tmdbDeletedAt?: Date | null; collectionJson?: unknown },
): Promise<void> {
  const now = { adult: after.adult ?? before.adult, tmdbDeletedAt: after.tmdbDeletedAt === undefined ? before.tmdbDeletedAt : after.tmdbDeletedAt };
  if (now.adult && !before.adult) {
    console.warn(`[media-item] TMDb marks ${before.mediaType}/${before.tmdbId} as adult - hidden from now on`);
  }
  if (isHiddenPart(now) === isHiddenPart(before)) return;
  const collectionId = (parseCollectionJson(after.collectionJson) ?? parseCollectionJson(before.collectionJson))?.id;
  if (collectionId === undefined) return;
  try {
    if (!isHiddenPart(now)) await expireCollection(collectionId);
    await getCollectionWithRefresh(collectionId, { forceRefresh: true });
  } catch (err) {
    logError(`Refresh of franchise ${collectionId} failed`, err, 'Refresh of a franchise failed');
  }
}

// Backfill for maintenance scripts: fills technical fields of an EXISTING
// MediaItem only where they are NULL (revenue, budget, runtime, tmdbRating,
// tmdbVoteCount, the six trailer fields as one block); never overwrites
// user-visible content. The rating and the votes are filled together, where
// both are NULL and the answer tells both; half a pair is left to a refresh.
// The mark `adult` is no field to fill: it follows the answer in both directions.
//   - 'not_found': no row (caller falls back to getOrCreateMediaItem);
//   - 'skipped': nothing to change, no write;
//   - 'updated': patched.
// Never moves tmdbSyncedAt: the fields that were not empty keep their old
// values, and that date says that the whole row was read.
// Never touches UserMedia or people credits (those come from
// getOrCreateMediaItem's miss branch and the /people import).
export async function enrichExistingMediaItem(
  tmdbId: number,
  mediaType: MediaTypeKey,
): Promise<'updated' | 'skipped' | 'not_found'> {
  const existing = await prisma.mediaItem.findUnique({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
  });
  if (!existing) return 'not_found';

  const isTV = mediaType === 'tv';
  // Only fetch /videos when the row currently lacks a trailer — saves one
  // TMDb call per already-trailered row in a backfill sweep.
  const needTrailer = existing.trailerKey == null;
  const [details, videos] = await Promise.all([
    isTV ? getTVDetails(tmdbId) : getMovieDetails(tmdbId),
    needTrailer ? (isTV ? getTVVideos(tmdbId) : getMovieVideos(tmdbId)) : null,
  ]);

  const patch: Prisma.MediaItemUpdateInput = {};

  // BigInt revenue/budget. Mirrors enrichmentFieldsForMovie: skip 0/missing
  // so a row stays "fillable later" if TMDb backfills the data.
  if (!isTVDetails(details, existing)) {
    if (existing.revenue == null && typeof details.revenue === 'number' && details.revenue > 0) {
      patch.revenue = BigInt(details.revenue);
    }
    if (existing.budget == null && typeof details.budget === 'number' && details.budget > 0) {
      patch.budget = BigInt(details.budget);
    }
  }

  // Runtime: movies expose `runtime` (minutes), TV exposes episode_run_time[].
  // Stored as the same `${n} min` string used elsewhere so list/details UI
  // doesn't need a parallel parser.
  if (existing.runtime == null) {
    const minutes = isTVDetails(details, existing) ? details.episode_run_time?.[0] : details.runtime;
    if (typeof minutes === 'number' && minutes > 0) {
      patch.runtime = `${minutes} min`;
    }
  }

  const { adult } = adultMark(details);
  if (adult !== undefined && adult !== existing.adult) patch.adult = adult;

  if (existing.tmdbRating == null && existing.tmdbVoteCount == null && hasVotes(details)) {
    patch.tmdbRating    = details.vote_average;
    patch.tmdbVoteCount = details.vote_count;
  }

  // Trailer: filled atomically — all six fields together when a candidate is
  // found. videos will be null when needTrailer was false, so this branch is
  // a no-op for already-trailered rows.
  if (needTrailer && videos != null) {
    const trailer = readTrailer(tmdbId, videos);
    if (trailer) {
      patch.trailerSite        = trailer.trailerSite;
      patch.trailerKey         = trailer.trailerKey;
      patch.trailerType        = trailer.trailerType;
      patch.trailerName        = trailer.trailerName;
      patch.trailerOfficial    = trailer.trailerOfficial;
      patch.trailerPublishedAt = trailer.trailerPublishedAt;
    }
  }

  if (Object.keys(patch).length === 0) return 'skipped';

  await prisma.mediaItem.update({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
    data:  patch,
  });
  await afterVisibilityWrite(existing, { adult });

  return 'updated';
}

// ─── When TMDb does not answer ────────────────────────────────────────────────
// The rule of the four extras of a title below, once their time limit has passed.
// A 404 is an answer: there is nothing. Any other failure - no connection, no
// answer in time, 5xx, an answer that cannot be read - says nothing about the
// title: what was read before, an empty list too, is returned, and neither it nor
// its date is written, so the next read asks again. With nothing stored the
// failure is thrown.
function isNotFound(err: unknown): boolean {
  return err instanceof TmdbHttpError && err.status === 404;
}

// A list of images for a route that lets the browser keep its answer.
// `outOfDate`: a stored list past its time limit, because TMDb was not asked or
// did not answer. The browser must not keep that one.
export type StoredImages = { images: SlimPoster[]; outOfDate: boolean };

// ─── Posters cache helpers ────────────────────────────────────────────────────
// TTL: TMDb's API terms (§1.C) forbid caching their data for more than 6
// months; posters expire at 150 days to leave a month of margin. A read after
// that asks TMDb again and overwrites; the stored list stays in use only while
// TMDb gives no usable answer.
const POSTERS_TTL_MS = 150 * 24 * 60 * 60 * 1000;

// One list out of the answer about a title's images. Throws
// `UnreadableTmdbAnswerError` when it does not tell: it is about another title,
// or the list is missing or holds an image without a file.
function readImages(
  images: TmdbImages | null | undefined,
  list: 'posters' | 'backdrops',
  tmdbId: number,
  mediaType: MediaTypeKey,
): SlimPoster[] {
  const what = `${list} of ${mediaType} ${tmdbId}`;
  if (images?.id !== tmdbId) throw new UnreadableTmdbAnswerError(`TMDb answer cannot be read: ${what}`);
  return transformPosters(what, images[list]);
}

// DB-first posters loader for the picker route. A row synced within
// POSTERS_TTL_MS is served from the cache; otherwise TMDb is asked and the
// list written back if the MediaItem row exists (with no row, e.g. a curl
// probe, nothing is stored: the picker never creates catalog rows).
//   - Always returns the slim list (possibly empty).
//   - A TMDb 404 is cached as an empty list, so a title TMDb dropped costs no
//     TMDb call on later opens.
//   - Other TMDb errors: "When TMDb does not answer" above.
//   - Refused by `beforeTmdb`, it throws also when a list is stored.
//   - The TTL backs up TMDb's 6-month cache limit for titles the refresh job
//     (`refreshMediaItem`) has not touched.
export async function getPostersForMediaItem(
  tmdbId: number,
  mediaType: MediaTypeKey,
  beforeTmdb?: BeforeTmdb,
): Promise<StoredImages> {
  const existing = await prisma.mediaItem.findUnique({
    where:  { tmdbId_mediaType: { tmdbId, mediaType } },
    select: { postersJson: true, postersSyncedAt: true },
  });

  if (existing?.postersSyncedAt && existing.postersJson != null) {
    const ageMs = Date.now() - existing.postersSyncedAt.getTime();
    countCacheRead('posters', ageMs < POSTERS_TTL_MS ? 'stored' : 'expired');
    if (ageMs < POSTERS_TTL_MS) {
      if (!Array.isArray(existing.postersJson)) return { images: existing.postersJson as unknown as SlimPoster[], outOfDate: false };
      const { posters, added } = await addPosterFingerprints(existing.postersJson as unknown as SlimPoster[]);
      if (added > 0) {
        // Only fingerprints are new: postersSyncedAt stays, so the TTL still
        // counts from the TMDb fetch. A failed write only means the work is
        // repeated on the next open, so it is logged, not thrown.
        try {
          await prisma.mediaItem.update({
            where: { tmdbId_mediaType: { tmdbId, mediaType } },
            data:  { postersJson: posters as unknown as Prisma.InputJsonValue },
          });
        } catch (err) {
          console.warn(`[posters] fingerprints not stored for ${mediaType}/${tmdbId}: ${errorKind(err)}`);
        }
      }
      return { images: posters, outOfDate: false };
    }
  } else {
    countCacheRead('posters', 'missing');
  }

  await beforeTmdb?.();
  let posters: SlimPoster[];
  try {
    const data = await fetchMediaImages(tmdbId, mediaType);
    posters = readImages(data, 'posters', tmdbId, mediaType);
  } catch (err) {
    if (!isNotFound(err)) {
      if (!existing?.postersSyncedAt || !Array.isArray(existing.postersJson)) throw err;
      console.warn(`[posters] no usable answer of TMDb for ${mediaType}/${tmdbId} (${errorKind(err)}) - serving what is stored`);
      countCacheRead('posters', 'old_served');
      return { images: existing.postersJson as unknown as SlimPoster[], outOfDate: true };
    }
    posters = [];
  }

  if (existing) {
    // Fingerprints of the stale list carry over (a TMDb file never changes
    // under its path); the new posters get theirs before the write.
    posters = carryPosterFingerprints(posters, existing.postersJson);
    posters = (await addPosterFingerprints(posters)).posters;
    await prisma.mediaItem.update({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
      data:  {
        postersJson:     posters as unknown as Prisma.InputJsonValue,
        postersSyncedAt: new Date(),
      },
    });
  }

  return { images: posters, outOfDate: false };
}

// The fingerprints of `previous` (a stored postersJson) copied onto the same
// files in `fresh`, matched by file path.
function carryPosterFingerprints(fresh: SlimPoster[], previous: unknown): SlimPoster[] {
  if (!Array.isArray(previous)) return fresh;
  const byPath = new Map<string, SlimPoster>();
  for (const p of previous as SlimPoster[]) {
    if (p && typeof p.filePath === 'string' && p.hash && p.rgb) byPath.set(p.filePath, p);
  }
  return fresh.map((p) => {
    const old = byPath.get(p.filePath);
    return old ? { ...p, hash: old.hash, rgb: old.rgb } : p;
  });
}

// ─── Frames (backdrops) cache ─────────────────────────────────────────────────
// A title's frames - backdrops without a language (one with a language has
// text over the picture) - for leafing through behind the details pane. Same
// TMDb call, slim shape, 150-day TTL, lazy fill and fingerprints (from w300
// thumbnails) as the posters; stored in MediaItem.backdropsJson.
// `refreshMediaItem` leaves them alone: the TTL keeps them fresh.
const BACKDROPS_TTL_MS = POSTERS_TTL_MS;

// Refused by `beforeTmdb`, it returns a stored list, as when TMDb does not answer.
export async function getBackdropsForMediaItem(
  tmdbId: number,
  mediaType: MediaTypeKey,
  beforeTmdb?: BeforeTmdb,
): Promise<StoredImages> {
  const existing = await prisma.mediaItem.findUnique({
    where:  { tmdbId_mediaType: { tmdbId, mediaType } },
    select: { backdropsJson: true, backdropsSyncedAt: true },
  });

  if (existing?.backdropsSyncedAt && Array.isArray(existing.backdropsJson)) {
    const ageMs = Date.now() - existing.backdropsSyncedAt.getTime();
    countCacheRead('backdrops', ageMs < BACKDROPS_TTL_MS ? 'stored' : 'expired');
    if (ageMs < BACKDROPS_TTL_MS) {
      const { posters: frames, added } = await addPosterFingerprints(existing.backdropsJson as unknown as SlimPoster[], 'w300');
      if (added > 0) {
        // As for posters: only fingerprints are new, so the TTL keeps
        // counting from the TMDb fetch, and a failed write is only logged.
        try {
          await prisma.mediaItem.update({
            where: { tmdbId_mediaType: { tmdbId, mediaType } },
            data:  { backdropsJson: frames as unknown as Prisma.InputJsonValue },
          });
        } catch (err) {
          console.warn(`[backdrops] fingerprints not stored for ${mediaType}/${tmdbId}: ${errorKind(err)}`);
        }
      }
      return { images: frames, outOfDate: false };
    }
  } else {
    countCacheRead('backdrops', 'missing');
  }

  try {
    await beforeTmdb?.();
  } catch (refusal) {
    if (existing?.backdropsSyncedAt && Array.isArray(existing.backdropsJson)) {
      countCacheRead('backdrops', 'old_served');
      return { images: existing.backdropsJson as unknown as SlimPoster[], outOfDate: true };
    }
    throw refusal;
  }

  let frames: SlimPoster[];
  try {
    const data = await fetchMediaImages(tmdbId, mediaType);
    frames = readImages(data, 'backdrops', tmdbId, mediaType).filter((f) => f.iso639_1 === null);
  } catch (err) {
    if (!isNotFound(err)) {
      if (!existing?.backdropsSyncedAt || !Array.isArray(existing.backdropsJson)) throw err;
      console.warn(`[backdrops] no usable answer of TMDb for ${mediaType}/${tmdbId} (${errorKind(err)}) - serving what is stored`);
      countCacheRead('backdrops', 'old_served');
      return { images: existing.backdropsJson as unknown as SlimPoster[], outOfDate: true };
    }
    frames = [];
  }

  if (existing) {
    frames = carryPosterFingerprints(frames, existing.backdropsJson);
    frames = (await addPosterFingerprints(frames, 'w300')).posters;
    await prisma.mediaItem.update({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
      data:  {
        backdropsJson:     frames as unknown as Prisma.InputJsonValue,
        backdropsSyncedAt: new Date(),
      },
    });
  }

  return { images: frames, outOfDate: false };
}

// ─── Recommendations cache helpers ────────────────────────────────────────────
// TMDb's /{movie|tv}/{id}/recommendations, behind the "More like this"
// deep-dive. Cached on the MediaItem row and filled lazily on first open: of
// tens of thousands of catalog titles only a few are ever opened, so an eager
// fill would store and fetch data nobody reads (docs/project-context/DATABASE.md, "Cache TTL policy").
// TTL: 30 days; TMDb's engine drifts slowly, and this is far under the
// 6-month cache limit.
const RECOMMENDATIONS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Projects TMDb's `results` to the slim persisted shape. Throws
// `UnreadableTmdbAnswerError` when there is no array; an empty one is an answer.
// The array can hold malformed entries, so every field is checked and bad
// entries are dropped instead of reaching the JSON column as `undefined`, and
// adult titles with them.
// ORDER IS PRESERVED: TMDb's ranking is the whole value of the endpoint.
export function transformRecommendations(
  raw: TmdbList<TmdbListItem>,
  sourceMediaType: MediaTypeKey,
): SlimRecommendation[] {
  if (!Array.isArray(raw?.results)) throw new UnreadableTmdbAnswerError('TMDb answer cannot be read: recommendations');
  const out: SlimRecommendation[] = [];
  for (const r of raw.results) {
    if (typeof r?.id !== 'number' || isMarkedAdult(r)) continue;
    // Movies carry `title`, TV carries `name`. A row with neither is unusable
    // as a card, so it is dropped instead of rendering as an empty tile.
    const title = typeof r.title === 'string' && r.title.length > 0
      ? r.title
      : typeof r.name === 'string' && r.name.length > 0
        ? r.name
        : null;
    if (title == null) continue;
    // Trust the per-item media_type when TMDb sends it; fall back to the
    // source title's type (a /movie/… feed returns movies, a /tv/… feed TV).
    const mediaType: MediaTypeKey =
      r.media_type === 'movie' || r.media_type === 'tv' ? r.media_type : sourceMediaType;
    out.push({
      tmdbId:      r.id,
      mediaType,
      title,
      releaseDate:
        typeof r.release_date === 'string' ? r.release_date
        : typeof r.first_air_date === 'string' ? r.first_air_date
        : null,
      posterPath:  typeof r.poster_path  === 'string' ? r.poster_path  : null,
      voteAverage: typeof r.vote_average === 'number' ? r.vote_average : null,
      voteCount:   typeof r.vote_count   === 'number' ? r.vote_count   : null,
    });
  }
  return out;
}

// Cache-first read of a title's recommendations, with the contract of
// `getPostersForMediaItem`:
//   - always returns the slim list (possibly empty), and whether it is out of date;
//   - a TMDb 404 is cached as an empty list;
//   - other TMDb errors: "When TMDb does not answer" above;
//   - writes back only when a MediaItem row exists;
//   - a read past RECOMMENDATIONS_TTL_MS re-fetches and overwrites.
export async function getRecommendationsForMediaItem(
  tmdbId: number,
  mediaType: MediaTypeKey,
): Promise<{ recommendations: SlimRecommendation[]; outOfDate: boolean }> {
  const existing = await prisma.mediaItem.findUnique({
    where:  { tmdbId_mediaType: { tmdbId, mediaType } },
    select: { recommendationsJson: true, recommendationsSyncedAt: true },
  });

  if (existing?.recommendationsSyncedAt && existing.recommendationsJson != null) {
    const ageMs = Date.now() - existing.recommendationsSyncedAt.getTime();
    countCacheRead('recommendations', ageMs < RECOMMENDATIONS_TTL_MS ? 'stored' : 'expired');
    if (ageMs < RECOMMENDATIONS_TTL_MS) {
      return { recommendations: existing.recommendationsJson as unknown as SlimRecommendation[], outOfDate: false };
    }
  } else {
    countCacheRead('recommendations', 'missing');
  }

  let recommendations: SlimRecommendation[];
  try {
    const data = await fetchRecommendations(tmdbId, mediaType);
    recommendations = transformRecommendations(data, mediaType);
  } catch (err) {
    if (!isNotFound(err)) {
      if (!existing?.recommendationsSyncedAt || existing.recommendationsJson == null) throw err;
      console.warn(`[recommendations] no usable answer of TMDb for ${mediaType}/${tmdbId} (${errorKind(err)}) - serving what is stored`);
      return { recommendations: existing.recommendationsJson as unknown as SlimRecommendation[], outOfDate: true };
    }
    recommendations = [];
  }

  if (existing) {
    await prisma.mediaItem.update({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
      data:  {
        recommendationsJson:     recommendations as unknown as Prisma.InputJsonValue,
        recommendationsSyncedAt: new Date(),
      },
    });
  }

  return { recommendations, outOfDate: false };
}

// ─── Watch providers cache helpers ────────────────────────────────────────────
// TMDb's /{movie|tv}/{id}/watch/providers (JustWatch data): availability per
// region, `{ id, results: { US?: RegionBlock, ... } }` with RegionBlock =
// { link, flatrate?, rent?, buy?, ads?: Provider[] }. The full multi-region
// payload (5-30KB) is stored so one cache row serves every user; the route
// slices it to the user's region.
// TTL: 7 days, since streaming licences rotate weekly.

const WATCH_PROVIDERS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// DB-first watch-providers loader, with the contract of `getPostersForMediaItem`:
//   - returns the full multi-region response (the route slices it);
//   - a TMDb 404 is cached as an empty `{ results: {} }`;
//   - other TMDb errors: "When TMDb does not answer" above;
//   - a stale row is re-fetched and overwritten;
//   - with no MediaItem row: a fresh fetch and no write;
//   - refused by `beforeTmdb`: a stored response with its old date.
export async function getWatchProvidersForMediaItem(
  tmdbId: number,
  mediaType: MediaTypeKey,
  beforeTmdb?: BeforeTmdb,
): Promise<TmdbWatchProvidersResponse> {
  const existing = await prisma.mediaItem.findUnique({
    where:  { tmdbId_mediaType: { tmdbId, mediaType } },
    select: { watchProvidersJson: true, watchProvidersSyncedAt: true },
  });

  if (existing?.watchProvidersSyncedAt && existing.watchProvidersJson != null) {
    const ageMs = Date.now() - existing.watchProvidersSyncedAt.getTime();
    countCacheRead('watch_providers', ageMs < WATCH_PROVIDERS_TTL_MS ? 'stored' : 'expired');
    if (ageMs < WATCH_PROVIDERS_TTL_MS) {
      return existing.watchProvidersJson as unknown as TmdbWatchProvidersResponse;
    }
  } else {
    countCacheRead('watch_providers', 'missing');
  }

  try {
    await beforeTmdb?.();
  } catch (refusal) {
    if (existing?.watchProvidersSyncedAt && existing.watchProvidersJson != null) {
      countCacheRead('watch_providers', 'old_served');
      return existing.watchProvidersJson as unknown as TmdbWatchProvidersResponse;
    }
    throw refusal;
  }

  let payload: TmdbWatchProvidersResponse;
  try {
    payload = await fetchWatchProviders(tmdbId, mediaType);
    // The regions, by their codes. An empty object is an answer: available nowhere.
    const regions: unknown = payload?.results;
    if (typeof regions !== 'object' || regions === null || Array.isArray(regions)) {
      throw new UnreadableTmdbAnswerError('TMDb answer cannot be read: watch providers');
    }
  } catch (err) {
    if (!isNotFound(err)) {
      if (!existing?.watchProvidersSyncedAt || existing.watchProvidersJson == null) throw err;
      console.warn(`[watch-providers] no usable answer of TMDb for ${mediaType}/${tmdbId} (${errorKind(err)}) - serving what is stored`);
      countCacheRead('watch_providers', 'old_served');
      return existing.watchProvidersJson as unknown as TmdbWatchProvidersResponse;
    }
    payload = { results: {} };
  }

  if (existing) {
    await prisma.mediaItem.update({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
      data:  {
        watchProvidersJson:     payload as unknown as Prisma.InputJsonValue,
        watchProvidersSyncedAt: new Date(),
      },
    });
  }

  return payload;
}

// ─── The four extras of a title ───────────────────────────────────────────────
// Posters, backdrops, watch providers and recommendations are answered for a
// title without a row as well. So its routes ask this first, or a direct request
// would get round the filter: true for a title that is hidden, or that TMDb marks
// as adult. No row is written. The check is not inside the four functions above,
// because the backfill of the posters serves hidden titles too.
//
// Throws when TMDb cannot tell (the route answers 502). A title that TMDb does
// not know is not adult: the four functions have their own answer for it.
export async function isTitleHidden(tmdbId: number, mediaType: MediaTypeKey, beforeTmdb?: BeforeTmdb): Promise<boolean> {
  const row = await prisma.mediaItem.findUnique({
    where:  { tmdbId_mediaType: { tmdbId, mediaType } },
    select: { adult: true },
  });
  if (row) return row.adult;

  await beforeTmdb?.();
  let details: TmdbMovieDetails | TmdbTVDetails;
  try {
    details = mediaType === 'tv' ? await getTVDetails(tmdbId) : await getMovieDetails(tmdbId);
  } catch (err) {
    if (err instanceof TmdbHttpError && err.status === 404) return false;
    throw err;
  }
  assertAnswerIsFor(mediaType, tmdbId, details);
  return isMarkedAdult(details);
}

// The trailer block of a title without a trailer.
const NO_TRAILER: Record<keyof TrailerMeta, null> = {
  trailerSite:        null,
  trailerKey:         null,
  trailerType:        null,
  trailerName:        null,
  trailerOfficial:    null,
  trailerPublishedAt: null,
};

// Re-fetches TMDb details, videos and posters for an existing MediaItem and
// overwrites every catalog field except `title`, so a refresh never shows a
// familiar title under a different localisation. Never touches UserMedia or
// `posterPathOverride`. Also re-syncs people credits (best-effort).
//   - 'not_found': no row (caller picks getOrCreateMediaItem);
//   - 'updated': fetched and patched; `tmdbSyncedAt` moves only when both the
//     details and the trailer were read. An image, the rating with its votes, or
//     the mark `adult` that the details do not tell stays as it is stored
//     (`markImagesAndVotes`). Also clears `tmdbDeletedAt`: a 200 from TMDb
//     proves the title is alive, so an earlier soft-delete is undone;
//   - 'deleted': TMDb answered 404 for the details (removed or merged
//     upstream). Sets `tmdbDeletedAt = now`; the row stays so UserMedia keys
//     hold, and discovery surfaces filter it out;
//   - when the title stops or starts being a visible part of its franchise, the
//     franchise is asked from TMDb anew (`afterVisibilityWrite`);
//   - throws on other TMDb errors: unlike enrichExistingMediaItem, a forced
//     refresh that cannot reach TMDb is a real failure the caller must see.
export async function refreshMediaItem(
  tmdbId: number,
  mediaType: MediaTypeKey,
): Promise<'updated' | 'not_found' | 'deleted'> {
  const existing = await prisma.mediaItem.findUnique({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
  });
  if (!existing) return 'not_found';

  // `details` is the CRITICAL call and the only soft-delete signal: a 404
  // here means the title is gone from TMDb. `videos` and `images` only
  // refresh trailer/posters; their failure must NOT block the details
  // refresh or trigger a soft-delete (a missing title fails `details` too).
  const isTV = mediaType === 'tv';
  let details: TmdbMovieDetails | TmdbTVDetails;
  try {
    details = isTV ? await getTVDetails(tmdbId) : await getMovieDetails(tmdbId);
  } catch (err) {
    if (!(err instanceof TmdbHttpError && err.status === 404)) throw err;
    const tmdbDeletedAt = new Date();
    await prisma.mediaItem.update({
      where: { tmdbId_mediaType: { tmdbId, mediaType } },
      data:  { tmdbDeletedAt },
    });
    await afterVisibilityWrite(existing, { tmdbDeletedAt });
    return 'deleted';
  }

  // Videos (trailer) - NON-CRITICAL, degrades on ANY error (e.g. a CDN serving
  // JSONP instead of JSON makes res.json() throw) and on an answer that does
  // not tell. `trailer === undefined` means "leave the stored trailer and
  // tmdbSyncedAt untouched"; `null` is TMDb's word that there is none.
  let trailer: TrailerMeta | null | undefined;
  try {
    trailer = readTrailer(tmdbId, isTV ? await getTVVideos(tmdbId) : await getMovieVideos(tmdbId));
    if (trailer === undefined) throw new UnreadableTmdbAnswerError(`TMDb answer cannot be read: videos of ${mediaType} ${tmdbId}`);
  } catch (err) {
    console.warn(
      `[refreshMediaItem] videos degraded for ${mediaType}/${tmdbId} - keeping existing trailer: ${errorKind(err)}`,
    );
  }

  // Images - NON-CRITICAL, degrades on ANY error and on a list that cannot be
  // read. `posters === null` means "leave the stored posters untouched"; `[]` is
  // TMDb's word that there are none.
  let posters: SlimPoster[] | null = null;
  try {
    const images = await fetchMediaImages(tmdbId, mediaType);
    posters = readImages(images, 'posters', tmdbId, mediaType);
  } catch (err) {
    console.warn(
      `[refreshMediaItem] images degraded for ${mediaType}/${tmdbId} - keeping existing posters: ${errorKind(err)}`,
    );
  }

  const fresh = {
    ...(isTVDetails(details, existing) ? mediaItemFromTVDetails(details) : mediaItemFromMovieDetails(details)),
    ...(trailer === null ? NO_TRAILER : trailer),
  } as Record<string, unknown>;
  if (!('tmdbSyncedAt' in fresh)) {
    console.warn(
      `[refreshMediaItem] details degraded for ${mediaType}/${tmdbId} - keeping the stored poster, backdrop, votes or adult mark that they do not tell`,
    );
  }

  // Strip identity (it is in the WHERE) and the preserved title. Everything
  // else in `fresh` is written, nulls included; what TMDb's answers do not tell
  // is not in it and stays as it is stored.
  delete fresh.tmdbId;
  delete fresh.mediaType;
  delete fresh.title;
  // The date says that the whole row was read. The posters do not count: they
  // have a date of their own.
  if (trailer === undefined) delete fresh.tmdbSyncedAt;

  await prisma.mediaItem.update({
    where: { tmdbId_mediaType: { tmdbId, mediaType } },
    data:  {
      ...(fresh as Prisma.MediaItemUpdateInput),
      // Only overwrite posters when the images fetch succeeded. On degrade
      // (posters === null) both fields are omitted, preserving the prior
      // postersJson + postersSyncedAt.
      ...(posters !== null
        ? {
            postersJson:     posters as unknown as Prisma.InputJsonValue,
            postersSyncedAt: new Date(),
          }
        : {}),
      // A successful fetch undoes an earlier soft-delete.
      tmdbDeletedAt:   null,
    },
  });
  await afterVisibilityWrite(existing, { ...adultMark(details), tmdbDeletedAt: null, collectionJson: fresh.collectionJson });

  // Re-sync people from the same `details` payload we just fetched — keeps
  // the shared catalog (Person/PersonCredit) consistent with the refreshed
  // MediaItem. Idempotent and never throws.
  await syncPeopleCreditsForMediaItem(existing, details);

  return 'updated';
}

// ─── People sync from TMDb credits ────────────────────────────────────────────
// Best-effort enrichment of Person + PersonCredit from the credits payload
// already fetched for the MediaItem. Each upsert has its own try/catch so one
// bad entry cannot fail the rest, and the helper never throws: MediaItem
// creation must succeed regardless. The @unique keys keep a repeated or
// concurrent sync from duplicating rows, so there is no transaction.

type PersonCreditEntry = {
  tmdbPersonId: number;
  // TMDb's flag of the person, not the mark of the title. Not in every answer.
  adult?: boolean;
  name: string;
  profilePath: string | null;
  tmdbCreditId: string;
  character: string | null;
  job: string | null;
  department: string | null;
};

function pickPeopleFromMovie(d: TmdbMovieDetails): PersonCreditEntry[] {
  const entries: PersonCreditEntry[] = [];
  const crew = d?.credits?.crew ?? [];
  const cast = (d?.credits?.cast ?? []).slice(0, MAX_CAST_PER_MEDIA);

  const directors = crew.filter((c) => c?.job === 'Director');
  const writers = crew.filter((c) =>
    typeof c?.job === 'string' && ['Writer', 'Screenplay', 'Story'].includes(c.job),
  );

  for (const c of [...directors, ...writers]) {
    if (typeof c?.id !== 'number' || typeof c?.name !== 'string' || typeof c?.credit_id !== 'string') continue;
    entries.push({
      tmdbPersonId: c.id,
      ...adultMark(c),
      name: c.name,
      profilePath: c.profile_path ?? null,
      tmdbCreditId: c.credit_id,
      character: null,
      job: c.job ?? null,
      department: c.department ?? null,
    });
  }
  for (const c of cast) {
    if (typeof c?.id !== 'number' || typeof c?.name !== 'string' || typeof c?.credit_id !== 'string') continue;
    entries.push({
      tmdbPersonId: c.id,
      ...adultMark(c),
      name: c.name,
      profilePath: c.profile_path ?? null,
      tmdbCreditId: c.credit_id,
      character: typeof c.character === 'string' ? c.character : null,
      job: null,
      department: 'Acting',
    });
  }
  return entries;
}

function pickPeopleFromTV(d: TmdbTVDetails): PersonCreditEntry[] {
  const entries: PersonCreditEntry[] = [];
  const creators = d?.created_by ?? [];
  // aggregate_credits cast entries hold one person + roles[]; we take the
  // first/main role per cast member so PersonCredit stays at most one row
  // per (person, title) for ingestion-time sync. Multi-role detail is the
  // job of the deeper /people import flow, not this lightweight enrichment.
  const cast = (d?.aggregate_credits?.cast ?? []).slice(0, MAX_CAST_PER_MEDIA);

  for (const c of creators) {
    if (typeof c?.id !== 'number' || typeof c?.name !== 'string' || typeof c?.credit_id !== 'string') continue;
    entries.push({
      tmdbPersonId: c.id,
      ...adultMark(c),
      name: c.name,
      profilePath: c.profile_path ?? null,
      tmdbCreditId: c.credit_id,
      character: null,
      job: 'Creator',
      department: 'Creation',
    });
  }
  for (const c of cast) {
    if (typeof c?.id !== 'number' || typeof c?.name !== 'string') continue;
    const role = Array.isArray(c.roles) ? c.roles[0] : null;
    if (!role || typeof role.credit_id !== 'string') continue;
    entries.push({
      tmdbPersonId: c.id,
      ...adultMark(c),
      name: c.name,
      profilePath: c.profile_path ?? null,
      tmdbCreditId: role.credit_id,
      character: typeof role.character === 'string' ? role.character : null,
      job: null,
      department: 'Acting',
    });
  }
  return entries;
}

function parseTmdbReleaseDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Does nothing while the title is adult - by TMDb's answer or, when that does not
// tell, by the stored mark: it would bring in new adult works and people. The
// check stands here because the backfill scripts call this function too.
export async function syncPeopleCreditsForMediaItem(
  mediaItem: MediaItem,
  tmdbDetails: TmdbMovieDetails | TmdbTVDetails,
): Promise<void> {
  let entries: PersonCreditEntry[];
  try {
    entries = isTVDetails(tmdbDetails, mediaItem)
      ? pickPeopleFromTV(tmdbDetails)
      : pickPeopleFromMovie(tmdbDetails);
  } catch (err) {
    logError(`[syncPeople] credits of ${mediaItem.mediaType}/${mediaItem.tmdbId} not read`, err, '[syncPeople] credits of a title not read');
    return;
  }
  if (adultMark(tmdbDetails).adult ?? mediaItem.adult) return;

  // Without a name an entry would empty the one that the shared Person row holds.
  entries = entries.filter((e) => e.name.trim() !== '');
  if (entries.length === 0) return;

  // Person upserts come first because PersonCredit FKs to Person.id (cuid),
  // not tmdbPersonId. We collect the cuid map as we go so the credit pass
  // can find the right FK target for each row.
  const personIdByTmdb = new Map<number, string>();

  // A person can stand in the answer twice, and only one of the two entries may
  // hold the flag.
  const flags = new Map(entries.flatMap((e) => (e.adult === undefined ? [] : [[e.tmdbPersonId, e.adult] as const])));

  for (const e of entries) {
    if (personIdByTmdb.has(e.tmdbPersonId)) continue; // duplicate within batch
    const flag = adultMark({ adult: flags.get(e.tmdbPersonId) });
    try {
      const person = await prisma.person.upsert({
        where: { tmdbPersonId: e.tmdbPersonId },
        create: {
          tmdbPersonId: e.tmdbPersonId,
          name: e.name,
          profilePath: e.profilePath,
          ...flag,
        },
        update: {
          name: e.name,
          profilePath: e.profilePath,
          ...flag,
        },
      });
      personIdByTmdb.set(e.tmdbPersonId, person.id);
    } catch (err) {
      logError(`[syncPeople] person ${e.tmdbPersonId} of ${mediaItem.mediaType}/${mediaItem.tmdbId} not stored`, err, '[syncPeople] a person not stored');
    }
  }

  const releaseDate = parseTmdbReleaseDate(mediaItem.releaseDate);

  for (const e of entries) {
    const personId = personIdByTmdb.get(e.tmdbPersonId);
    if (!personId) continue; // person upsert failed; skip its credit
    try {
      await prisma.personCredit.upsert({
        where: { tmdbCreditId: e.tmdbCreditId },
        create: {
          personId,
          tmdbCreditId: e.tmdbCreditId,
          mediaId: mediaItem.tmdbId,
          mediaType: mediaItem.mediaType,
          title: mediaItem.title,
          character: e.character,
          job: e.job,
          department: e.department,
          releaseDate,
          posterPath: mediaItem.posterPath,
        },
        // Idempotent: existing rows aren't mutated. The standalone backfill
        // script is the place to enrich older credits when needed.
        update: {},
      });
    } catch (err) {
      logError(`[syncPeople] credit of person ${e.tmdbPersonId} in ${mediaItem.mediaType}/${mediaItem.tmdbId} not stored`, err, '[syncPeople] a credit not stored');
    }
  }
}

// Targeted backfill: re-applies cast (`actors`) and, for TV, creators
// (`director`) from a fresh TMDB payload to an EXISTING MediaItem, writing
// only when the computed value changed. It deliberately bypasses the
// `enrichExistingMediaItem` rule of never overwriting user-visible fields.
// Movie `director` / `writer` already hold every credit, so they stay.
// Also re-runs `syncPeopleCreditsForMediaItem` (upserts on `tmdbCreditId`,
// so new cast rows are added without touching existing ones).
// Idempotent: the same payload again gives 'unchanged' with no MediaItem
// UPDATE. Never touches UserMedia; the caller handles TMDB errors.
export async function refreshCastAndCreators(
  mediaItem: MediaItem,
  tmdbDetails: TmdbMovieDetails | TmdbTVDetails,
): Promise<'updated' | 'unchanged'> {
  const isTV = mediaItem.mediaType === 'tv';
  const fresh = isTVDetails(tmdbDetails, mediaItem)
    ? mediaItemFromTVDetails(tmdbDetails)
    : mediaItemFromMovieDetails(tmdbDetails);

  const patch: Prisma.MediaItemUpdateInput = {};
  if (fresh.actors !== mediaItem.actors) {
    patch.actors = fresh.actors;
  }
  if (isTV && fresh.director !== mediaItem.director) {
    patch.director = fresh.director;
  }

  const didUpdateMediaItem = Object.keys(patch).length > 0;
  if (didUpdateMediaItem) {
    await prisma.mediaItem.update({
      where: { id: mediaItem.id },
      data:  patch,
    });
  }

  // Always run the people sync: it adds missing cast rows without touching
  // existing ones, and is cheap on a fully synced row.
  await syncPeopleCreditsForMediaItem(mediaItem, tmdbDetails);

  return didUpdateMediaItem ? 'updated' : 'unchanged';
}

// MovieFromSearch-compatible shape for read-only / preview responses with no
// UserMedia row. Same fields as formatUserMedia (lib/format-user-media.ts),
// with the user flags stubbed to false so the UI shows "not in library".
export function formatMediaItem(m: MediaItem, people?: ProjectedPeople | null) {
  return {
    id:               buildLibraryId(m.tmdbId, m.mediaType as MediaTypeKey),
    title:            m.title,
    tmdbId:           m.tmdbId,
    imdbId:           m.imdbId,
    mediaType:        m.mediaType,
    originalTitle:    m.originalTitle,
    overview:         m.overview,
    releaseDate:      m.releaseDate,
    posterPath:       m.posterPath,
    backdropPath:     m.backdropPath,
    tmdbRating:       m.tmdbRating,
    tmdbVoteCount:    m.tmdbVoteCount,
    year:             m.year ?? (m.releaseDate ? m.releaseDate.substring(0, 4) : null),
    plot:             m.overview ?? null,
    poster:           buildPosterUrl(m.posterPath) ?? null,
    type:             m.mediaType === 'tv' ? 'series' : 'movie',
    runtime:          m.runtime,
    genre:            m.genre,
    director:         m.director,
    writer:           m.writer,
    actors:           m.actors ?? '',
    country:          m.country,
    originalLanguage: m.originalLanguage,
    trailerSite:        m.trailerSite,
    trailerKey:         m.trailerKey,
    trailerType:        m.trailerType,
    trailerName:        m.trailerName,
    trailerOfficial:    m.trailerOfficial,
    trailerPublishedAt: m.trailerPublishedAt,
    tagline:             m.tagline ?? null,
    productionCompanies: m.productionCompanies ?? null,
    budget:              m.budget != null ? Number(m.budget) : null,
    revenue:             m.revenue != null ? Number(m.revenue) : null,
    numberOfSeasons:     m.numberOfSeasons ?? null,
    numberOfEpisodes:    m.numberOfEpisodes ?? null,
    episodeRunTime:      m.episodeRunTime ?? null,
    // null for standalone movies, TV titles and rows not refreshed since the
    // collection mapper existed; also for malformed stored Json.
    collectionJson:      parseCollectionJson(m.collectionJson),
    inWatchList: false,
    inWishList:  false,
    createdAt:   null,
    // Soft-delete marker (ISO string; null while the title is alive on TMDb)
    // for the "no longer in TMDb" indicator on read-only detail views.
    tmdbDeletedAt: m.tmdbDeletedAt?.toISOString() ?? null,
    people:      people ?? null,
  };
}

// ─── People projection from PersonCredit ──────────────────────────────────────
// Builds the clickable people block (directors / writers / cast / creators)
// for MediaDetails from PersonCredit + Person rows. Pure projection over data
// already in the DB, no TMDb calls. No check of the flag `adult`: the title
// that is shown is an ordinary work, and with one a person is visible.

export type ProjectedPerson = {
  id: string;            // Person.id (cuid)
  tmdbPersonId: number;
  name: string;
  profilePath: string | null;
};

export type ProjectedCastMember = ProjectedPerson & {
  character: string | null;
};

export type ProjectedPeople = {
  directors: ProjectedPerson[];
  writers:   ProjectedPerson[];
  cast:      ProjectedCastMember[];
  creators:  ProjectedPerson[];
};

// Sanity cap on cast in the response, not a "top cast" filter: the /people
// import adds far more credits per title than ingestion syncs, and the UI
// matches names against MediaItem.actors itself. It must be generous enough
// that main-cast credits added later still land in the lookup map when older
// guest-actor rows come first.
const CAST_LIMIT = 100;

const peopleKey = (mediaType: string, tmdbId: number) => `${mediaType}:${tmdbId}`;

type CreditRow = {
  job: string | null;
  department: string | null;
  character: string | null;
  createdAt: Date;
  person: { id: string; tmdbPersonId: number; name: string; profilePath: string | null };
};

function projectPeopleFromCredits(rows: CreditRow[]): ProjectedPeople {
  // Use Maps keyed on tmdbPersonId so the same person appearing twice (e.g.,
  // synced as Director and again as Writer) collapses into one entry per
  // bucket.
  const directorsMap = new Map<number, ProjectedPerson>();
  const writersMap   = new Map<number, ProjectedPerson>();
  const creatorsMap  = new Map<number, ProjectedPerson>();
  const castSeen     = new Set<number>();
  const cast: ProjectedCastMember[] = [];

  for (const r of rows) {
    const base: ProjectedPerson = {
      id: r.person.id,
      tmdbPersonId: r.person.tmdbPersonId,
      name: r.person.name,
      profilePath: r.person.profilePath,
    };

    if (r.job === 'Director' || r.department === 'Directing') {
      if (!directorsMap.has(base.tmdbPersonId)) directorsMap.set(base.tmdbPersonId, base);
    } else if (
      r.job === 'Writer' || r.job === 'Screenplay' || r.job === 'Story' ||
      r.department === 'Writing'
    ) {
      if (!writersMap.has(base.tmdbPersonId)) writersMap.set(base.tmdbPersonId, base);
    } else if (r.job === 'Creator' || r.department === 'Creation') {
      if (!creatorsMap.has(base.tmdbPersonId)) creatorsMap.set(base.tmdbPersonId, base);
    } else if (r.department === 'Acting' || r.character != null) {
      if (cast.length < CAST_LIMIT && !castSeen.has(base.tmdbPersonId)) {
        castSeen.add(base.tmdbPersonId);
        cast.push({ ...base, character: r.character });
      }
    }
  }

  return {
    directors: Array.from(directorsMap.values()),
    writers:   Array.from(writersMap.values()),
    cast,
    creators:  Array.from(creatorsMap.values()),
  };
}

const PERSON_SELECT = {
  id: true,
  tmdbPersonId: true,
  name: true,
  profilePath: true,
} as const;

// Projected people for one (tmdbId, mediaType), in one query. Credits whose
// Person is soft-deleted on TMDb are left out: their /people/[id] link would
// 404, and the People search and leaderboard hide them too.
export async function fetchPeopleForMedia(
  tmdbId: number,
  mediaType: string,
): Promise<ProjectedPeople> {
  const rows = await prisma.personCredit.findMany({
    where:   {
      mediaId:   tmdbId,
      mediaType,
      person:    { tmdbDeletedAt: null },
    },
    include: { person: { select: PERSON_SELECT } },
    orderBy: { createdAt: 'asc' },
  });
  return projectPeopleFromCredits(rows);
}

// Batched "is this TMDb item in the user's library, and how?" for list
// endpoints. Read-only, one query; ids with no MediaItem or no UserMedia for
// this user are absent from the map.
export type LibraryStatus = {
  userMediaId: string | null;
  inWatchList: boolean;
  inWishList: boolean;
};

export async function getLibraryStatusByTmdbIds(
  userId: string,
  tmdbIds: number[],
  mediaType: MediaTypeKey,
): Promise<Map<number, LibraryStatus>> {
  const out = new Map<number, LibraryStatus>();
  if (tmdbIds.length === 0) return out;

  const rows = await prisma.userMedia.findMany({
    where: {
      userId,
      mediaItem: { tmdbId: { in: tmdbIds }, mediaType },
    },
    select: {
      id: true,
      inWatchList: true,
      inWishList: true,
      mediaItem: { select: { tmdbId: true } },
    },
  });

  for (const r of rows) {
    out.set(r.mediaItem.tmdbId, {
      userMediaId: r.id,
      inWatchList: r.inWatchList,
      inWishList: r.inWishList,
    });
  }
  return out;
}

// Batched variant for list endpoints: one query for every (tmdbId, mediaType)
// in `keys`, keyed by `${mediaType}:${tmdbId}`. A title with no PersonCredit
// rows gets an empty projection.
export async function fetchPeopleForMediaBatch(
  keys: Array<{ tmdbId: number; mediaType: string }>,
): Promise<Map<string, ProjectedPeople>> {
  const out = new Map<string, ProjectedPeople>();
  if (keys.length === 0) return out;

  const tmdbIds = Array.from(new Set(keys.map((k) => k.tmdbId)));
  const mediaTypes = Array.from(new Set(keys.map((k) => k.mediaType)));

  const rows = await prisma.personCredit.findMany({
    where:   {
      mediaId:   { in: tmdbIds },
      mediaType: { in: mediaTypes },
      // Same soft-deleted-person filter as fetchPeopleForMedia, in SQL so the
      // createdAt order holds without re-sorting each bucket.
      person:    { tmdbDeletedAt: null },
    },
    include: { person: { select: PERSON_SELECT } },
    orderBy: { createdAt: 'asc' },
  });

  // Bucket rows by their own (mediaType, mediaId) so we don't accidentally
  // mix credits from a movie and a tv show that share the same tmdbId.
  const grouped = new Map<string, CreditRow[]>();
  for (const r of rows) {
    const k = peopleKey(r.mediaType, r.mediaId);
    let bucket = grouped.get(k);
    if (!bucket) { bucket = []; grouped.set(k, bucket); }
    bucket.push(r);
  }

  for (const k of keys) {
    const cacheKey = peopleKey(k.mediaType, k.tmdbId);
    if (out.has(cacheKey)) continue;
    out.set(cacheKey, projectPeopleFromCredits(grouped.get(cacheKey) ?? []));
  }
  return out;
}

// ─── Bulk-import matching helpers ────────────────────────────────────────────
// Resolve a movie candidate to a tmdbId: DB first (cheap, local), TMDB as the
// fallback. Both accept ±1 year, so small year mistakes in a filename
// (festival vs theatrical, off-by-one) don't land in no-match. Movie-only:
// folder import does not handle TV. Confidence is 'high' for the exact year,
// 'medium' for ±1.

const YEAR_TOLERANCE = 1;

// TMDB quality floors. Lenient on the year-filtered pass because the year
// filter is already disambiguating; strict on the no-year fallback because
// popularity is the only ranking signal left.
const TMDB_MIN_VOTE_COUNT_WITH_YEAR = 1;
const TMDB_MIN_POPULARITY_WITH_YEAR = 0.5;
const TMDB_MIN_VOTE_COUNT_NO_YEAR = 10;
const TMDB_MIN_POPULARITY_NO_YEAR = 1;

export type MatchConfidence = 'high' | 'medium' | 'low';

/**
 * Why a match isn't exact (optional; lets the dialog show the right hint).
 *   - 'year mismatch'  → matched candidate's year ≠ input year (±1)
 *   - 'title mismatch' → no exact title found, only a looser TMDB hit
 *   - 'ambiguous'      → multiple equally-ranked candidates; user picks
 *   - 'tv fallback'    → found only by TMDB /search/tv (a miniseries or show
 *                        with a movie-like folder name). The `id` is a TV
 *                        tmdbId, while the import treats every id as a movie
 *                        id; showing it beats an opaque "no-match".
 */
export type MatchReason =
  | 'year mismatch'
  | 'title mismatch'
  | 'ambiguous'
  | 'tv fallback';

/** Cap on candidates returned in an `'ambiguous'` result. Keeps the dialog
 * dropdown manageable; same threshold for DB-first and TMDB paths. */
const AMBIGUITY_CANDIDATE_LIMIT = 5;
/** Top candidates are considered "similarly popular" when the runner-up's
 * popularity is at least this fraction of the leader's. Below this, the
 * leader is treated as a clear winner and we don't surface ambiguity. */
const AMBIGUITY_POPULARITY_RATIO = 0.5;

export interface CachedMovieMatch {
  status: 'matched';
  /** `MediaItem.id` — opaque cuid, used as the FK target on `UserMedia`. */
  id: string;
  /** Forwarded to the client so the import pass can reuse the resolved id. */
  tmdbId: number;
  /** TMDB-canonical title; surfaced in the preview UI as `matchedTitle`. */
  title: string;
  /** Match quality: 'high' = exact year, 'medium' = ±1, 'low' = looser. */
  matchConfidence: MatchConfidence;
  /**
   * Release year of the match (`MediaItem.year` or `releaseDate`), so the
   * preview can show "input → matched" when it differs from the input.
   */
  matchedYear: number;
  matchReason?: MatchReason;
}

export interface CachedMovieCandidate {
  id: string;
  tmdbId: number;
  title: string;
  year: number;
}

export interface CachedMovieAmbiguous {
  status: 'ambiguous';
  /** Up to `AMBIGUITY_CANDIDATE_LIMIT` candidates the user must choose between. */
  candidates: CachedMovieCandidate[];
}

export type FindMovieByTitleYearResult =
  | CachedMovieMatch
  | CachedMovieAmbiguous
  | null;

export interface TmdbMovieMatch {
  status: 'matched';
  id: number;
  /** TMDB-canonical title. */
  title: string;
  /** Match quality: 'high' = exact year, 'medium' = ±1, 'low' = looser. */
  matchConfidence: MatchConfidence;
  /**
   * Release year from the TMDB result's `release_date`; on Pass 1 it falls
   * back to the input year (TMDB's server-side year filter pins it). Lets
   * the preview show "input → matched" when they differ.
   */
  matchedYear: number;
  matchReason?: MatchReason;
}

export interface TmdbMovieCandidate {
  id: number;
  title: string;
  year: number;
}

export interface TmdbMovieAmbiguous {
  status: 'ambiguous';
  candidates: TmdbMovieCandidate[];
}

export type FindTmdbMovieMatchResult =
  | TmdbMovieMatch
  | TmdbMovieAmbiguous
  | null;

// ── Cache TTLs (per status) ─────────────────────────────────────────────────
// A confirmed match is stable, but a no-match may become a hit once TMDB
// indexes a new film. Title-mismatch and ambiguous results may improve as
// TMDB metadata fills in, so they get the middle TTL.
const CACHE_TTL_DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_MATCHED = 90 * CACHE_TTL_DAY_MS;
const CACHE_TTL_AMBIGUOUS = 30 * CACHE_TTL_DAY_MS;
const CACHE_TTL_NO_MATCH = 14 * CACHE_TTL_DAY_MS;
const CACHE_TTL_TITLE_MISMATCH = 30 * CACHE_TTL_DAY_MS;
// TV-fallback resolutions: middle TTL since TMDB's TV catalog is more
// volatile than its movie one (renames / re-indexing happen more often
// for shows than finished films).
const CACHE_TTL_TV_MATCH = 30 * CACHE_TTL_DAY_MS;

function normalizeTitleForMatch(s: string | null | undefined): string {
  if (!s) return '';
  return s
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/^(the|a|an)\s+/, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strict title equivalence for the whole matcher (DB-first filter and the
 * Pass 1 / Pass 2 exact-title gates): true iff both titles normalize to the
 * same value (no diacritics, leading article or punctuation). An empty
 * normalized title never matches.
 *   equal:     "Langoliers" vs "The Langoliers";
 *              "Hitler the Rise of Evil" vs "Hitler: The Rise of Evil"
 *   not equal: "Alien" vs "Aliens"; "It" vs "It Follows";
 *              "Breaking Bad" vs "El Camino: A Breaking Bad Movie"
 */
export function areMovieTitlesEquivalent(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const na = normalizeTitleForMatch(a);
  if (na === '') return false;
  return na === normalizeTitleForMatch(b);
}

/**
 * The candidate's release year as a number: `year`, else the leading 4 chars
 * of `releaseDate`; null if neither parses as a valid year.
 */
function dbCandidateYear(c: {
  year?: string | null;
  releaseDate?: string | null;
}): number | null {
  if (c.year && /^\d{4}$/.test(c.year)) return parseInt(c.year, 10);
  if (c.releaseDate) {
    const s = c.releaseDate.slice(0, 4);
    if (/^\d{4}$/.test(s)) return parseInt(s, 10);
  }
  return null;
}

function tmdbReleaseYear(c: TmdbListItem): number | null {
  const s = (c.release_date ?? '').slice(0, 4);
  if (!/^\d{4}$/.test(s)) return null;
  return parseInt(s, 10);
}

function tmdbFirstAirYear(c: TmdbListItem): number | null {
  const s = (c.first_air_date ?? '').slice(0, 4);
  if (!/^\d{4}$/.test(s)) return null;
  return parseInt(s, 10);
}

/**
 * Pass 3 - TV catalog fallback, run ONLY when the movie passes found
 * nothing. Resolves miniseries / shows named like a movie folder (e.g. "The
 * Langoliers (1995)" exists on TMDB only as TV).
 *
 * The `name` must be equivalent to the query (`areMovieTitlesEquivalent`)
 * and the first-air year within ±1. The lenient with-year quality floors
 * apply, since the server-side year filter already disambiguates.
 *
 * The match is tagged `matchReason: 'tv fallback'` (see `MatchReason`); null
 * when no TV candidate passes both gates.
 */
async function tryTvFallback(
  title: string,
  year: number,
): Promise<FindTmdbMovieMatchResult> {
  const scored = extractHits(await searchTvByTitle(title, year))
    .filter(
      (c): c is TmdbListItem & { id: number } =>
        typeof c.id === 'number' &&
        (c.vote_count ?? 0) >= TMDB_MIN_VOTE_COUNT_WITH_YEAR &&
        (c.popularity ?? 0) >= TMDB_MIN_POPULARITY_WITH_YEAR &&
        areMovieTitlesEquivalent(title, c.name),
    )
    .map((hit) => ({ hit, year: tmdbFirstAirYear(hit) }))
    .filter(
      (s): s is { hit: TmdbListItem & { id: number }; year: number } =>
        s.year !== null && Math.abs(s.year - year) <= YEAR_TOLERANCE,
    );

  if (scored.length === 0) return null;

  scored.sort((a, b) => {
    const ad = Math.abs(a.year - year);
    const bd = Math.abs(b.year - year);
    if (ad !== bd) return ad - bd;
    return (b.hit.popularity ?? 0) - (a.hit.popularity ?? 0);
  });

  const best = scored[0];
  return {
    status: 'matched',
    id: best.hit.id,
    title: best.hit.name ?? '',
    matchConfidence: 'medium',
    matchedYear: best.year,
    matchReason: 'tv fallback',
  };
}

/**
 * Loose canonical-title equivalence check. Used as the strict gate on the
 * no-year fallback pass — TMDB's substring-match search would otherwise
 * pull in titles that merely CONTAIN the query (e.g. "El Camino: A
 * Breaking Bad Movie" for query "Breaking Bad").
 */
function titleLooksLikeQuery(candidate: string, query: string): boolean {
  const norm = (s: string) =>
    s.toLowerCase().trim().replace(/^(the|a|an)\s+/, '');
  const c = norm(candidate);
  const q = norm(query);
  if (!c || !q) return false;
  return c.startsWith(q) || q.startsWith(c);
}

/**
 * DB-first movie lookup by title + year, without TMDB: bulk-import preview
 * and import skip a TMDB call when the catalog already has the title.
 *   1. SQL: `mediaType='movie'` AND (`year` ∈ {y-1, y, y+1} OR `releaseDate`
 *      starts with one of them); either column can be null.
 *   2. Exact title match (`areMovieTitlesEquivalent`) on `title` or
 *      `originalTitle`; substring matches aren't reliable enough for reuse.
 *   3. Closest year wins. A candidate without a parseable year is dropped,
 *      or a same-titled remake could match.
 * Returns null on a miss. The year-bounded candidate set (a few thousand
 * rows at most) makes the JS scan cheap next to the saved TMDB call.
 */
export async function findMovieByTitleYear(
  title: string,
  year: number,
): Promise<FindMovieByTitleYearResult> {
  const yearStrings = [year - 1, year, year + 1].map(String);
  const candidates = await prisma.mediaItem.findMany({
    where: {
      mediaType: 'movie',
      ...VISIBLE_TITLE,
      OR: [
        ...yearStrings.map((y) => ({ year: y })),
        ...yearStrings.map((y) => ({ releaseDate: { startsWith: y } })),
      ],
    },
    select: {
      id: true,
      tmdbId: true,
      title: true,
      originalTitle: true,
      year: true,
      releaseDate: true,
    },
  });

  if (candidates.length === 0) return null;

  if (normalizeTitleForMatch(title) === '') return null;

  const matches = candidates.filter(
    (c) =>
      areMovieTitlesEquivalent(title, c.title) ||
      areMovieTitlesEquivalent(title, c.originalTitle),
  );
  if (matches.length === 0) return null;

  // Score by year-distance and drop anything outside ±1 (in case the SQL
  // OR over-matched — e.g. a `releaseDate` that startsWith the year token
  // but actually represents a different year via odd formatting).
  const scored = matches
    .map((c) => ({ row: c, distance: yearDistance(dbCandidateYear(c), year) }))
    .filter((s) => s.distance <= YEAR_TOLERANCE);

  if (scored.length === 0) return null;

  scored.sort((a, b) => a.distance - b.distance);

  // 2+ candidates at the same best distance can't be told apart, so the user
  // picks. Cached rows have no TMDB popularity: a DB tie is a pure tie.
  const bestDistance = scored[0].distance;
  const tied = scored.filter((s) => s.distance === bestDistance);
  if (tied.length >= 2) {
    return {
      status: 'ambiguous',
      candidates: tied.slice(0, AMBIGUITY_CANDIDATE_LIMIT).map((s) => ({
        id: s.row.id,
        tmdbId: s.row.tmdbId,
        title: s.row.title,
        // dbCandidateYear is non-null here — distance filter required it.
        year: dbCandidateYear(s.row) as number,
      })),
    };
  }

  const best = scored[0];
  // dbCandidateYear is non-null here — the distance filter (≤ 1) requires
  // a valid year to score the candidate in the first place.
  const matchedYear = dbCandidateYear(best.row);
  return {
    status: 'matched',
    id: best.row.id,
    tmdbId: best.row.tmdbId,
    title: best.row.title,
    matchConfidence: best.distance === 0 ? 'high' : 'medium',
    matchedYear: matchedYear as number,
  };
}

function yearDistance(candidateYear: number | null, target: number): number {
  return candidateYear === null ? Infinity : Math.abs(candidateYear - target);
}

/**
 * TMDB movie search with ambiguity and title-mismatch detection, behind the
 * search cache.
 *   Pass 1: search with the year (`primary_release_year`), lenient quality
 *   floors. Exact-title hits win ('high'); 2+ of them with similar
 *   popularity → 'ambiguous'. Without one, the most popular hit is a 'low'
 *   'title mismatch'.
 *   Pass 2 (Pass 1 found nothing usable): no year filter, strict floors,
 *   years within ±1 only. Exact titles first ('high' / 'medium' by distance,
 *   or 'ambiguous'); else loose prefix matches ("Iron Man 2" for "Iron Man")
 *   as a 'low' 'title mismatch'.
 *   Pass 3: the TV fallback (`tryTvFallback`).
 * At most 3 TMDB calls (1 on the happy path); null when nothing passes.
 */
export async function findTmdbMovieMatch(
  title: string,
  year: number,
): Promise<FindTmdbMovieMatchResult> {
  const cached = await getMovieSearchCache(title, year);
  if (cached !== undefined) {
    return cached;
  }

  const result = await runTmdbMovieMatch(title, year);
  // Best-effort cache write: a failure is logged and never blocks the caller.
  void setMovieSearchCache(title, year, result).catch((err: unknown) => {
    console.warn('[bulk-import] failed to write tmdb search cache:', errorKind(err));
  });
  return result;
}

/** The cache-less core of `findTmdbMovieMatch`. */
async function runTmdbMovieMatch(
  title: string,
  year: number,
): Promise<FindTmdbMovieMatchResult> {
  // ── Pass 1: year-filtered ───────────────────────────────────────────────
  const firstResp = await searchMovieByTitle(title, year);
  const firstHits = extractHits(firstResp).filter(
    (c): c is TmdbListItem & { id: number } =>
      typeof c.id === 'number' &&
      (c.vote_count ?? 0) >= TMDB_MIN_VOTE_COUNT_WITH_YEAR &&
      (c.popularity ?? 0) >= TMDB_MIN_POPULARITY_WITH_YEAR,
  );

  if (firstHits.length > 0) {
    // Exact-title hits win over popularity: otherwise "Pinocchio" 2022 picks
    // the more popular "Guillermo del Toro's Pinocchio" over the exact-title
    // Disney remake. Loose hits are used only when no exact title exists.
    const exactMatches = firstHits.filter((c) =>
      areMovieTitlesEquivalent(title, c.title),
    );

    if (exactMatches.length > 0) {
      // By year distance (usually 0: TMDB filters the year server-side, but
      // release_date can disagree with primary_release_year), then popularity.
      const sorted = [...exactMatches].sort((a, b) => {
        const ad = Math.abs((tmdbReleaseYear(a) ?? year) - year);
        const bd = Math.abs((tmdbReleaseYear(b) ?? year) - year);
        if (ad !== bd) return ad - bd;
        return (b.popularity ?? 0) - (a.popularity ?? 0);
      });

      if (
        sorted.length >= 2 &&
        isPopularityAmbiguous(sorted.map((c) => c.popularity ?? 0))
      ) {
        return {
          status: 'ambiguous',
          candidates: sorted.slice(0, AMBIGUITY_CANDIDATE_LIMIT).map((c) => ({
            id: c.id,
            title: c.title ?? '',
            year: tmdbReleaseYear(c) ?? year,
          })),
        };
      }

      const top = sorted[0];
      return {
        status: 'matched',
        id: top.id,
        title: top.title ?? '',
        matchConfidence: 'high',
        matchedYear: tmdbReleaseYear(top) ?? year,
      };
    }

    // No exact-title hit: most popular first, with a same-title-as-leader
    // ambiguity check. The leader's title can't equal the query here, so the
    // match is always a 'title mismatch'.
    const sortedLoose = [...firstHits].sort(
      (a, b) => (b.popularity ?? 0) - (a.popularity ?? 0),
    );
    const top = sortedLoose[0];
    const sameTitle = sortedLoose.filter((c) =>
      areMovieTitlesEquivalent(top.title, c.title),
    );
    if (
      sameTitle.length >= 2 &&
      isPopularityAmbiguous(sameTitle.map((c) => c.popularity ?? 0))
    ) {
      return {
        status: 'ambiguous',
        candidates: sameTitle
          .slice(0, AMBIGUITY_CANDIDATE_LIMIT)
          .map((c) => ({
            id: c.id,
            title: c.title ?? '',
            year: tmdbReleaseYear(c) ?? year,
          })),
      };
    }

    return {
      status: 'matched',
      id: top.id,
      title: top.title ?? '',
      matchConfidence: 'low',
      matchedYear: tmdbReleaseYear(top) ?? year,
      matchReason: 'title mismatch',
    };
  }

  // ── Pass 2: no-year fallback with ±1 post-filter ───────────────────────
  const fallbackResp = await searchMovieByTitle(title);
  const scored = extractHits(fallbackResp)
    .filter(
      (c): c is TmdbListItem & { id: number } =>
        typeof c.id === 'number' &&
        (c.vote_count ?? 0) >= TMDB_MIN_VOTE_COUNT_NO_YEAR &&
        (c.popularity ?? 0) >= TMDB_MIN_POPULARITY_NO_YEAR,
    )
    .map((hit) => ({ hit, year: tmdbReleaseYear(hit) }))
    .filter(
      (s): s is { hit: TmdbListItem & { id: number }; year: number } =>
        s.year !== null && Math.abs(s.year - year) <= YEAR_TOLERANCE,
    );

  if (scored.length === 0) return tryTvFallback(title, year);

  const exactMatches = scored.filter((s) =>
    areMovieTitlesEquivalent(title, s.hit.title),
  );
  const looseMatches = scored.filter(
    (s) =>
      !areMovieTitlesEquivalent(title, s.hit.title) &&
      titleLooksLikeQuery(s.hit.title ?? '', title),
  );

  if (exactMatches.length > 0) {
    exactMatches.sort((a, b) => {
      const ad = Math.abs(a.year - year);
      const bd = Math.abs(b.year - year);
      if (ad !== bd) return ad - bd;
      return (b.hit.popularity ?? 0) - (a.hit.popularity ?? 0);
    });

    if (exactMatches.length >= 2) {
      const top = exactMatches[0];
      const topDistance = Math.abs(top.year - year);
      const sameDistancePeers = exactMatches.filter(
        (s) => Math.abs(s.year - year) === topDistance,
      );
      if (
        sameDistancePeers.length >= 2 &&
        isPopularityAmbiguous(sameDistancePeers.map((s) => s.hit.popularity ?? 0))
      ) {
        return {
          status: 'ambiguous',
          candidates: sameDistancePeers
            .slice(0, AMBIGUITY_CANDIDATE_LIMIT)
            .map((s) => ({
              id: s.hit.id,
              title: s.hit.title ?? '',
              year: s.year,
            })),
        };
      }
    }

    const best = exactMatches[0];
    const distance = Math.abs(best.year - year);
    return {
      status: 'matched',
      id: best.hit.id,
      title: best.hit.title ?? '',
      matchConfidence: distance === 0 ? 'high' : 'medium',
      matchedYear: best.year,
    };
  }

  if (looseMatches.length === 0) return tryTvFallback(title, year);
  looseMatches.sort((a, b) => {
    const ad = Math.abs(a.year - year);
    const bd = Math.abs(b.year - year);
    if (ad !== bd) return ad - bd;
    return (b.hit.popularity ?? 0) - (a.hit.popularity ?? 0);
  });
  const best = looseMatches[0];
  return {
    status: 'matched',
    id: best.hit.id,
    title: best.hit.title ?? '',
    matchConfidence: 'low',
    matchedYear: best.year,
    matchReason: 'title mismatch',
  };
}

function isPopularityAmbiguous(popularitiesDesc: number[]): boolean {
  if (popularitiesDesc.length < 2) return false;
  const sorted = [...popularitiesDesc].sort((a, b) => b - a);
  const top = sorted[0];
  const second = sorted[1];
  if (top <= 0) return true; // both zero → can't disambiguate
  return second / top >= AMBIGUITY_POPULARITY_RATIO;
}

function extractHits(resp: TmdbList<TmdbListItem>): TmdbListItem[] {
  return Array.isArray(resp?.results) ? resp.results : [];
}

// ── TMDB search cache ───────────────────────────────────────────────────────
// Memoizes `findTmdbMovieMatch` outcomes by (normalizedTitle, year), saving
// TMDB searches for titles the catalog lacks (the DB-first lookup runs before
// it). `resultJson` holds the union member - { status:'matched', ... } or
// { status:'ambiguous', candidates } - or { status:'no-match' } for null, so
// a hit can tell "no match on TMDB" from "not cached".

/**
 * Build the unique cache key for a (title, year) lookup. Title is
 * normalized through the same path the matcher uses so "The Matrix"
 * and "Matrix" collapse to the same key (leading-article strip).
 */
export function buildMovieSearchCacheKey(title: string, year: number): string {
  return `movie:${normalizeTitleForMatch(title)}:${year}`;
}

/**
 * The cached `findTmdbMovieMatch` outcome for (title, year):
 *   - `undefined`           → miss (no row, or expired): caller asks TMDB
 *   - `null`                → cached "no-match"
 *   - {status:'matched'/'ambiguous'} → cached hit
 */
export async function getMovieSearchCache(
  title: string,
  year: number,
): Promise<FindTmdbMovieMatchResult | undefined> {
  const cacheKey = buildMovieSearchCacheKey(title, year);
  const row = await prisma.tmdbSearchCache.findUnique({
    where: { cacheKey },
    select: { status: true, resultJson: true, expiresAt: true },
  });
  if (!row) return undefined;
  if (row.expiresAt.getTime() <= Date.now()) {
    // Expired: delete it so the table doesn't grow forever, without making
    // the caller (waiting on a TMDB lookup) wait for it.
    void prisma.tmdbSearchCache
      .delete({ where: { cacheKey } })
      .catch(() => {
        /* concurrent delete or transient — ignore */
      });
    return undefined;
  }
  if (row.status === 'no-match') return null;
  // resultJson holds the union member; trust the schema-level invariant
  // that we only ever wrote a valid shape.
  return row.resultJson as unknown as FindTmdbMovieMatchResult;
}

/**
 * Stores the `findTmdbMovieMatch` outcome for (normalizedTitle, year) with a
 * per-status TTL (the CACHE_TTL_* constants). An upsert on `cacheKey`, so
 * concurrent writes for the same row converge.
 */
export async function setMovieSearchCache(
  title: string,
  year: number,
  result: FindTmdbMovieMatchResult,
): Promise<void> {
  const cacheKey = buildMovieSearchCacheKey(title, year);
  const normalizedTitle = normalizeTitleForMatch(title);
  // TV-fallback matches get their own status, so cache consumers can tell
  // them from movie hits without parsing the JSON (`resultJson` has the same
  // shape, with `matchReason: 'tv fallback'`).
  let status: 'matched' | 'matched-tv' | 'ambiguous' | 'no-match';
  if (result === null) {
    status = 'no-match';
  } else if (
    result.status === 'matched' &&
    result.matchReason === 'tv fallback'
  ) {
    status = 'matched-tv';
  } else {
    status = result.status;
  }
  const ttlMs = ttlForCachedResult(result);
  const expiresAt = new Date(Date.now() + ttlMs);
  // Use a placeholder for null so resultJson can stay non-nullable on the
  // model and readers always parse a well-shaped object.
  const resultJson =
    result === null ? { status: 'no-match' as const } : result;

  await prisma.tmdbSearchCache.upsert({
    where: { cacheKey },
    update: {
      status,
      resultJson: resultJson as unknown as Prisma.InputJsonValue,
      expiresAt,
    },
    create: {
      cacheKey,
      mediaType: 'movie',
      normalizedTitle,
      year,
      status,
      resultJson: resultJson as unknown as Prisma.InputJsonValue,
      expiresAt,
    },
  });
}

function ttlForCachedResult(result: FindTmdbMovieMatchResult): number {
  if (result === null) return CACHE_TTL_NO_MATCH;
  if (result.status === 'ambiguous') return CACHE_TTL_AMBIGUOUS;
  // 'matched'
  if (result.matchReason === 'tv fallback') return CACHE_TTL_TV_MATCH;
  if (result.matchReason === 'title mismatch') return CACHE_TTL_TITLE_MISMATCH;
  return CACHE_TTL_MATCHED;
}
