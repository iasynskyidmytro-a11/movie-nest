'use client';

import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { createMediaStatusStore } from '@/lib/media-status-store';
import { buildLibraryId } from '@/lib/library-id';
import type { TLibraryStatus } from '@/types/library-status';
import type { MediaStatusStore } from '@/types/media-status';

// React boundary for the app-wide MediaStatusStore
// (docs/architecture/media-status-architecture.md).

const MediaStatusCtx = createContext<MediaStatusStore | null>(null);

export function MediaStatusProvider({ children }: { children: ReactNode }) {
  // One store per provider mount: it lives as long as the `(app)` layout,
  // survives client-side navigation and resets on a full reload.
  const storeRef = useRef<MediaStatusStore | null>(null);
  if (storeRef.current === null) {
    storeRef.current = createMediaStatusStore();
  }

  return (
    <MediaStatusCtx.Provider value={storeRef.current}>
      {children}
    </MediaStatusCtx.Provider>
  );
}

export function useMediaStatusStore(): MediaStatusStore {
  const store = useContext(MediaStatusCtx);
  if (store === null) {
    throw new Error(
      'useMediaStatusStore must be called inside <MediaStatusProvider>. ' +
        'Wrap a parent layout (e.g. app/(app)/layout.tsx) with the provider.',
    );
  }
  return store;
}

/**
 * Per-item subscription: re-renders the caller ONLY when an event matches
 * (mediaType, tmdbId). Returns the store value, else `fallback`, else `null`.
 * Required for cards in lists of more than 50 items.
 */
export function useMediaStatus(
  mediaType: 'movie' | 'tv',
  tmdbId:    number,
  fallback?: TLibraryStatus,
): TLibraryStatus | null {
  const store = useMediaStatusStore();
  const libraryId = buildLibraryId(tmdbId, mediaType);

  // useSyncExternalStore expects stable `subscribe` and `getSnapshot`
  // callbacks (re-running them on every render would re-subscribe
  // every render). Memoize per (store, libraryId).
  const subscribe = useMemo(
    () => (notify: () => void) => store.subscribeToKey(libraryId, notify),
    [store, libraryId],
  );

  // `getStatus` returns the reference held in the store's Map; every
  // non-no-op `setStatus` writes a fresh one, so `Object.is` detects a
  // change for THIS key.
  const getClientSnapshot = useMemo(
    () => () => store.getStatus(mediaType, tmdbId),
    [store, mediaType, tmdbId],
  );

  // SSR: the server has no client overlay, so `null`; the caller then uses
  // `fallback` or its server DTO.
  const getServerSnapshot = () => null;

  const value = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
  return value ?? fallback ?? null;
}

/**
 * Surface-level overlay: ONE subscription per surface that re-renders on
 * EVERY non-no-op `setStatus`, so use it only for lists of up to 50 items.
 * `overlay` must return the same reference when wire fields are unchanged.
 */
export function useMediaStatusOverlay<T extends { tmdbId: number; mediaType: 'movie' | 'tv' }>(
  items:   T[],
  overlay: (item: T, status: TLibraryStatus) => T,
): T[] {
  const store = useMediaStatusStore();

  const subscribe = useMemo(
    () => (notify: () => void) => store.subscribeAll(notify),
    [store],
  );

  // Snapshot is the monotonic version counter. React change detection
  // is identity-based on the integer; useSyncExternalStore re-renders
  // when the version changes.
  const getClientSnapshot = useMemo(
    () => () => store.getVersion(),
    [store],
  );

  // SSR snapshot: a stable 0, so the server render is deterministic and
  // hydration matches (the overlay applies only after a client mutation).
  const getServerSnapshot = () => 0;

  const version = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);

  // Recompute when the items change (new data) or the store version does (a
  // mutation). `overlay` keeping the reference of unchanged items keeps
  // memoized children from re-rendering.
  return useMemo(() => {
    return items.map((item) => {
      const status = store.getStatus(item.mediaType, item.tmdbId);
      return status ? overlay(item, status) : item;
    });
    // `version` MUST stay in deps though unread: `store.getStatus` reads
    // mutable store state, and the version bump is what triggers a recompute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, store, version, overlay]);
}
