// Pure overlay helpers: merge a canonical `TLibraryStatus` onto a surface's
// item shape (contract: docs/architecture/media-status-architecture.md,
// "DTO Overlay Behavior").
//
// CONDITIONAL CLONE: return the SAME reference when the overlaid fields are
// already equal, clone only on a real change. Unchanged cards then keep
// their reference and memoized children skip re-render; "always clone"
// would re-render every card on every store event.
//
// No React, no store import, no in-place mutation. Matching the right item
// by composite identity (mediaType + tmdbId) is the caller's job.
//
// (Originally there were three overlays. The ones for `MovieFromSearch` and
// for a part of a collection had no caller - the Dashboard and the franchise
// pane map the status themselves - and were removed on 2026-12-18.)

import type { TopMovieItem } from '@/components/top-movies/top-movie-card';
import type { TLibraryStatus } from '@/types/library-status';

// ─── Canonical TLibraryStatus → wire-field mapper ─────────────────────────────
// Maps the canonical `TLibraryStatus` ({ inNest, inWishlist }) to the wire
// fields `{ inLibrary, inWatchList, inWishList }` of TopMovieItem and
// a part of a collection. Every other status→wire mapper delegates to it
// (mediaStatusToCollectionPartFields in contexts/deep-dive-context, the
// overlay below). `inWishlist` wins if both flags are true, which normal
// operation never produces.
// A runtime leaf (type-only imports), so client modules can import it
// without pulling React into pure code.

export type WireFields = {
  inLibrary:   boolean;
  inWatchList: boolean;
  inWishList:  boolean;
};

export function statusToWireFields(status: TLibraryStatus): WireFields {
  if (status.inWishlist) return { inLibrary: false, inWatchList: true,  inWishList: true  };
  if (status.inNest)     return { inLibrary: true,  inWatchList: true,  inWishList: false };
  return                       { inLibrary: false, inWatchList: false, inWishList: false };
}

// ─── TopMovieItem ─────────────────────────────────────────────────────────────
// Wide shape — has inLibrary. Uses the shared 3-field mapping.

export function overlayStatusOnTopMovieItem(
  item:   TopMovieItem,
  status: TLibraryStatus,
): TopMovieItem {
  const next = statusToWireFields(status);

  if (
    item.inLibrary   === next.inLibrary &&
    item.inWatchList === next.inWatchList &&
    item.inWishList  === next.inWishList
  ) {
    return item; // no observable change → preserve reference
  }
  return {
    ...item,
    inLibrary:   next.inLibrary,
    inWatchList: next.inWatchList,
    inWishList:  next.inWishList,
  };
}
