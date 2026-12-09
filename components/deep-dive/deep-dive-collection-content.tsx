'use client';

import { useMemo } from 'react';
import { stripCollectionSuffix } from '@/lib/franchises-service';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useTopMovieStoreStatus } from '@/components/top-movies/use-top-movie-store-status';
import { TopMovieCard, type TopMovieItem } from '@/components/top-movies/top-movie-card';
import { collectionPartToTopMovieItem } from '@/lib/mappers/collection-part-to-card';
import type { CollectionPayload } from '@/types/collection';
import type { TDeepDiveEntry } from '@/types/deep-dive';

// Presentational view of a fetched collection payload inside the deep-dive
// modal. The parent (DeepDiveModal) owns fetching, loading and errors; this
// component renders the title and the parts grid from a resolved `data`.
//
// Status lives in the MediaStatusStore, not in local state: each card
// subscribes per item via `useTopMovieStoreStatus`, so a status event
// re-renders only that card. Catalog data (order, titles, posters) comes
// from `data`; the store overlays only the user-status fields.
//
// A card Add fires `TopMovieCard.onChange` (optimistic diff, rollback diff
// on failure), forwarded to `publishChange` -> `store.setStatus`, which
// updates this card, the deep-dive stack and every other mounted surface.
// `performLibraryAction` stays in TopMovieCard. No router.refresh.

interface DeepDiveCollectionContentProps {
  data: CollectionPayload;
}

export function DeepDiveCollectionContent({ data }: DeepDiveCollectionContentProps) {
  // `push` only — pulled once here so the per-card components don't each
  // subscribe to the full deep-dive context (which churns on every
  // stack push/pop). `push` is referentially stable (useCallback []).
  const { push } = useDeepDive();

  // Memoized on `data` for a stable array identity. Status is not baked in:
  // each card overlays the live store value itself.
  const items = useMemo(() => buildItems(data), [data]);
  // The films still to come, in the server's order (by date, undated last),
  // so a coming film opened from its own details still shows in its franchise.
  const coming = useMemo(() => buildComing(data), [data]);

  if (items.length === 0 && coming.length === 0) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-sm text-gray-500 dark:text-zinc-400">
          This franchise has no entries.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="px-6 pt-6 pb-4 border-b border-gray-200 dark:border-zinc-800">
        <h2 className="text-2xl font-bold bg-gradient-to-r from-gray-900 to-gray-600 dark:from-white dark:to-zinc-400 bg-clip-text text-transparent">
          {stripCollectionSuffix(data.name)}
        </h2>
      </div>
      <div className="flex-1 overflow-hidden pl-4 pr-0 pt-5 [@media(max-height:1080px)]:pt-0">
        {/* One grid for released and coming films (each coming one marked
            by its tag and date): a separate block would break the row after
            the last released film. */}
        <ul className="h-full grid grid-cols-5 gap-3 auto-rows-min [align-content:start] overflow-y-auto py-1.5 pr-3 [scrollbar-gutter:stable_both-edges]">
          {items.map((it) => (
            <CollectionPartCard key={it.tmdbId} item={it} onPush={push} />
          ))}
          {coming.map(({ item, releaseDate }) => (
            <CollectionPartCard key={item.tmdbId} item={item} onPush={push} upcoming={{ releaseDate }} />
          ))}
        </ul>
      </div>
    </div>
  );
}

// Per-card store binding: one subscription per card, so only this card
// re-renders on a status event for its (mediaType, tmdbId). Uses the same
// hook as the TopMovies surfaces, so overlay and publish behave the same
// on every TopMovieCard surface.
function CollectionPartCard({
  item,
  onPush,
  upcoming,
}: {
  item:      TopMovieItem;
  onPush:    (entry: TDeepDiveEntry) => void;
  upcoming?: { releaseDate: string | null };
}) {
  // effectiveItem = item with the store's current status overlaid
  // (store value if a client mutation populated this key this session,
  // else the DTO fallback). publishChange = wire-diff → store.setStatus.
  const { effectiveItem, publishChange } = useTopMovieStoreStatus(item);

  return (
    <TopMovieCard
      item={effectiveItem}
      sort="rating"
      upcoming={upcoming}
      onChange={publishChange}
      onOpenDetail={() => {
        // effectiveItem already carries the live store value, so the child
        // entry opens with the current status, never the stale DTO.
        // mediaType comes from the mapper (collection parts are
        // movie-only), not hard-coded here.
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

// Oldest first, projected through the shared mapper.
function buildItems(data: CollectionPayload): TopMovieItem[] {
  const sorted = [...data.parts].sort((a, b) => {
    const av = a.releaseDate ?? '';
    const bv = b.releaseDate ?? '';
    return av.localeCompare(bv);
  });
  return sorted.map(collectionPartToTopMovieItem);
}

// The coming films with their release dates (the card shows the date, the
// mapped item keeps only the year).
function buildComing(data: CollectionPayload): { item: TopMovieItem; releaseDate: string | null }[] {
  return (data.upcomingParts ?? []).map((p) => ({
    item:        collectionPartToTopMovieItem(p),
    releaseDate: p.releaseDate,
  }));
}
