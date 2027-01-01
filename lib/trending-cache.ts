// In-process cache of the `/trending/all/week` list behind /api/trending,
// kept out of the route so tests and smoke scripts can use it without the
// route's auth/env imports. 6h TTL (TMDb refreshes trending daily).
// Concurrent misses share one in-flight promise, so a spike at expiry makes
// one TMDb call. The route sets `fetchedAt` on every response (each user's
// cooldown runs from their own click); this module returns only the items.

import { isMarkedAdult } from '@/lib/adult-content';
import { countCacheRead } from '@/lib/monitoring';
import { fetchTrendingWeek } from '@/lib/tmdb';
import { buildPosterUrl } from '@/lib/tmdb-image';
import { buildLibraryId } from '@/lib/library-id';
import type { BeforeTmdb } from '@/lib/tmdb-request-limit';
import type { TmdbListItem } from '@/types/tmdb';

export const TRENDING_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export type TrendingItem = {
  id: string;
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  title: string;
  overview: string | undefined;
  releaseDate: string | null;
  posterPath: string | null;
  poster: string | null;
  tmdbRating: number | null;
  tmdbVoteCount: number | null;
  year: string | null;
  type: 'series' | 'movie';
  actors: string;
  inWatchList: boolean;
  inWishList: boolean;
};

let cache: { items: TrendingItem[]; cachedAt: number } | null = null;
let inFlight: Promise<TrendingItem[]> | null = null;

// 24 fills whole rows of the six-column grid on wide screens.
const TRENDING_LIMIT = 24;

function transformResults(raw: TmdbListItem[]): TrendingItem[] {
  // The list comes from two TMDb pages fetched separately; a title that
  // moves between them while they are fetched would arrive twice.
  const seen = new Set<string>();
  return raw
    .filter((it) => it.media_type === 'movie' || it.media_type === 'tv')
    .filter((it): it is TmdbListItem & { id: number; media_type: 'movie' | 'tv' } =>
      typeof it.id === 'number',
    )
    // Before the cut below, or the list would come out short.
    .filter((it) => !isMarkedAdult(it))
    .filter((it) => {
      const key = buildLibraryId(it.id, it.media_type);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, TRENDING_LIMIT)
    .map((it) => {
      const isTv = it.media_type === 'tv';
      const title = (isTv ? it.name : it.title) ?? '';
      const releaseDate = (isTv ? it.first_air_date : it.release_date) ?? null;
      return {
        id:               buildLibraryId(it.id, it.media_type),
        tmdbId:           it.id,
        mediaType:        it.media_type,
        title,
        overview:         it.overview ?? undefined,
        releaseDate,
        posterPath:       it.poster_path ?? null,
        poster:           buildPosterUrl(it.poster_path) ?? null,
        tmdbRating:       it.vote_average ?? null,
        tmdbVoteCount:    it.vote_count ?? null,
        year:             releaseDate ? releaseDate.substring(0, 4) : null,
        type:             isTv ? 'series' : 'movie',
        actors:           '',
        inWatchList:      false,
        inWishList:       false,
      };
    });
}

function freshOrInFlight(): TrendingItem[] | Promise<TrendingItem[]> | null {
  if (cache && Date.now() - cache.cachedAt < TRENDING_CACHE_TTL_MS) return cache.items;
  return inFlight;
}

// `beforeTmdb`: the request limit of the route (lib/tmdb-request-limit.ts). It is
// asked outside the shared promise, or one account's refusal would be the answer
// for everybody who waits for the same list. Meanwhile another request may have
// brought the list, so the cache is looked at again.
export async function getCachedTrending(beforeTmdb?: BeforeTmdb): Promise<TrendingItem[]> {
  const known = freshOrInFlight();
  countCacheRead('trending', known ? 'stored' : cache ? 'expired' : 'missing');
  if (known) return known;
  if (beforeTmdb) {
    await beforeTmdb();
    const knownNow = freshOrInFlight();
    if (knownNow) return knownNow;
  }

  inFlight = (async () => {
    try {
      const data = await fetchTrendingWeek();
      const raw = Array.isArray(data?.results) ? data.results : [];
      const items = transformResults(raw);
      cache = { items, cachedAt: Date.now() };
      return items;
    } finally {
      // Cleared on failure too, so the next request retries instead of
      // getting the rejected promise.
      inFlight = null;
    }
  })();

  return inFlight;
}

// Test-only reset for the in-process cache. Never call from production code.
export function __resetTrendingCacheForTests(): void {
  cache = null;
  inFlight = null;
}
