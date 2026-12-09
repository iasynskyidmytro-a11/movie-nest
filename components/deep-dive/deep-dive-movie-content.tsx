'use client';

import { MediaDetails } from '@/components/media-details';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useMediaStatus } from '@/contexts/media-status-context';
import { useLibraryAddActions } from '@/lib/use-library-add-actions';
import { backdropBackground } from '@/lib/backdrop-background';
import type { TLibraryStatus } from '@/types/library-status';
import type { MovieFromSearch } from '@/types/movie';

// A fetched movie/TV title inside the deep-dive modal: MediaDetails in
// `compact` preview mode (deep-dive provides the outer chrome) with
// library-action buttons. No `mode`: deep-dive is neither the nest nor the
// wishlist surface, and the branches that read it are not reached here.
//
// The badge reads the MediaStatusStore, whose value wins whenever it exists,
// so an Add from another surface or stack layer re-renders this body
// directly. An Add publishes through `updateMovieStatusEverywhere`
// (= store.setStatus); the stack-patcher then also updates lower
// collection/ranking entries holding this title, so Back shows fresh
// badges. A network failure re-publishes the previous status.

interface DeepDiveMovieContentProps {
  data:           MovieFromSearch;
  initialStatus?: TLibraryStatus;
}

export function DeepDiveMovieContent({ data, initialStatus }: DeepDiveMovieContentProps) {
  const { updateMovieStatusEverywhere } = useDeepDive();

  // Composite identity for the store key. A missing `data.tmdbId`
  // (malformed payload) degrades to id 0: it keys a non-existent title
  // and the seed drives rendering. Mirrors MovieCardWithStatus.
  const mediaType: 'movie' | 'tv' = data.mediaType === 'tv' ? 'tv' : 'movie';
  const tmdbId = typeof data.tmdbId === 'number' ? data.tmdbId : 0;

  // Seed until the store has a value: the push site's `initialStatus`,
  // else data.inWatchList/inWishList, which /api/media/[type]/[id] does
  // not set per user - so false/false for callers that pass no status.
  const seed: TLibraryStatus = initialStatus ?? {
    inNest:     Boolean(data.inWatchList) && !Boolean(data.inWishList),
    inWishlist: Boolean(data.inWishList),
  };

  // Live status — store value wins over `seed` whenever present.
  // Per-key subscription: re-renders only on a status event for THIS
  // (mediaType, tmdbId).
  const status = useMediaStatus(mediaType, tmdbId, seed) ?? seed;

  const { handleAddToNest, handleAddToWishlist } = useLibraryAddActions({
    getStatus: () => status,
    applyOptimistic: (movie, toWishlist) => {
      const tmdbId = movie.tmdbId;
      if (typeof tmdbId !== 'number') return () => {};
      const mediaType = movie.mediaType === 'tv' ? 'tv' : 'movie';

      // `status` holds the pre-flip value (store or seed). This is correct
      // as long as flips are not faster than React re-renders - fine at
      // click cadence; concurrent-click rollback is a known limitation.
      const prev: TLibraryStatus = status;
      const next: TLibraryStatus = {
        inNest:     !toWishlist,
        inWishlist:  toWishlist,
      };

      updateMovieStatusEverywhere({ tmdbId, mediaType, status: next });

      return function rollback() {
        updateMovieStatusEverywhere({ tmdbId, mediaType, status: prev });
      };
    },
    // No `onSuccess`: the store publish above already reaches the stack
    // and every mounted surface; a full navigation re-fetches /nest.
  });

  // The title's backdrop as the background of the window's scroll area - the
  // same treatment as the /nest and /wishlist details pane. The window is
  // close to 16:9, so `cover` keeps nearly the whole frame.
  const backdropBg = backdropBackground(data.backdropPath);

  return (
    <div
      className={`h-full overflow-y-auto px-6 [scrollbar-gutter:stable] ${backdropBg?.className ?? ''}`}
      style={backdropBg?.style}
    >
      <MediaDetails
        item={data}
        compact
        showActions={false}
        previewActions={{
          isInNest:     status.inNest,
          isInWishlist: status.inWishlist,
          onAddToNest:     () => { void handleAddToNest(data); },
          onAddToWishlist: () => { void handleAddToWishlist(data); },
        }}
      />
    </div>
  );
}
