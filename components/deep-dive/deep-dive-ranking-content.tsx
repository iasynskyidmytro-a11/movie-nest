'use client';

import { useMemo } from 'react';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useTopMovieStoreStatus } from '@/components/top-movies/use-top-movie-store-status';
import type { TDeepDiveEntry } from '@/types/deep-dive';
import {
  TopMovieCard,
  type TopMovieItem,
  type TopByYearResponse,
  type SortKey,
} from '@/components/top-movies/top-movie-card';
import { TopMoviesTabs } from '@/components/top-movies/top-movies-tabs';

// Body of the DeepDive ranking entries (`topByYear` | `topByDecade`).
// DeepDiveModal owns the Dialog shell and the fetch; this renders the
// fetched payload, and the entry's `resolvedData` is the cache.
//
// Status lives in the MediaStatusStore: each card subscribes per item via
// `useTopMovieStoreStatus`, so a status event re-renders only that card.
// Catalog data (order, titles, posters) comes from `data`.
//
// The sort tab (movies only) lives on the entry: a click calls
// `replaceCurrent` with the new sort and cleared resolvedData, so
// DeepDiveModal refetches and the choice survives Back.

type RankingEntry = Extract<TDeepDiveEntry, { kind: 'topByYear' | 'topByDecade' }>;

interface DeepDiveRankingContentProps {
  entry: RankingEntry;
  data:  TopByYearResponse;
}

export function DeepDiveRankingContent({ entry, data }: DeepDiveRankingContentProps) {
  // `push` + `replaceCurrent` only — the per-card components don't need
  // the full context. Both are referentially stable (useCallback []).
  const { push: pushDeepDive, replaceCurrent } = useDeepDive();

  const isTv = entry.kind === 'topByDecade';
  const sort: SortKey = entry.kind === 'topByYear' ? entry.sort : 'rating';

  // Pre-sorted by the server; memoized for a stable array identity. Status
  // is not baked in: each card overlays the live store value itself.
  const items = useMemo<TopMovieItem[]>(() => data.items ?? [], [data.items]);

  // Replaces the current entry in place (new sort, cleared resolvedData),
  // so DeepDiveModal refetches; tab clicks do not belong in Back history.
  function handleSortChange(nextSort: SortKey) {
    if (entry.kind !== 'topByYear' || entry.sort === nextSort) return;
    replaceCurrent(function flipSort(e) {
      if (e.kind !== 'topByYear' || e.year !== entry.year) return e;
      return { ...e, sort: nextSort, resolvedData: undefined };
    });
  }

  const headerLabel = entry.kind === 'topByYear'
    ? `Top Movies of ${entry.year}`
    : `Top Series of ${entry.decade}s`;
  const emptyLabel = entry.kind === 'topByYear'
    ? `No movies found for ${entry.year}.`
    : `No series found for ${entry.decade}s.`;

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 pt-2 pb-4 border-b border-gray-200 dark:border-zinc-800 shrink-0">
        <h2 className="text-2xl font-bold bg-gradient-to-r from-gray-900 to-gray-600 dark:from-white dark:to-zinc-400 bg-clip-text text-transparent">
          {headerLabel}
        </h2>
        {!isTv && (
          <TopMoviesTabs sort={sort} onChange={handleSortChange} className="mt-4" />
        )}
      </div>

      <div className="flex-1 overflow-hidden px-4 pt-5 [@media(max-height:1080px)]:pt-0">
        {items.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <p className="text-sm text-gray-500 dark:text-zinc-400">{emptyLabel}</p>
          </div>
        ) : (
          <ul className="h-full grid grid-cols-5 gap-3 auto-rows-min [align-content:start] overflow-y-auto py-1.5 [scrollbar-gutter:stable_both-edges]">
            {items.map((it, i) => (
              <RankingCard
                key={it.tmdbId}
                item={it}
                rank={i + 1}
                sort={sort}
                onPush={pushDeepDive}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// Per-card store binding: one subscription per card, so only this card
// re-renders on a status event for its (mediaType, tmdbId). Same pattern
// as CollectionPartCard.
function RankingCard({
  item,
  rank,
  sort,
  onPush,
}: {
  item:   TopMovieItem;
  rank:   number;
  sort:   SortKey;
  onPush: (entry: TDeepDiveEntry) => void;
}) {
  // effectiveItem = item with the store's current status overlaid;
  // publishChange = card wire-diff (optimistic + rollback) → store.setStatus.
  // performLibraryAction stays owned by TopMovieCard — not duplicated.
  const { effectiveItem, publishChange } = useTopMovieStoreStatus(item);

  return (
    <TopMovieCard
      rank={rank}
      item={effectiveItem}
      sort={sort}
      onChange={publishChange}
      onOpenDetail={() => {
        // mediaType is per item from the ranking API. effectiveItem
        // already carries the live store value, so the child entry opens
        // with the current status, never a stale DTO.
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
