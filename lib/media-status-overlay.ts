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

import type { MovieFromSearch } from '@/types/movie';
import type { TopMovieItem } from '@/components/top-movies/top-movie-card';
import type { CollectionPayload } from '@/types/collection';
import type { TLibraryStatus } from '@/types/library-status';

// The part type is an inline array element on CollectionPayload, not
// exported; this alias gives callers and tests a name for it.
export type CollectionPart = CollectionPayload['parts'][number];

// ─── Canonical TLibraryStatus → wire-field mapper ─────────────────────────────
// Maps the canonical `TLibraryStatus` ({ inNest, inWishlist }) to the wire
// fields `{ inLibrary, inWatchList, inWishList }` of TopMovieItem and
// CollectionPart. Every other status→wire mapper delegates to it
// (mediaStatusToCollectionPartFields in contexts/deep-dive-context, the
// overlays below). `inWishlist` wins if both flags are true, which normal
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

// ─── MovieFromSearch ──────────────────────────────────────────────────────────
// No `inLibrary` field: inWatchList = inNest || inWishlist ("owned or
// wishlisted"), inWishList = inWishlist - statusToWireFields without
// inLibrary.

export function overlayStatusOnMovieFromSearch(
  item:   MovieFromSearch,
  status: TLibraryStatus,
): MovieFromSearch {
  const nextInWatchList = status.inNest || status.inWishlist;
  const nextInWishList  = status.inWishlist;

  if (item.inWatchList === nextInWatchList && item.inWishList === nextInWishList) {
    return item; // no observable change → preserve reference
  }
  return {
    ...item,
    inWatchList: nextInWatchList,
    inWishList:  nextInWishList,
  };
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

// ─── Collection part ──────────────────────────────────────────────────────────
// The wide shape lives on `part.libraryStatus`. When the three fields are
// unchanged the SAME part is returned; otherwise the part and its
// libraryStatus are both cloned, keeping every other field.

export function overlayStatusOnCollectionPart(
  part:   CollectionPart,
  status: TLibraryStatus,
): CollectionPart {
  const next = statusToWireFields(status);
  const ls = part.libraryStatus;

  if (
    ls.inLibrary   === next.inLibrary &&
    ls.inWatchList === next.inWatchList &&
    ls.inWishList  === next.inWishList
  ) {
    return part; // no observable change → preserve part reference
  }
  return {
    ...part,
    libraryStatus: {
      ...ls,
      inLibrary:   next.inLibrary,
      inWatchList: next.inWatchList,
      inWishList:  next.inWishList,
    },
  };
}
