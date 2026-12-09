import { useCallback } from 'react';
import { performLibraryAction } from '@/lib/library-actions';
import type { MovieFromSearch } from '@/types/movie';
import type { TLibraryStatus } from '@/types/library-status';

export type UseLibraryAddActionsOptions = {
  // The current library status of `movie`, read on each click so the hook
  // sees the freshest value; the caller resolves it from whatever state it owns.
  getStatus: (movie: MovieFromSearch) => TLibraryStatus;

  // Applies the optimistic change BEFORE the network call and returns a
  // rollback closure the hook runs on failure. Returning the rollback avoids
  // restoring a stale snapshot captured at hook init.
  applyOptimistic: (movie: MovieFromSearch, toWishlist: boolean) => () => void;

  // Called after a successful response, and again if the user undoes the
  // action from the toast and the server confirms it (after the rollback).
  // Typically router.refresh() for server-rendered library badges.
  onSuccess?: (movie: MovieFromSearch, toWishlist: boolean) => void;
};

// "Add" from a preview surface: optimistic change, performLibraryAction,
// rollback on failure. Each surface adapts its own state shape through the
// three callbacks above. Pre-flight checks (e.g. movie-search's toast while
// its library status is still loading) stay in the caller. DeepDive's movie
// preview owns its own instance; parents that push onto its stack do NOT
// pass add handlers through.
export function useLibraryAddActions(opts: UseLibraryAddActionsOptions) {
  const { getStatus, applyOptimistic, onSuccess } = opts;

  const handleAdd = useCallback(
    async function handleAdd(movie: MovieFromSearch, toWishlist: boolean): Promise<void> {
      if (typeof movie.tmdbId !== 'number') return;
      if (movie.mediaType !== 'movie' && movie.mediaType !== 'tv') return;

      // Nest and Wishlist both count: either is a UserMedia row that
      // performLibraryAction updates instead of adding. Getting it wrong means
      // a duplicate-row attempt or a no-op on a real move.
      const status = getStatus(movie);
      const wasInLibrary = status.inNest || status.inWishlist;

      const rollback = applyOptimistic(movie, toWishlist);

      const { ok } = await performLibraryAction({
        tmdbId:    movie.tmdbId,
        mediaType: movie.mediaType,
        title:     movie.title,
        toWishlist,
        wasInLibrary,
        // "Undo" in the success toast: the same rollback as on failure,
        // and the library changed again - so `onSuccess` runs again too.
        onUndone: () => {
          rollback();
          onSuccess?.(movie, toWishlist);
        },
      });

      if (!ok) {
        rollback();
        return;
      }
      onSuccess?.(movie, toWishlist);
    },
    [getStatus, applyOptimistic, onSuccess],
  );

  const handleAddToNest = useCallback(
    function handleAddToNest(movie: MovieFromSearch): Promise<void> {
      return handleAdd(movie, false);
    },
    [handleAdd],
  );

  const handleAddToWishlist = useCallback(
    function handleAddToWishlist(movie: MovieFromSearch): Promise<void> {
      return handleAdd(movie, true);
    },
    [handleAdd],
  );

  return { handleAddToNest, handleAddToWishlist };
}
