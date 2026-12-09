// In-process cache of the `/trending/all/week` list behind /api/trending,
// kept out of the route so tests and smoke scripts can use it without the
// route's auth/env imports. 6h TTL (TMDb refreshes trending daily).
// Concurrent misses share one in-flight promise, so a spike at expiry makes
// one TMDb call. The route sets `fetchedAt` on every response (each user's
// cooldown runs from their own click); this module returns only the items.

import { fetchTrendingWeek, buildPosterUrl } from '@/lib/tmdb';
import { buildLibraryId } from '@/lib/library-id';

export const TRENDING_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

type TmdbItem = {
  id?: number;
  media_type?: string;
  title?: string;
  name?: string;
  overview?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  vote_average?: number;
  vote_count?: number;
};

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
  imdbRating: string | null;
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

function transformResults(raw: TmdbItem[]): TrendingItem[] {
  // The list comes from two TMDb pages fetched separately; a title that
  // moves between them while they are fetched would arrive twice.
  const seen = new Set<string>();
  return raw
    .filter((it) => it.media_type === 'movie' || it.media_type === 'tv')
    .filter((it): it is TmdbItem & { id: number; media_type: 'movie' | 'tv' } =>
      typeof it.id === 'number',
    )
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
        imdbRating:       it.vote_average != null ? it.vote_average.toFixed(1) : null,
        year:             releaseDate ? releaseDate.substring(0, 4) : null,
        type:             isTv ? 'series' : 'movie',
        actors:           '',
        inWatchList:      false,
        inWishList:       false,
      };
    });
}

export async function getCachedTrending(): Promise<TrendingItem[]> {
  const now = Date.now();
  if (cache && now - cache.cachedAt < TRENDING_CACHE_TTL_MS) {
    return cache.items;
  }
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const data = await fetchTrendingWeek();
      const raw: TmdbItem[] = Array.isArray(data?.results) ? data.results : [];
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
