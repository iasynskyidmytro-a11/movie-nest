'use client';

import { useMemo } from 'react';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useTopMovieStoreStatus } from '@/components/top-movies/use-top-movie-store-status';
import { TopMovieCard, type TopMovieItem } from '@/components/top-movies/top-movie-card';
import { recommendationToTopMovieItem } from '@/lib/mappers/recommendation-to-card';
import { buildLibraryId } from '@/lib/library-id';
import type { RecommendationsPayload } from '@/types/recommendations';
import type { TDeepDiveEntry } from '@/types/deep-dive';

// Presentational view of a fetched recommendations payload inside the
// deep-dive modal; the parent (DeepDiveModal) owns fetching, loading and
// errors.
//
// Deliberately the same as DeepDiveCollectionContent (grid, per-card store
// binding, publish path through `publishChange` -> `store.setStatus`, no
// router.refresh), with two differences in the data:
//   - the order is TMDb's recommendation ranking and is not re-sorted -
//     that ranking is the whole value of the endpoint;
//   - `mediaType` is per item (a tv source yields tv items), so the
//     DeepDive push reads it off the item.

interface DeepDiveRecommendationsContentProps {
  data: RecommendationsPayload;
}

export function DeepDiveRecommendationsContent({
  data,
}: DeepDiveRecommendationsContentProps) {
  // `push` only — pulled once here so the per-card components don't each
  // subscribe to the full deep-dive context (which churns on every
  // stack push/pop). `push` is referentially stable (useCallback []).
  const { push } = useDeepDive();

  // Catalog projection, memoized on `data` so the array identity is stable
  // across re-renders that aren't prop changes. Status is NOT baked in —
  // each card overlays the live store value itself.
  const items = useMemo(
    () => data.items.map(recommendationToTopMovieItem),
    [data],
  );

  if (items.length === 0) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-sm text-gray-500 dark:text-zinc-400">
          TMDB has no recommendations for this title yet.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 pt-6 pb-4 border-b border-gray-200 dark:border-zinc-800">
        <h2 className="text-2xl font-bold bg-gradient-to-r from-gray-900 to-gray-600 dark:from-white dark:to-zinc-400 bg-clip-text text-transparent">
          {data.sourceTitle ? `More like ${data.sourceTitle}` : 'More like this'}
        </h2>
      </div>
      <div className="flex-1 overflow-hidden pl-4 pr-0 pt-5 [@media(max-height:1080px)]:pt-0">
        <ul className="h-full grid grid-cols-5 gap-3 auto-rows-min [align-content:start] overflow-y-auto py-1.5 pr-3 [scrollbar-gutter:stable_both-edges]">
          {items.map((it) => (
            // Canonical composite identity — TMDb's movie and tv id spaces
            // overlap, so a tmdbId-only key could collide inside a mixed list.
            <RecommendationCard
              key={buildLibraryId(it.tmdbId, it.mediaType)}
              item={it}
              onPush={push}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}

// Per-card store binding: one subscription per card, so only this card
// re-renders on a status event for its (mediaType, tmdbId). Same shape as
// CollectionPartCard.
function RecommendationCard({
  item,
  onPush,
}: {
  item:   TopMovieItem;
  onPush: (entry: TDeepDiveEntry) => void;
}) {
  const { effectiveItem, publishChange } = useTopMovieStoreStatus(item);

  return (
    <TopMovieCard
      item={effectiveItem}
      sort="rating"
      onChange={publishChange}
      onOpenDetail={() => {
        // initialStatus is derived from effectiveItem, which already
        // reflects the live store value (or the DTO fallback) — so a
        // child movie entry opens with CURRENT status, never a stale DTO.
        onPush({
          kind:          'movie',
          id:            effectiveItem.tmdbId,
          mediaType:     effectiveItem.mediaType,
          initialStatus: {
            inNest:     effectiveItem.inLibrary && !effectiveItem.inWishList,
            inWishlist: effectiveItem.inWishList,
          },
        });
      }}
    />
  );
}
