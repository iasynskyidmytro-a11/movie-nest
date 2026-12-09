// Pure factory for the MediaStatusStore. No React: the React boundary lives
// in `contexts/media-status-context.tsx`. Contract:
// docs/architecture/media-status-architecture.md.

import { buildLibraryId } from '@/lib/library-id';
import type { TLibraryStatus } from '@/types/library-status';
import type {
  MediaStatusEvent,
  MediaStatusListener,
  MediaStatusStore,
} from '@/types/media-status';

export function createMediaStatusStore(): MediaStatusStore {
  // Mutated in place, so its reference is stable; overlay subscribers detect
  // changes through the version counter below.
  const map = new Map<string, TLibraryStatus>();

  // Cross-cutting listeners — fire on every non-no-op `setStatus`.
  const allListeners = new Set<MediaStatusListener>();

  // Per-key listeners - fire only when an event matches the key. A key's
  // entry is removed when its last listener unsubscribes, to bound memory.
  const keyListeners = new Map<string, Set<MediaStatusListener>>();

  // Monotonic, bumped BEFORE listener fan-out on every non-no-op
  // write. Overlay subscribers observe version identity through
  // `useSyncExternalStore`.
  let version = 0;

  function getStatus(mediaType: 'movie' | 'tv', tmdbId: number): TLibraryStatus | null {
    return map.get(buildLibraryId(tmdbId, mediaType)) ?? null;
  }

  function getSnapshot(): ReadonlyMap<string, TLibraryStatus> {
    return map;
  }

  function getVersion(): number {
    return version;
  }

  function setStatus(params: {
    tmdbId:    number;
    mediaType: 'movie' | 'tv';
    status:    TLibraryStatus;
  }): void {
    const { tmdbId, mediaType, status } = params;
    const key = buildLibraryId(tmdbId, mediaType);
    const previousStatus = map.get(key) ?? null;

    // No-op suppression: writing the SAME value again fires no listeners
    // and bumps no version.
    if (
      previousStatus !== null &&
      previousStatus.inNest     === status.inNest &&
      previousStatus.inWishlist === status.inWishlist
    ) {
      return;
    }

    // A FRESH object, so per-key subscribers (`useMediaStatus`) see the
    // change via Object.is.
    const nextStatus: TLibraryStatus = {
      inNest:     status.inNest,
      inWishlist: status.inWishlist,
    };
    map.set(key, nextStatus);

    // Bump BEFORE listener fan-out so any listener that reads
    // `getVersion()` during its callback observes the post-write
    // version, consistent with `getStatus()` already returning the
    // post-write value.
    version += 1;

    const event: MediaStatusEvent = {
      tmdbId,
      mediaType,
      previousStatus,
      nextStatus,
    };

    // Snapshot listener sets BEFORE iteration so a listener that
    // subscribes / unsubscribes during its own callback does not
    // affect THIS fire (it takes effect on the next `setStatus`).
    const allSnapshot = Array.from(allListeners);
    const keySnapshot = Array.from(keyListeners.get(key) ?? []);

    // `subscribeAll` listeners first, then `subscribeToKey`. Each runs in
    // its own try/catch: one broken listener must NOT block the rest.
    for (const listener of allSnapshot) {
      try {
        listener(event);
      } catch (err) {
        console.error('[media-status-store] subscribeAll listener threw', err);
      }
    }
    for (const listener of keySnapshot) {
      try {
        listener(event);
      } catch (err) {
        console.error('[media-status-store] subscribeToKey listener threw', err);
      }
    }
  }

  function subscribeToKey(libraryId: string, listener: MediaStatusListener): () => void {
    let set = keyListeners.get(libraryId);
    if (!set) {
      set = new Set();
      keyListeners.set(libraryId, set);
    }
    set.add(listener);

    return function unsubscribe() {
      const current = keyListeners.get(libraryId);
      if (!current) return;
      current.delete(listener);
      // Drop the empty Set so long sessions touching many keys do not
      // accumulate empty entries.
      if (current.size === 0) {
        keyListeners.delete(libraryId);
      }
    };
  }

  function subscribeAll(listener: MediaStatusListener): () => void {
    allListeners.add(listener);
    return function unsubscribe() {
      allListeners.delete(listener);
    };
  }

  return {
    getStatus,
    getSnapshot,
    getVersion,
    setStatus,
    subscribeToKey,
    subscribeAll,
  };
}
