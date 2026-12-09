// Types of the app-wide MediaStatusStore; the binding contract is
// `docs/architecture/media-status-architecture.md` §4. The store factory lives
// in `lib/media-status-store.ts`, the React provider + hooks in
// `contexts/media-status-context.tsx`.

import type { TLibraryStatus } from '@/types/library-status';

/**
 * Event fired by the store on every non-no-op `setStatus`. It carries the full
 * transition, so a listener can react to a direction (e.g. nest → wishlist)
 * without re-reading the store. `previousStatus` is `null` on the first
 * mutation of the key since the store was created (per tab / page load).
 * Composite identity (`tmdbId` + `mediaType`) is mandatory; see §2 #1.
 */
export type MediaStatusEvent = {
  tmdbId:         number;
  mediaType:      'movie' | 'tv';
  previousStatus: TLibraryStatus | null;
  nextStatus:     TLibraryStatus;
};

export type MediaStatusListener = (event: MediaStatusEvent) => void;

/**
 * Binding store surface. The factory `createMediaStatusStore` in
 * `lib/media-status-store.ts` returns a value of this shape.
 *
 * Invariants (see §2 of the architecture doc):
 *   - All keys are produced by `buildLibraryId(tmdbId, mediaType)`.
 *   - Listeners NEVER call `setStatus` (loop prevention, §6).
 *   - `setStatus` is idempotent at the same value (no-op suppression).
 */
export type MediaStatusStore = {
  /**
   * Read the latest status for a composite-identity key. Returns
   * `null` when no client mutation has populated this key yet —
   * caller falls back to its server DTO.
   */
  getStatus: (mediaType: 'movie' | 'tv', tmdbId: number) => TLibraryStatus | null;

  /**
   * Snapshot of the live status map; callers must not mutate it. The reference
   * may stay stable across mutations (the store mutates in place), so React
   * change detection goes through `getVersion()`, NOT Map identity. Read by
   * `useMediaStatusOverlay` after `useSyncExternalStore` saw a version change.
   */
  getSnapshot: () => ReadonlyMap<string, TLibraryStatus>;

  /**
   * Monotonic version, bumped on every non-no-op `setStatus`. It is the
   * `useSyncExternalStore` snapshot of `useMediaStatusOverlay` and drives
   * React change detection (§8 Snapshot Model B).
   */
  getVersion: () => number;

  /**
   * Single mutation entry point. Same-value writes are silent
   * no-ops (no map write, no version bump, no listener fire).
   * Composite identity required by the call shape.
   */
  setStatus: (params: {
    tmdbId:    number;
    mediaType: 'movie' | 'tv';
    status:    TLibraryStatus;
  }) => void;

  /**
   * Per-key subscription: fires only for THIS `libraryId`
   * (= `buildLibraryId(tmdbId, mediaType)`). Mandatory for cards in large lists
   * (>50 items), §5. Returns an unsubscribe function; when a key's last listener
   * leaves, its map entry is dropped to bound memory in long sessions (§23.5).
   */
  subscribeToKey: (libraryId: string, listener: MediaStatusListener) => () => void;

  /**
   * Cross-cutting subscription: fires for every non-no-op `setStatus`. Used by
   * DeepDive stack patching, small-list overlay subscribers and dev tooling
   * (§5). Returns an unsubscribe function.
   */
  subscribeAll: (listener: MediaStatusListener) => () => void;
};
