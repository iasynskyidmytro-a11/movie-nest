'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useMediaStatusStore } from '@/contexts/media-status-context';
import { statusToWireFields } from '@/lib/media-status-overlay';
import type { TLibraryStatus } from '@/types/library-status';
import type {
  TDeepDiveEntry,
  TDeepDiveContext,
  UpdateMovieStatusParams,
} from '@/types/deep-dive';

// The DeepDive navigation stack: one dialog with a Back button that lets the
// user drill movie -> franchise -> movie -> ... instead of nesting modals.
//
// Invariants:
//   - `stack` is the only state; `current` (= `stack.at(-1)`, the visible
//     entry) and `isOpen` (= `stack.length > 0`) are derived from it.
//   - An entry may cache its fetched content in `resolvedData`, so Back lands
//     without a spinner. The cache lives and dies with its entry: no separate
//     eviction, no leaks.
//   - STACK_CAP = 20 guards against click-spam; at the cap the oldest entries
//     drop from the front. Real use stays under 5 levels.
// Public types live in `types/deep-dive.ts`, free of React.

const STACK_CAP = 20;

// TLibraryStatus (inNest / inWishlist) -> the collection part's libraryStatus
// shape (inLibrary / inWatchList / inWishList). A named wrapper around
// `statusToWireFields` (lib/media-status-overlay.ts) with no logic of its
// own; unit tests pin the precedence under this name, and production code
// reaches it through `applyMovieStatusToStack`.
export function mediaStatusToCollectionPartFields(s: TLibraryStatus): {
  inLibrary:   boolean;
  inWatchList: boolean;
  inWishList:  boolean;
} {
  return statusToWireFields(s);
}

// Pure: returns a new stack with matching movie entries' initialStatus,
// collection parts' libraryStatus and ranking items' wire fields updated, or
// the SAME reference when nothing matches (the provider relies on it to skip
// context churn). Kept pure so composite identity can be unit-tested.
//
// Ranking entries are patched here too: after ranking -> movie -> collection,
// an Add on the deeper layer happens while the ranking content is unmounted
// (its per-card subscriptions inactive), and Back re-renders it from
// `entry.resolvedData`, so that cache must be patched or badges go stale.
export function applyMovieStatusToStack(
  prev: TDeepDiveEntry[],
  params: UpdateMovieStatusParams,
): TDeepDiveEntry[] {
  const { tmdbId, mediaType, status } = params;
  const partFields = mediaStatusToCollectionPartFields(status);
  let changed = false;

  const next = prev.map(function patchEntry(entry) {
    // Movie entry: COMPOSITE identity - a movie update must not overwrite a
    // tv entry with the same numeric id (TMDb id spaces overlap).
    if (entry.kind === 'movie' && entry.id === tmdbId && entry.mediaType === mediaType) {
      changed = true;
      return { ...entry, initialStatus: status };
    }
    // Collection parts carry no mediaType: they are movies by TMDb's
    // `belongs_to_collection` contract, so a tv update skips them and a
    // movie update matches by tmdbId. `upcomingParts` are patched the same way.
    if (entry.kind === 'collection' && entry.resolvedData && mediaType === 'movie') {
      const data = entry.resolvedData;
      const inParts = data.parts.some((p) => p.tmdbId === tmdbId);
      const inUpcoming = (data.upcomingParts ?? []).some((p) => p.tmdbId === tmdbId);
      if (!inParts && !inUpcoming) return entry;
      changed = true;
      const patch = <T extends { tmdbId: number; libraryStatus: object }>(list: T[]): T[] =>
        list.map((p) =>
          p.tmdbId === tmdbId
            ? { ...p, libraryStatus: { ...p.libraryStatus, ...partFields } }
            : p,
        );
      return {
        ...entry,
        resolvedData: {
          ...data,
          ...(inParts ? { parts: patch(data.parts) } : {}),
          ...(inUpcoming ? { upcomingParts: patch(data.upcomingParts ?? []) } : {}),
        },
      };
    }
    // Ranking entry: COMPOSITE identity per item. The year endpoint emits
    // movies and the decade one tv, but the type allows either, so the check
    // does not shortcut on entry.kind. Items use the same wire fields as
    // collection parts, so `partFields` is reused.
    if ((entry.kind === 'topByYear' || entry.kind === 'topByDecade') && entry.resolvedData) {
      const itemIdx = entry.resolvedData.items.findIndex(
        (item) => item.tmdbId === tmdbId && item.mediaType === mediaType,
      );
      if (itemIdx === -1) return entry;
      changed = true;
      const newItems = entry.resolvedData.items.map((item, i) =>
        i === itemIdx ? { ...item, ...partFields } : item,
      );
      return {
        ...entry,
        resolvedData: { ...entry.resolvedData, items: newItems },
      };
    }
    return entry;
  });

  return changed ? next : prev;
}

const DeepDiveCtx = createContext<TDeepDiveContext | null>(null);

export function DeepDiveProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<TDeepDiveEntry[]>([]);

  // DeepDive consumes status events from the MediaStatusStore like any other
  // surface and publishes via store.setStatus
  // (docs/architecture/media-status-architecture.md).
  const mediaStatusStore = useMediaStatusStore();

  // Store subscriber: mirrors every status change into matching stack
  // entries. It calls only `setStack`, never `setStatus`, so events cannot
  // loop. The store is stable for the session, so this subscribes once.
  useEffect(() => {
    return mediaStatusStore.subscribeAll((event) => {
      setStack((prev) =>
        applyMovieStatusToStack(prev, {
          tmdbId:    event.tmdbId,
          mediaType: event.mediaType,
          status:    event.nextStatus,
        }),
      );
    });
  }, [mediaStatusStore]);

  // Mutators use functional setState, so empty deps are correct and the
  // handlers stay stable for the memoized context value below.
  const push = useCallback(function push(entry: TDeepDiveEntry) {
    setStack(function appendCapped(prev) {
      const next = [...prev, entry];
      if (next.length <= STACK_CAP) return next;
      return next.slice(next.length - STACK_CAP);
    });
  }, []);

  const pop = useCallback(function pop() {
    setStack(function dropLast(prev) {
      if (prev.length === 0) return prev;
      return prev.slice(0, -1);
    });
  }, []);

  const clear = useCallback(function clear() {
    setStack([]);
  }, []);

  const replaceCurrent = useCallback(function replaceCurrent(
    updater: (entry: TDeepDiveEntry) => TDeepDiveEntry,
  ) {
    setStack(function replaceLast(prev) {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      const next = updater(last);
      // The SAME reference back is the updater's no-op contract (wrong
      // target); keep the stack so the context value stays stable.
      if (next === last) return prev;
      return [...prev.slice(0, -1), next];
    });
  }, []);

  // A thin wrapper around `store.setStatus`. Stack patching is not done
  // here: it runs from the store's subscribeAll fan-out above, so the store
  // alone decides who reacts to a status change.
  const updateMovieStatusEverywhere = useCallback(function updateMovieStatusEverywhere(
    params: UpdateMovieStatusParams,
  ) {
    mediaStatusStore.setStatus(params);
  }, [mediaStatusStore]);

  const value = useMemo<TDeepDiveContext>(function buildValue() {
    return {
      stack,
      current: stack.at(-1) ?? null,
      isOpen:  stack.length > 0,
      push,
      pop,
      clear,
      replaceCurrent,
      updateMovieStatusEverywhere,
    };
  }, [stack, push, pop, clear, replaceCurrent, updateMovieStatusEverywhere]);

  return <DeepDiveCtx.Provider value={value}>{children}</DeepDiveCtx.Provider>;
}

export function useDeepDive(): TDeepDiveContext {
  const ctx = useContext(DeepDiveCtx);
  if (ctx == null) {
    throw new Error(
      'useDeepDive must be called inside <DeepDiveProvider>. Wrap a parent layout (e.g. app/(app)/layout.tsx) with the provider.',
    );
  }
  return ctx;
}
