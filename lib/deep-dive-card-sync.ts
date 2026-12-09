// The `TopMovieCard.onChange` -> MediaStatusStore boundary. A card sends
// wire-field diffs both ways (the optimistic flip and, on failure, the
// rollback); `buildStatusFromCardChange` turns each into a TLibraryStatus to
// publish via `store.setStatus`. `useTopMovieStoreStatus` calls it for every
// card. Pure, no React.

import type { TopMovieItem } from '@/components/top-movies/top-movie-card';
import type { UpdateMovieStatusParams } from '@/types/deep-dive';

/**
 * Merges the card's `onChange` diff onto the current item and derives the
 * status update (the inverse of `mediaStatusToCollectionPartFields` in
 * contexts/deep-dive-context.tsx):
 *
 *   inNest     = inLibrary && !inWishList
 *   inWishlist = inWishList
 *
 * `tmdbId` and `mediaType` both come from the merged state, keeping the
 * composite identity.
 */
export function buildStatusFromCardChange(
  currentItem: TopMovieItem,
  changes:     Partial<TopMovieItem>,
): UpdateMovieStatusParams {
  const next = { ...currentItem, ...changes };
  return {
    tmdbId:    next.tmdbId,
    mediaType: next.mediaType,
    status: {
      inNest:     next.inLibrary && !next.inWishList,
      inWishlist: next.inWishList,
    },
  };
}
