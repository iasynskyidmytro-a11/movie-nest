'use client';

import { useEffect, useState } from 'react';
import { MediaDetails } from '@/components/media-details';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useMediaStatus } from '@/contexts/media-status-context';
import { buildLibraryId } from '@/lib/library-id';
import { useLibraryAddActions } from '@/lib/use-library-add-actions';
import type { TLibraryStatus } from '@/types/library-status';
import type { MovieFromSearch } from '@/types/movie';
import type { TopMovieItem } from './top-movie-card';
import { TOP_PANE_HEIGHT } from './top-movies-list';

// ─── Top 100 details pane ────────────────────────────────────────────────────
// The /nest MediaDetails pane for the title open in the Top 100 list, limited
// to adding (Planned / Nest via `previewActions`; no Watchlist, Move or
// Delete) and to catalog art (`canChangeArt={false}`; the Frames gallery
// still opens).
//
// Details load from GET /api/media/[type]/[id] on first open and stay for the
// visit; until then, or on failure, the list row's data is shown and the next
// open retries. Status comes from the MediaStatusStore, seeded from the row,
// so an add also tints the row.

function slimDetails(item: TopMovieItem): MovieFromSearch {
  return {
    id:            buildLibraryId(item.tmdbId, item.mediaType),
    tmdbId:        item.tmdbId,
    mediaType:     item.mediaType,
    title:         item.title,
    year:          item.year ?? undefined,
    overview:      item.overview,
    posterPath:    item.posterPath,
    backdropPath:  item.backdropPath ?? null,
    tmdbRating:    item.voteAverage,
    tmdbVoteCount: item.voteCount,
    revenue:       item.revenue,
    inWatchList:   item.inWatchList,
    inWishList:    item.inWishList,
  };
}

export function TopMovieDetailsPane({ item }: { item: TopMovieItem }) {
  const libraryId = buildLibraryId(item.tmdbId, item.mediaType);
  const [details, setDetails] = useState<Map<string, MovieFromSearch>>(() => new Map());

  useEffect(() => {
    if (details.has(libraryId)) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/media/${item.mediaType}/${item.tmdbId}`);
        if (!res.ok) return; // the slim entry stays; the next open retries
        const data = (await res.json()) as MovieFromSearch;
        if (cancelled) return;
        setDetails((prev) => {
          if (prev.has(libraryId)) return prev;
          const next = new Map(prev);
          next.set(libraryId, data);
          return next;
        });
      } catch {
        // network error - the slim entry stays; the next open retries
      }
    })();
    return () => { cancelled = true; };
  }, [libraryId, item.mediaType, item.tmdbId, details]);

  const shown = details.get(libraryId) ?? slimDetails(item);

  const seed: TLibraryStatus = {
    inNest:     item.inLibrary && !item.inWishList,
    inWishlist: item.inWishList,
  };
  const status = useMediaStatus(item.mediaType, item.tmdbId, seed) ?? seed;
  const { updateMovieStatusEverywhere } = useDeepDive();
  const { handleAddToNest, handleAddToWishlist } = useLibraryAddActions({
    getStatus: () => status,
    applyOptimistic: (_movie, toWishlist) => {
      const prev = status;
      updateMovieStatusEverywhere({
        tmdbId:    item.tmdbId,
        mediaType: item.mediaType,
        status:    { inNest: !toWishlist, inWishlist: toWishlist },
      });
      return function rollback() {
        updateMovieStatusEverywhere({ tmdbId: item.tmdbId, mediaType: item.mediaType, status: prev });
      };
    },
  });

  return (
    <MediaDetails
      item={shown}
      showActions={false}
      canChangeArt={false}
      paneHeight={TOP_PANE_HEIGHT}
      previewActions={{
        isInNest:        status.inNest,
        isInWishlist:    status.inWishlist,
        onAddToNest:     () => { void handleAddToNest(shown); },
        onAddToWishlist: () => { void handleAddToWishlist(shown); },
      }}
    />
  );
}
