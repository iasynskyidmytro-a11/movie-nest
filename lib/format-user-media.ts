// The `UserMedia + MediaItem -> MovieFromSearch` projection, shared by the
// API routes and the /nest and /wishlist pages so a new MediaItem field is
// added in one place (mapper sync, AI_DEVELOPMENT_GUIDELINES.md).
//
// - `formatUserMedia`: the full API payload. Every MediaItem column plus the
//   clickable-people projection; null for missing optional fields, `Date` on
//   createdAt (Next serializes it at the response boundary).
// - `formatUserMediaSlim`: the /nest and /wishlist list payload. Drops
//   detail-only fields, which the right pane loads via GET /api/movies/[id]
//   when a row is selected, to keep the page small for 10K+ libraries.
//   Dates are pre-serialized to ISO; missing text falls back to "" / "0"
//   (not null), as the client-side filters expect.

import type { Prisma } from '@prisma/client';
import { buildLibraryId } from '@/lib/library-id';
import { parseCollectionJson, type ProjectedPeople } from '@/lib/media-item-service';
import { buildPosterUrl } from '@/lib/tmdb';
import { prisma } from '@/lib/prisma';
import { getReleasedCollectionParts, type MovieCollectionPart } from '@/lib/movie-collection-service';
import type { CollectionJson } from '@/types/movie';

export type UserMediaWithMediaItem = Prisma.UserMediaGetPayload<{
  include: { mediaItem: true };
}>;

// ── Slim list select ────────────────────────────────────────────────────────
// `include: { mediaItem: true }` would pull all ~50 MediaItem columns, heavy
// JSON blobs included (~9 MB / ~3.5s for a 16K-row library), so this selects
// only what `formatUserMediaSlim` reads. The formatter takes the derived
// `UserMediaSlim` type, so a slim field missing here is a compile error.
export const userMediaSlimSelect = {
  // UserMedia scalars the slim formatter reads.
  inWatchList:     true,
  inWishList:      true,
  createdAt:       true,
  bucketEnteredAt: true,
  // MediaItem columns the slim formatter reads (12). Detail-only columns are
  // intentionally omitted — lazy-loaded via GET /api/movies/[id].
  mediaItem: {
    select: {
      tmdbId:         true,
      mediaType:      true,
      title:          true,
      releaseDate:    true,
      tmdbRating:     true,
      year:           true,
      genre:          true,
      director:       true,
      writer:         true,
      actors:         true,
      tmdbDeletedAt:  true,
      collectionJson: true,
    },
  },
} satisfies Prisma.UserMediaSelect;

export type UserMediaSlim = Prisma.UserMediaGetPayload<{
  select: typeof userMediaSlimSelect;
}>;

export function formatUserMedia(
  um: UserMediaWithMediaItem,
  people?: ProjectedPeople | null,
) {
  const m = um.mediaItem;
  // User-picked poster wins over the catalog default. Read paths shouldn't
  // need to know the override exists — they consume `posterPath` and `poster`
  // and get the resolved value transparently.
  const resolvedPosterPath = um.posterPathOverride ?? m.posterPath;
  return {
    id:               buildLibraryId(m.tmdbId, m.mediaType as 'movie' | 'tv'),
    title:            m.title,
    // TMDb fields
    tmdbId:           m.tmdbId,
    imdbId:           m.imdbId,
    mediaType:        m.mediaType,
    originalTitle:    m.originalTitle,
    overview:         m.overview,
    releaseDate:      m.releaseDate,
    posterPath:       resolvedPosterPath,
    backdropPath:     m.backdropPath,
    // The user's frame behind the details pane, or null for the title's own
    // backdrop above (unlike the poster, not folded into `backdropPath`: the
    // pane needs the own one too, for "Reset background").
    backdropPathOverride: um.backdropPathOverride ?? null,
    // The user turned the pane's background off for this title.
    backdropHidden:   um.backdropHidden ?? false,
    tmdbRating:       m.tmdbRating,
    tmdbVoteCount:    m.tmdbVoteCount,
    // legacy-compatible fields (for components not yet updated)
    year:             m.year ?? (m.releaseDate ? m.releaseDate.substring(0, 4) : null),
    plot:             m.overview ?? null,
    poster:           buildPosterUrl(resolvedPosterPath) ?? null,
    imdbRating:       m.tmdbRating != null ? String(m.tmdbRating.toFixed(1)) : null,
    type:             m.mediaType === 'tv' ? 'series' : 'movie',
    runtime:          m.runtime,
    genre:            m.genre,
    director:         m.director,
    writer:           m.writer,
    actors:           m.actors ?? '',
    country:          m.country,
    originalLanguage: m.originalLanguage,
    // trailer metadata
    trailerSite:        m.trailerSite,
    trailerKey:         m.trailerKey,
    trailerType:        m.trailerType,
    trailerName:        m.trailerName,
    trailerOfficial:    m.trailerOfficial,
    trailerPublishedAt: m.trailerPublishedAt,
    // enrichment (bigint → number for JSON safety)
    tagline:             m.tagline ?? null,
    productionCompanies: m.productionCompanies ?? null,
    budget:              m.budget != null ? Number(m.budget) : null,
    revenue:             m.revenue != null ? Number(m.revenue) : null,
    numberOfSeasons:     m.numberOfSeasons ?? null,
    numberOfEpisodes:    m.numberOfEpisodes ?? null,
    episodeRunTime:      m.episodeRunTime ?? null,
    // Franchise reference: null for standalone movies, TV titles and rows not
    // refreshed since the collection mapper existed. Malformed stored Json
    // also gives null (parseCollectionJson in lib/media-item-service.ts).
    collectionJson:      parseCollectionJson(m.collectionJson),
    // user-specific
    inWatchList:      um.inWatchList,
    inWishList:       um.inWishList,
    createdAt:        um.createdAt,
    bucketEnteredAt:  um.bucketEnteredAt,
    // Soft-delete marker from the catalog. ISO string for JSON safety; null
    // when the title is still alive on TMDb. UI uses this to render the
    // "no longer in TMDb" badge in /nest /wishlist + the MediaDetails banner.
    tmdbDeletedAt:    m.tmdbDeletedAt?.toISOString() ?? null,
    // clickable-people projection (null when no PersonCredit rows exist)
    people:           people ?? null,
  };
}

export function formatUserMediaSlim(um: UserMediaSlim) {
  const m = um.mediaItem;
  return {
    id:           buildLibraryId(m.tmdbId, m.mediaType as 'movie' | 'tv'),
    title:        m.title,
    tmdbId:       m.tmdbId,
    mediaType:    m.mediaType,
    releaseDate:  m.releaseDate,
    tmdbRating:   m.tmdbRating,
    year:         m.year ?? (m.releaseDate ? m.releaseDate.substring(0, 4) : ''),
    genre:        m.genre    ?? '',
    director:     m.director ?? '',
    writer:       m.writer   ?? '',
    actors:       m.actors   ?? '',
    imdbRating:   m.tmdbRating ? String(m.tmdbRating.toFixed(1)) : '0',
    type:         m.mediaType === 'tv' ? 'series' : 'movie',
    inWatchList:     um.inWatchList,
    inWishList:      um.inWishList,
    createdAt:       um.createdAt.toISOString(),
    bucketEnteredAt: um.bucketEnteredAt?.toISOString() ?? '',
    // Soft-delete marker — see formatUserMedia for usage notes. Slim shape
    // includes it because the /nest /wishlist initial render needs the
    // badge without waiting for the lazy detail-pane fetch.
    tmdbDeletedAt:   m.tmdbDeletedAt?.toISOString() ?? null,
    // In the slim payload because the Franchise filter dropdown needs it on
    // first render, not after a per-row detail fetch (~50KB for 1K rows,
    // most of them null). `releasedPartsCount` stays undefined here:
    // `attachFranchiseReleasedCounts` fills it in one batched query.
    collectionJson:  parseCollectionJson(m.collectionJson),
  };
}

// Sets `collectionJson.releasedPartsCount` with one batched MovieCollection
// query, so the /nest and /wishlist Franchise filter applies the same
// `>= 2 released parts` rule as the /franchises sidebar (a collection with
// 1 released + 1 announced part stays hidden everywhere).
//
// Mutates the items in place: they were just built by `formatUserMediaSlim`
// in this request and nobody else holds them.
//
// Soft-deleted and hidden collections (`hiddenReason`: a compilation, not a
// series) and ids not cached yet get 0. The title's Franchise chip then asks
// /api/collections/[id], which answers 404 for hidden and deleted ones.
export async function attachFranchiseReleasedCounts<
  T extends { collectionJson: CollectionJson | null },
>(items: T[]): Promise<T[]> {
  const distinctIds = Array.from(
    new Set(
      items.flatMap((it) => (it.collectionJson?.id != null ? [it.collectionJson.id] : [])),
    ),
  );
  if (distinctIds.length === 0) return items;

  const rows = await prisma.movieCollection.findMany({
    where:  { id: { in: distinctIds }, tmdbDeletedAt: null, hiddenReason: null },
    select: { id: true, partsJson: true },
  });

  const counts = new Map<number, number>();
  for (const row of rows) {
    const parts = (row.partsJson as unknown as MovieCollectionPart[]) ?? [];
    counts.set(row.id, getReleasedCollectionParts(parts).length);
  }

  for (const it of items) {
    if (!it.collectionJson) continue;
    it.collectionJson.releasedPartsCount = counts.get(it.collectionJson.id) ?? 0;
  }
  return items;
}
