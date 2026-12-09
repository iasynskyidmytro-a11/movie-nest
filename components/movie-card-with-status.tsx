'use client';

// Per-card store binding for the /discover surfaces (MovieSearch results,
// DiscoverTrending): each card subscribes to MediaStatusStore by its own key
// (useMediaStatus), so only the touched card re-renders on a status event.
// These rows carry no authoritative libraryStatus, so the fallback comes from
// the summary-seeded id arrays; the store overlays the latest client mutation.
// The rows are MIXED-MEDIA: the key is parsed from `movie.id`
// (`tmdb-{movie|tv}-{id}`), never from tmdbId alone.

import { MovieCard } from '@/components/movie-card';
import { useMediaStatus } from '@/contexts/media-status-context';
import { parseLibraryId } from '@/lib/library-id';
import type { MovieFromSearch } from '@/types/movie';
import type { TLibraryStatus } from '@/types/library-status';

/**
 * Derive the fallback `TLibraryStatus` for a card from the summary-seeded id
 * arrays: `existingIds` = library ids in Nest OR Wishlist, `wishlistIds` = the
 * wishlist subset, so the wishlist wins over a bare existingIds hit. Exported
 * for unit tests and for MovieSearch's add/openDetail handlers, so the wrapper
 * and the page share one derivation.
 */
export function fallbackStatusFromArrays(
  libraryId:   string,
  existingIds: string[],
  wishlistIds: string[],
): TLibraryStatus {
  const inWishlist = wishlistIds.includes(libraryId);
  return {
    inNest:     existingIds.includes(libraryId) && !inWishlist,
    inWishlist,
  };
}

export function MovieCardWithStatus({
  movie,
  existingIds,
  wishlistIds,
  viewMode,
  mutationDisabled = false,
  onAddToNest,
  onAddToWishlist,
  onViewDetails,
}: {
  movie:            MovieFromSearch;
  existingIds:      string[];
  wishlistIds:      string[];
  viewMode:         'list' | 'grid';
  mutationDisabled?: boolean;
  onAddToNest:      (movie: MovieFromSearch) => void;
  onAddToWishlist:  (movie: MovieFromSearch) => void;
  onViewDetails:    (movie: MovieFromSearch) => void;
}) {
  // `movie.id` is the canonical library id; parse it for the (mediaType,
  // tmdbId) key of the store. A malformed id degrades to ('movie', 0), which
  // keys no title, so the fallback drives rendering.
  const parsed = parseLibraryId(movie.id);
  const mediaType: 'movie' | 'tv' = parsed?.mediaType ?? 'movie';
  const tmdbId = parsed?.tmdbId ?? 0;

  const fallback = fallbackStatusFromArrays(movie.id, existingIds, wishlistIds);
  const status = useMediaStatus(mediaType, tmdbId, fallback) ?? fallback;

  return (
    <MovieCard
      movie={movie}
      isAdded={status.inNest || status.inWishlist}
      isInWishlist={status.inWishlist}
      onAddToNest={() => onAddToNest(movie)}
      onAddToWishlist={() => onAddToWishlist(movie)}
      onViewDetails={() => onViewDetails(movie)}
      view={viewMode}
      mutationDisabled={mutationDisabled}
    />
  );
}
