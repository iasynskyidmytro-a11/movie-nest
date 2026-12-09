'use client';

// Binds one ranking card or row (Top 10 tiles, Top 100 rows, DeepDive
// ranking content) to the MediaStatusStore:
//   - effectiveItem: the item with the store's status overlaid, else the
//     DTO's; the reference stays stable when nothing changed.
//   - publishChange: turns the card's optimistic / rollback diff into a
//     TLibraryStatus and publishes it.
// Per-card subscription, so a status event re-renders only that card; no
// page-level subscribeAll (rankings are not a membership surface).
//
// Fallback: ranking DTOs set inLibrary = "any UserMedia row" (Nest or
// Wishlist; lib/ranking-service.ts), so Nest needs `&& !inWishList`. On the
// People / Collections routes inLibrary already means Nest only.

import { useMediaStatus, useMediaStatusStore } from '@/contexts/media-status-context';
import { overlayStatusOnTopMovieItem } from '@/lib/media-status-overlay';
import { buildStatusFromCardChange } from '@/lib/deep-dive-card-sync';
import type { TopMovieItem } from '@/components/top-movies/top-movie-card';
import type { TLibraryStatus } from '@/types/library-status';

export function useTopMovieStoreStatus(item: TopMovieItem): {
  effectiveItem: TopMovieItem;
  publishChange: (changes: Partial<TopMovieItem>) => void;
} {
  const store = useMediaStatusStore();

  const fallback: TLibraryStatus = {
    inNest:     item.inLibrary && !item.inWishList,
    inWishlist: item.inWishList,
  };
  const status = useMediaStatus(item.mediaType, item.tmdbId, fallback) ?? fallback;
  const effectiveItem = overlayStatusOnTopMovieItem(item, status);

  // Publisher only (the card's optimistic diff and its rollback), never a
  // listener, so status events cannot loop. buildStatusFromCardChange merges
  // the diff onto the current item and derives inNest.
  function publishChange(changes: Partial<TopMovieItem>) {
    store.setStatus(buildStatusFromCardChange(effectiveItem, changes));
  }

  return { effectiveItem, publishChange };
}
