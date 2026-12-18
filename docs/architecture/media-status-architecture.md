# Media Status Architecture

**Status: IMPLEMENTED & FINALIZED.** This document described the
architecture as designed; it now also describes the architecture as
built. Phases A–E are complete and committed; the MediaStatus
migration is **functionally complete** (Phase F is this
documentation sync + final non-code audit — see §19). Every "open
question" from the prior design pass was resolved here as a binding
decision with rationale, rejected alternatives, and consequences.
Future changes to this architecture require a new architecture pass
and an update to this document.

**Implementation-reality corrections** (where the as-built code
diverged from the original design, with rationale) are marked inline
with **[AS BUILT]** notes — see §7 (Dashboard is membership-only;
DeepDive content surfaces use per-card hooks, not `useMediaStatusOverlay`),
§9 (shim removed), §12 (legacy event type removed), and the new §7.x
fallback-semantics note. The original design text is preserved next to
each correction so the reasoning history survives.

Companion document: `docs/architecture/deep-dive-navigation.md`.

## 1. Purpose

A single in-memory store, mounted once at the `(app)` route group
layout, owns app-wide client-side media-status overlay state. Every
surface that displays media library status reads from this store via
hooks. Every surface that mutates media library status publishes to
this store via a single `setStatus` call. DeepDive becomes one
publisher and one subscriber among many; its private stack-local
mirror remains its responsibility.

The store eliminates the "inactive/unmounted surface misses event"
class of bugs by making the latest status discoverable on mount via
the same hook every consumer already uses to render.

### Glossary

Terms used throughout this document and the companion
`deep-dive-navigation.md`. The vocabulary is small but precise;
mixing terms is a documentation/code smell.

- **overlay** — the act of taking a server DTO (or other base
  item shape) and merging the latest known `TLibraryStatus` from
  the store onto it to produce the version that gets rendered.
  Performed by the pure helpers in `lib/media-status-overlay.ts`
  (§15) per the conditional-clone rule. The overlay does NOT
  fetch, does NOT publish — it just merges.
- **hydration** — fetching a missing DTO from the server when a
  status event arrives for an item not already present in a
  surface's local cache. Currently used only by Dashboard
  (Phase 4, §14). Hydration writes the fetched DTO into the
  surface's local cache; it does NOT write status into the store
  (the store already has the status that triggered the
  hydration). Hydration is best-effort: failure leaves the
  surface's local cache untouched, recoverable on next route
  navigation.
- **surface-local cache** — a per-surface client-side
  collection of full DTOs. Examples: `Dashboard.localMedia` +
  `Dashboard.detailsCache`, `useTopMovies.items`, ranking
  content's `items` state, collection content's items derived
  from `data.parts`. Each surface owns its own surface-local
  cache; the store does not see it.
- **stack-local cache** — DeepDive's per-entry `resolvedData`
  payload on each `TDeepDiveEntry` in the navigation stack.
  Patched in place by `applyMovieStatusToStack` so back-
  navigation lands on already-loaded content with correct
  badges. Owned by DeepDive only — the store does not see it.
- **server DTO** — the slim or full server-rendered object
  initially provided to a surface via SSR or a server route
  (`MovieFromSearch`, `TopMovieItem`, `CollectionPayload.parts`,
  etc.). Authoritative on first paint (§10). The store overlays
  client-side mutations on top of it; the DTO itself is never
  mutated by the store.
- **wire fields** — the persisted-status field names on the
  server DTOs: `inLibrary`, `inWatchList`, `inWishList`
  (`TopMovieItem`, `CollectionPayload.parts.libraryStatus`) or
  the narrower `inWatchList`, `inWishList` subset
  (`MovieFromSearch`). Distinct from the app-canonical
  `TLibraryStatus = { inNest, inWishlist }` — translation
  between the two happens at the overlay boundary (§5 of
  `deep-dive-navigation.md`).
- **publisher** — code that calls `setStatus(...)` after a
  user-initiated mutation (card Add, MediaDetails Move/Delete,
  Dashboard bulk operations, DeepDive content card clicks via
  the per-card `useTopMovieStoreStatus` binding). **[AS BUILT]**
  The former `useDeepDiveCardSync` publisher was removed in Phase E;
  its pure builder `buildStatusFromCardChange` lives on inside
  `useTopMovieStoreStatus`.
- **subscriber / consumer** — code that reads from the store
  via `useMediaStatus`, `useMediaStatusOverlay`, or directly via
  `subscribeToKey` / `subscribeAll`. Subscribers NEVER call
  `setStatus` (§6).
- **fan-out** — the synchronous loop inside `setStatus` that
  invokes every registered listener for an event. Per-listener
  cost matters; see §11 for bulk-operation implications.
- **composite identity** — the `(mediaType, tmdbId)` pair, the
  ONLY valid way to identify a media item app-wide (§2 #1, §4).
  Realized as the string `tmdb-{movie|tv}-{id}` via
  `buildLibraryId`.
- **no-op suppression** — store's same-value-write short-circuit
  (§8 step 3): writing `setStatus` with a value equal to the
  currently-stored value skips the map write, version bump, and
  listener fan-out. Intentional; rollback-event observation must
  not rely on store events (§8 Rollback subsection).

## 2. Invariants

These invariants are LOAD-BEARING. Violating any of them is a bug.

1. **Composite identity.** Media identity is `(mediaType, tmdbId)`.
   Store keys are produced by `buildLibraryId(tmdbId, mediaType)`
   exclusively. No code path produces a store key from `tmdbId`
   alone.

2. **Listeners never call `setStatus`.** Listeners observe and patch
   their own local state. Mutation publishers (user actions: card
   Add, MediaDetails Move/Delete, Dashboard bulk operations) are the
   ONLY callers of `setStatus`. This rule prevents feedback loops
   and is a critical invariant. See §6.

3. **Server data is authoritative on first paint.** The store starts
   empty. SSR/initial-render surfaces use the server-rendered DTOs
   directly. The overlay activates only after a client mutation
   event has populated a key. See §10.

4. **Overlays clone; they do not mutate.** Overlay helpers return
   new objects with new reference identity for every produced row.
   Mutation in place is forbidden — it breaks React reference
   equality and downstream `memo` invariants. See §15.

5. **No `router.refresh` for status sync.** Status overlay is the
   sync mechanism. **[AS BUILT]** No `router.refresh` call remains in
   any status-sync path. `router.refresh` survives ONLY for non-status
   server aggregates that the store does not model:
   - `franchises-detail-pane.tsx` — `onPartMutated={() => router.refresh()}`
     refreshes franchise progress / `ownedPercent` (a server-computed
     aggregate), while status itself publishes to the store.
   - `bulk-import-dialog.tsx` + `app/api/movies/bulk-import` — a single
     refresh after a bulk import commits many rows (not a status flip).
   Any future `router.refresh` must be justified as a non-status
   refresh; using it for status sync is a regression.

## 3. Module Layout

| File | Role |
|---|---|
| `types/media-status.ts` | `MediaStatusEvent`, `MediaStatusListener`, `MediaStatusStore` types. No React. |
| `lib/media-status-store.ts` | `createMediaStatusStore()` — pure factory. No React. |
| `lib/media-status-overlay.ts` | Pure overlay helper `overlayStatusOnTopMovieItem` and the mapper `statusToWireFields`. No React. (Originally also `overlayStatusOnMovieFromSearch` and `overlayStatusOnCollectionPart`; they had no caller and were removed on 2026-12-18.) |
| `contexts/media-status-context.tsx` | `MediaStatusProvider`, `useMediaStatusStore`, `useMediaStatus`, `useMediaStatusOverlay`. React boundary. |

Provider is mounted at `app/(app)/layout.tsx` ABOVE `DeepDiveProvider`
so DeepDive can subscribe at construction time:

```tsx
<MediaStatusProvider>
  <DeepDiveProvider>
    <DeepDiveModal />
    <AppShell>{children}</AppShell>
  </DeepDiveProvider>
</MediaStatusProvider>
```

## 4. Store API (binding)

```ts
// types/media-status.ts
import type { TLibraryStatus } from '@/types/library-status';

export type MediaStatusEvent = {
  tmdbId:         number;
  mediaType:      'movie' | 'tv';
  previousStatus: TLibraryStatus | null;  // null when no prior known status
  nextStatus:     TLibraryStatus;
};

export type MediaStatusListener = (event: MediaStatusEvent) => void;

export type MediaStatusStore = {
  // Read latest status. Returns null when no client mutation has
  // populated this key yet — caller falls back to server DTO.
  getStatus: (mediaType: 'movie' | 'tv', tmdbId: number) => TLibraryStatus | null;

  // Snapshot for overlay hooks. The returned Map reference may be
  // stable across mutations (the store mutates in place); change
  // detection at the React layer is via `getVersion()`. ReadonlyMap
  // interface — callers must not mutate. See §8 Snapshot models.
  getSnapshot: () => ReadonlyMap<string, TLibraryStatus>;

  // Monotonic version counter, bumped on every successful (non-no-op)
  // `setStatus` call. Used by `useMediaStatusOverlay`'s
  // `useSyncExternalStore` snapshot — version identity drives React
  // change detection for overlay subscribers. See §8 Model B.
  getVersion: () => number;

  // Single mutation entry point. Idempotent: writing the same status
  // a second time is a silent no-op (no listener fire, no version
  // bump). Composite identity required by the call shape.
  setStatus: (params: {
    tmdbId:    number;
    mediaType: 'movie' | 'tv';
    status:    TLibraryStatus;
  }) => void;

  // Two subscription modes — see §5.
  subscribeToKey: (libraryId: string, listener: MediaStatusListener) => () => void;
  subscribeAll:   (listener: MediaStatusListener) => () => void;
};
```

`setStatusBatch` is NOT part of the initial API. See §11.

## 5. Subscription Model

### Decision

The store exposes two subscription modes. Both return an
unsubscribe function.

| API | Use case | Mandatory for |
|---|---|---|
| `subscribeToKey(libraryId, listener)` | Per-item card listener. Fires only when an event matches THIS key. | All large lists (>50 items). |
| `subscribeAll(listener)` | Cross-cutting subscriber that reacts to any change. | DeepDive stack-patching, small-list overlays (≤50 items), debug/dev tooling. |

### Rationale

Production users have library sizes from 10 to 10,000+ titles.
A naive single `subscribe(listener)` API where each consumer (or
each card) is re-notified on every event would cost
`O(events × consumers)` work per second. For a 10K-row Dashboard
with even 1 event/sec, that's 10K React reconciliations every
second — janky on mid-range hardware. Per-key subscriptions
collapse this to `O(events × affected_cards)` which is `O(events)`
in the common single-id case.

### Rejected alternatives

- **Single `subscribe(listener)` API for all consumers, using
  `useSyncExternalStore`'s `getSnapshot` to short-circuit.** Rejected:
  even with stable snapshot identity, React must compare selector
  outputs per consumer per event. Large lists with per-card hooks
  would still re-evaluate ~10K selectors per event. The cost is in
  the selector evaluation, not the render.
- **Selector-based subscription `subscribe(selector, listener)`.**
  Rejected as over-engineered for the actual use cases. The two
  natural granularities are "this exact key" and "anything". No
  use case requires arbitrary selectors.
- **Threshold > 50.** Rejected: 50 is the upper end of small lists
  in this app (top-100 ranking, franchise parts list). Anything
  larger is a grid-style surface where per-card is the right
  granularity regardless.

### Consequences

- Surfaces that render up to 50 items are FREE to use `subscribeAll`
  via `useMediaStatusOverlay` for code simplicity.
- Surfaces that render more than 50 items MUST use per-card
  `useMediaStatus` inside their card component.
- The threshold is a soft contract — `useMediaStatusOverlay`
  doesn't enforce it at runtime — but it's a code review trigger.
- DeepDive's stack-patching subscription uses `subscribeAll`
  because it patches across all stack entry kinds.

## 6. Loop Prevention Invariant

### Decision (CRITICAL)

**Listeners NEVER call `setStatus`.** No exceptions.

Mutation sources are user actions:

- `TopMovieCard.addToLibrary` (card hover overlay Add) → published by
  the surface's per-card `useTopMovieStoreStatus.publishChange`
- `useLibraryAddActions.applyOptimistic` (DeepDive movie content Add,
  /discover + /top-movies direct add)
- Dashboard's `handleMove`, `handleDelete`, `handleSaveWatchlistDraft`,
  `handleBulkMove`
- (future) any new surface that invokes `performLibraryAction`

These ARE the publishers. Listeners observe.

### Rationale

A listener that calls `setStatus` creates a feedback cycle:

```
setStatus → listenersFire → listener.setStatus → listenersFire → …
```

The store's same-value no-op suppression (see §8) breaks the cycle
in the no-change case, but any listener that derives a new status
from an event payload would loop indefinitely.

### Enforcement

- Code review checklist: any new `useMediaStatusStore()` usage that
  calls `setStatus` from inside a `subscribe*` callback MUST be
  rejected.
- The store's `subscribe*` listener type accepts `(event) => void`
  — there's no escape hatch to re-publish from within.
- Listener bodies in this codebase touch only: `setState`, refs,
  React state setters, navigation, toast. They do NOT touch the
  status store.

### Consequences

- Status transitions are caused by exactly one publish per user
  action. No amplification.
- The store itself does not need cycle detection or per-tick
  reentrancy guards. Simpler implementation.

## 7. Overlay Strategy

### Decision

Three tiers, scaled by simultaneously-rendered item count:

| Tier | Item count | Hook | Additional requirement |
|---|---|---|---|
| Small | ≤ 50 | `useMediaStatusOverlay(items, overlayFn)` | — |
| Medium | 50 – 1000 | per-card `useMediaStatus(mediaType, tmdbId, fallback)` inside the card render | — |
| Large | 1000+ | per-card `useMediaStatus(...)` **+ viewport virtualization** | virtualization is a PREREQUISITE; per-card hooks alone do not solve mounted-tree cost |

"Simultaneously rendered" means actually mounted in the DOM at the
same time. Virtualized lists that only mount the viewport-visible
~30 cards fall in the Medium tier regardless of the total dataset
size, because only the mounted subset registers listeners and
allocates render work.

### Surface assignments

**[AS BUILT]** The table below is the original design's tier
assignment. The as-built hooks diverge for the DeepDive surfaces and
Dashboard — the original design favored `useMediaStatusOverlay` for
small lists; the implementation instead uses **per-card hooks
uniformly** for every surface that renders a `TopMovieCard` /
`MovieCard`, because those surfaces share one card render path and a
per-card binding (`useMediaStatus` / `useTopMovieStoreStatus` /
`MovieCardWithStatus`) avoids list-wide re-evaluation on every event
and keeps one consistent pattern across the codebase. The "AS BUILT
hook" column records what shipped.

| Surface | Tier | Design hook | AS BUILT hook |
|---|---|---|---|
| `DeepDiveRankingContent` (10 cards; 100 max via size toggle) | Small (Medium at 100) | `useMediaStatusOverlay` | per-card `useTopMovieStoreStatus` |
| `DeepDiveCollectionContent` (typically 2–20) | Small | `useMediaStatusOverlay` | per-card `useTopMovieStoreStatus` |
| `DeepDiveMovieContent` (1 movie) | Trivial | `useMediaStatus` for the single movie | `useMediaStatus` (as designed) |
| `MovieSearch` / `DiscoverTrending` (up to ~20) | Small | `useMediaStatusOverlay` | per-card `useMediaStatus` (via `MovieCardWithStatus` + `existingIds/wishlistIds` fallback) |
| `TopMoviesExplorer` (10 or 100 capped server-side) | Small | `useMediaStatusOverlay` | per-card `useTopMovieStoreStatus` |
| `FranchisesDetailPane` (collection parts, typically 2–30) | Small | `useMediaStatusOverlay` | per-card store binding |
| `Dashboard` (/nest, /wishlist — 1–10000+) | **Medium today; Large for power users** | per-card `useMediaStatus` + page-level `subscribeAll` | **page-level `subscribeAll` ONLY** — membership-only, NO per-card overlay (see "Dual-sync surfaces" below). virtualization NOT in scope; flagged for future work when measured >1000 mounted at once |
| `PeopleExplorer` Filmography (up to thousands for prolific actors) | **Medium typical; Large for prolific actors** | per-card `useMediaStatus` inside FilmoCard | per-card `useMediaStatus` (as designed) |
| `PeopleExplorer` Known For section (~10) | Small | `useMediaStatusOverlay` | per-card `useMediaStatus` |

The original tier rationale (per-event render budget) below still
holds; only the small-list hook *choice* changed (per-card everywhere
a shared card renders, rather than overlay for ≤50). `useMediaStatusOverlay`
remains a supported, exported hook for future small-list surfaces that
do not use the shared card path.

### Rationale

The threshold reflects per-event render budget:

- 50 cards × ~0.1ms reconciliation per card ≈ 5ms — fits in a 16ms
  frame with headroom for overlay re-evaluation.
- 1000 cards × 0.1ms ≈ 100ms per event — perceptible jank, but the
  per-card subscription model collapses this to ~0.1ms because
  only the affected card re-renders. Per-card hooks are
  necessary above 50.
- 10K cards × per-card-hook = 10K Set registrations on mount +
  10K listener cleanups on unmount. ~2MB of listener-reference
  memory; meaningful mount-time cost. Per-card hooks are
  necessary but NOT sufficient — viewport virtualization is the
  real solution above 1000 simultaneously-mounted items.

Key insight: per-key subscriptions reduce update fanout, but they
do NOT solve the cost of having 10K components mounted at once.
That cost (initial render, listener registration, memory) is
proportional to the mounted tree size. Virtualization is the
architectural lever that bounds the mounted tree to the viewport.

### Dual-sync surfaces

Some surfaces have TWO independent synchronization concerns:

1. **Per-card wire-field overlay** — does this card's badge /
   action-button state reflect the latest known status? (Handled
   by `useMediaStatus` per card.)
2. **Bucket membership** — should this item still be in the
   page's list at all? E.g., on /nest a status flip to
   `inWishlist=true` should REMOVE the item from `localMedia`
   entirely, not just flip its badge. Symmetric for /wishlist
   and for "removed from library" (both flags false).

Per-card overlay handles concern 1. Concern 2 requires a
page-level `subscribeAll` listener that mutates the surface-local
collection (Dashboard's `localMedia`).

**[AS BUILT] Dashboard is MEMBERSHIP-ONLY (page-level `subscribeAll`
only) — it does NOT use per-card `useMediaStatus`.** The original
design above called for BOTH hooks. The implementation dropped the
per-card overlay because **Dashboard renders no per-card
`TLibraryStatus` badge**:

- `MediaList` rows show title / rating / poster only — no Nest/Wishlist
  badge per row.
- Dashboard's `MediaDetails` status UI is the orthogonal `inWatchList`
  marker + page `mode`, not a per-card status overlay.

With no per-card badge to drive, a per-card `useMediaStatus` would be
a pure-overhead subscription — up to 10K dead subscriptions on /nest
for a power user, each re-rendering nothing. For Dashboard, **bucket
membership IS the per-item status concern**, and it lives at the page
level:

- Once at the page component level: a `useEffect` that calls
  `store.subscribeAll(listener)`; the listener decides whether the
  event item belongs in `localMedia` given the current `mode`
  ('nest' | 'wishlist') and either splices it out, leaves it, or
  hydrates it in (Phase 4 fetch-on-miss). This is the only Dashboard
  status sync.
- This does NOT violate loop-prevention (§6): the listener only
  mutates `setLocalMedia` / calls the hydration fetch; it never calls
  `setStatus`. Consumer, not publisher.

**If Dashboard ever renders per-card Nest/Wishlist badges** (a future
UI change), per-card `useMediaStatus` becomes REQUIRED at that point —
add it then, alongside the existing membership listener (the original
dual-sync design). Until then, per-card is intentionally absent.

| Surface | Per-card overlay | Page-level `subscribeAll` |
|---|---|---|
| Dashboard (/nest, /wishlist) | ✗ NOT used (no per-card badge rendered) | ✓ required (bucket membership + Phase 4 hydration) |
| Surfaces that do NOT filter by bucket (DeepDive ranking/collection/movie, /discover, /top-movies, /people, /franchises) | per-card store binding (drives a real badge) | NOT required — items in the list belong there regardless of the status flip |

### [AS BUILT] Fallback semantics differ by DTO source

When the store has no value for a key yet (first paint, before any
client mutation — §10), each surface derives the fallback
`TLibraryStatus` from its server DTO. **The DTO wire fields do NOT
mean the same thing across endpoints**, so the fallback derivation is
per-surface and must be verified against the route source, not
assumed. As built:

| Surface | DTO source | `inLibrary` meaning | Fallback derivation |
|---|---|---|---|
| PeopleExplorer (filmography, Known For) | `/api/people/[id]` | **Nest-owned** (`has && !inWishList`) | `inNest = inLibrary` |
| Collections / Franchises parts | `/api/collections/[id]` | **Nest-owned** (`has && !inWishList`) | `inNest = inLibrary` |
| TopMovies / ranking (`TopMovieItem`) | `/api/movies/top-by-year`, `/api/series/top-by-decade` | **any UserMedia row** (Nest OR Wishlist; `status != null` in `lib/ranking-service.ts`) | `inNest = inLibrary && !inWishList` |
| DeepDive collection / ranking cards | (above, via `TopMovieItem`) | (per source above) | `inNest = inLibrary && !inWishList` (ranking shape) |
| MovieSearch / DiscoverTrending | summary fetch `/api/movies?summary=1` | n/a (no per-item DTO) | from summary-seeded `existingIds` / `wishlistIds` arrays: `inNest = existingIds.has(id) && !wishlistIds.has(id)`, `inWishlist = wishlistIds.has(id)` |
| Dashboard | `MovieFromSearch` via Prisma / `/api/media` | n/a (membership-only) | bucket membership from current `mode` + `localMedia`, NOT a card badge |

**Critical caveat:** `inWatchList` is NOT a globally reliable
Nest/Wishlist membership signal. On `MovieFromSearch` it means "owned
OR wishlisted (either)"; in some route DTOs and in `MediaDetails` it
is an **orthogonal marker**, not the Nest/Wishlist discriminator. Use
`inLibrary` + `inWishList` (per the table above) to derive
`TLibraryStatus`, never `inWatchList` alone. The canonical forward
mapper is `statusToWireFields` (`lib/media-status-overlay.ts`, Step 0);
the inverse derivations live at each surface's fallback per the table.

### Rejected alternatives

- **Always use overlay; let React's reconciler skip unchanged
  cards.** Rejected: reconciliation still walks the full subtree
  on every event. The cost compounds when status events arrive
  in bursts (bulk import, bulk move). Even with §15's
  conditional-clone optimization, the OVERLAY function itself
  runs for every item on every event — O(N) per event vs
  O(affected) for per-card.
- **Always use per-card.** Rejected: ergonomically heavier for
  small lists. `useMediaStatusOverlay` is one line at the parent
  vs. one line per card.
- **Single threshold (drop Medium / Large distinction).**
  Rejected: collapsing Medium and Large hides the fact that
  per-card hooks DON'T solve the mounted-tree cost. Future
  contributors must understand that 10K cards is a different
  problem class than 100 cards even with the same hook.

### Consequences

- Code reviewer must flag any new Large-tier surface that does
  not have a virtualization plan.
- Code reviewer must flag any Medium/Large-tier surface using
  `useMediaStatusOverlay`.
- New surfaces near the 50-item boundary MAY use either; document
  the chosen approach in a comment with the expected item count.
- Dashboard's existing `localMedia` filter-on-event behavior
  (Phase 3) MUST survive the migration to the new store. Phase C
  re-points the existing logic at `store.subscribeAll` without
  changing its semantics.

## 8. Store Semantics

### Mutation

`setStatus({ tmdbId, mediaType, status })`:

1. Compute key = `buildLibraryId(tmdbId, mediaType)`.
2. Read `previousStatus` from internal map (may be null).
3. **No-op suppression:** if `previousStatus` exists AND
   `previousStatus.inNest === status.inNest` AND
   `previousStatus.inWishlist === status.inWishlist` → return
   immediately. No map write, no listener fire, no version bump.
4. Otherwise write the new `TLibraryStatus` object into the map
   (the map entry value MUST be a NEW reference — `map.set(key, status)`
   with a freshly-allocated `status` object, never a re-used one).
   Bump the snapshot version counter (see "Snapshot models" below).
5. Build event: `{ tmdbId, mediaType, previousStatus, nextStatus: status }`.
6. Snapshot the current `subscribeAll` listener set: `const allListeners = Array.from(subscribeAllSet)`.
7. Snapshot the current `subscribeToKey` listener set for this key:
   `const keyListeners = Array.from(subscribeToKeyMap.get(key) ?? [])`.
8. Fire `allListeners` listeners synchronously, each wrapped in
   try/catch (see "Listener safety" below).
9. Fire `keyListeners` listeners synchronously, each wrapped in
   try/catch.

Step ordering is intentional:
- The map write completes BEFORE any listener runs, so a listener
  calling `getStatus` (allowed) observes the new value.
- Listener sets are snapshotted BEFORE iteration begins, so a
  listener that subscribes or unsubscribes during the fire loop
  does not affect the current fire (it takes effect on the NEXT
  `setStatus` call).
- `subscribeAll` fires BEFORE `subscribeToKey`. DeepDive's
  stack-patcher (a `subscribeAll` subscriber) runs first; per-card
  listeners that may read `getStatus()` see the new value either
  way because the map write already completed in step 4.

### Listener safety

Every listener invocation MUST be wrapped in try/catch:

```ts
for (const listener of allListeners) {
  try {
    listener(event);
  } catch (err) {
    // One broken listener must NOT block the rest. The store's
    // job is reliable fan-out, not enforcing listener correctness.
    console.error('[media-status-store] listener threw', err);
  }
}
```

Rationale:

- A crashing listener in surface A must not prevent surface B from
  receiving the event. Without isolation, one buggy effect cleanup
  or one stale closure can desynchronize the whole app.
- `console.error` (not toast) — listener exceptions are developer
  bugs, not user-facing concerns. Production logging will catch
  recurring ones.
- The store does not own listener recovery. A broken listener
  stays broken until the offending surface is fixed; the store
  just keeps fanning out.

This is a CRITICAL invariant (§2 #2 is the publish side; listener
isolation is the fan-out side).

### Read

`getStatus(mediaType, tmdbId)`:

- Returns the latest value if the store has one.
- Returns `null` if no client mutation has populated this key.
- Caller falls back to server DTO when null.

### Snapshot models (binding)

The store supports two distinct snapshot models depending on
subscriber granularity. Both are exposed via `useSyncExternalStore`
in the consumer hooks (§20).

**Model A — per-key snapshots** (used by `useMediaStatus`):

- The `getSnapshot` callback returns `store.getStatus(mediaType, tmdbId)`
  for the specific `(mediaType, tmdbId)` the hook was called with.
- The returned value is `TLibraryStatus | null`.
- Reference identity tracks value identity: each `setStatus` for
  this key replaces the map entry with a new `TLibraryStatus`
  object (step 4 above). `Object.is(prev, next)` correctly returns
  `false` on actual change.
- `useSyncExternalStore` schedules a re-render iff the snapshot
  identity differs from the previous snapshot for THIS key. Events
  for other keys do not produce a new snapshot for this hook.
- The `subscribe` callback registered with `useSyncExternalStore`
  uses `subscribeToKey(libraryId, listener)` so React's
  `getSnapshot` call only re-runs when an event for THIS key
  fires.

**Model B — overlay snapshots** (used by `useMediaStatusOverlay`):

- The `getSnapshot` callback returns the CURRENT VERSION NUMBER
  (a monotonic integer bumped on every successful `setStatus`).
- `useSyncExternalStore` schedules a re-render iff the version
  number changed.
- The version-bump-on-every-write contract is what makes overlay
  consumers observable to React. Mutating the internal map in
  place without bumping the version would leave `useSyncExternalStore`
  unable to detect the change.
- The `subscribe` callback registered with `useSyncExternalStore`
  uses `subscribeAll(listener)`.
- Inside the consumer's render, AFTER `useSyncExternalStore` has
  established the version, the overlay hook reads
  `store.getSnapshot()` (returns the live `ReadonlyMap`) and
  invokes the user-supplied overlay function per item — relying
  on §15's conditional-clone rule to keep unchanged items at the
  same reference.

`getSnapshot()` (the Map-returning method, separate from the
React snapshot callbacks above):

- Returns the internal `ReadonlyMap` reference.
- Reference may stay stable across mutations (the store mutates
  the map in place); change detection is via the version counter
  in Model B, not via Map identity.
- Callers MUST NOT mutate the returned map. TypeScript's
  `ReadonlyMap` is structural, not enforced at runtime — this is
  a documented contract.

### Rollback and no-op suppression

The no-op suppression in step 3 means: writing the SAME status
value a second time fires zero listeners. This is intentional —
it eliminates redundant re-renders.

Consequence for rollback semantics: if `setStatus(optimistic)`
is followed by `setStatus(previous)` and `previous === currently-
stored value`, the rollback `setStatus` is a no-op (the rollback
state happened to match the latest known state).

The store guarantees:

- **Observable state correctness.** After the rollback `setStatus`
  returns, `getStatus()` always returns the rolled-back value.
- **NOT guaranteed:** event delivery for every `setStatus` call.
  No-op writes do not fire events.

Rollback-detection side effects (e.g., a toast "your add was
reverted") MUST use a separate channel — the calling code that
awaits `performLibraryAction` already has the success/failure
result locally. Do not rely on store events to count rollbacks.

## 9. DeepDive Boundary

### Decision

DeepDive does NOT own app-wide status pub/sub anymore.

| Concern | Owner |
|---|---|
| Navigation stack | DeepDive |
| Stack-local cache patching (movie / collection / ranking entries) | DeepDive |
| Back-navigation consistency from `entry.resolvedData` | DeepDive |
| App-wide status pub/sub | MediaStatusStore |
| Per-surface overlay state | MediaStatusStore |
| Inactive/unmounted surface consistency | MediaStatusStore |

### Wiring

`DeepDiveProvider` subscribes to the store on mount via
`subscribeAll`. The listener calls `setStack(prev => applyMovieStatusToStack(prev, event))`.

`updateMovieStatusEverywhere(params)` becomes a thin wrapper:

```ts
function updateMovieStatusEverywhere(params: UpdateMovieStatusParams): void {
  store.setStatus(params);
  // Stack patching happens via the subscribeAll listener above.
}
```

**[AS BUILT]** `subscribeToMovieStatusChanges` has been REMOVED from
`TDeepDiveContext` (Phase E, committed). During Phases A–D it existed
as a compatibility shim wrapping `store.subscribeAll`; all consumers
have since migrated to subscribing to the store directly (parent
surfaces) or to per-card `useMediaStatus` (card surfaces), so the shim
and its legacy event types (`MovieStatusChangeEvent`,
`MovieStatusChangeListener`) are gone. The historical shim shape, for
reference only:

```ts
// REMOVED in Phase E — historical reference only.
subscribeToMovieStatusChanges(listener) {
  return store.subscribeAll((event) => listener({
    tmdbId:    event.tmdbId,
    mediaType: event.mediaType,
    status:    event.nextStatus,
  }));
}
```

### Rationale

Pub/sub was always generic. Hosting it in DeepDive forced every
non-DeepDive surface to import a "DeepDive thing" to listen for
events that aren't really DeepDive's concern. Moving it to the
store cleans the dependency: DeepDive depends on the store; the
store depends on nothing.

### Rejected alternatives

- **Keep pub/sub in DeepDive.** Rejected: doesn't solve the
  "inactive surface" bug class. PeopleExplorer would still need
  to subscribe to DeepDive to receive events about non-DeepDive
  mutations (e.g., Dashboard's bulk move). Wrong layering.
- **Both store and DeepDive expose pub/sub.** Rejected: two
  sources of truth. Surfaces would have to subscribe to both.

### Consequences

- **[AS BUILT]** DeepDive's `TDeepDiveContext` has shrunk to exactly:
  `stack`, `current`, `isOpen`, `push`, `pop`, `clear`,
  `replaceCurrent`, `updateMovieStatusEverywhere` (a thin wrapper
  over `store.setStatus`). `subscribeToMovieStatusChanges` is gone.
- Stack-local patching (`applyMovieStatusToStack`) remains a pure
  function and remains exercised by the unit tests it already has.
- The card-publish helper `useDeepDiveCardSync` (a hook that wrapped
  the per-card `onChange` into a local-patch + publish) was also
  removed in Phase E — its callers (DeepDiveCollectionContent,
  DeepDiveRankingContent) now use the per-card `useTopMovieStoreStatus`
  binding instead. Its pure core `buildStatusFromCardChange` is
  RETAINED (still used by `useTopMovieStoreStatus`) and still unit-
  tested.

## 10. SSR / Client Semantics

### Decision

- Server DTOs (Prisma reads, `/api/movies`, `/api/people`, etc.)
  are the AUTHORITATIVE initial snapshot.
- `MediaStatusStore` is a CLIENT-SIDE MUTATION OVERLAY.
- The store starts empty (in-memory Map, fresh per page load).
- A key acquires a store value only after a client mutation event
  fires for that key.
- Consumer hooks fall back to server DTO fields when
  `getStatus(...)` returns null.

### Rationale

This boundary is the simplest correct model. Server data answers
"what is in the database"; the store answers "what has the user
changed in this tab since loading the page". Anything in between
(client store seeded from server data) duplicates state and
creates a sync question the store was supposed to eliminate.

### Rejected alternatives

- **Server-side hydration into the store at page load.** Rejected:
  every page render would write its slim DTO into the store. The
  store would then be authoritative for all displayed data, not
  just mutations — which is a 10× larger scope, requires SSR
  serialization, and creates a "who's authoritative now" question
  every render.
- **Server pushes mutations to the store via WebSocket.** Out of
  scope (see §17). Server stays authoritative; client overrides
  override only the local session.

### Consequences

- The first render of a surface uses server data exactly as today.
- The overlay activates surgically — only keys touched by client
  mutations are affected.
- Cross-tab divergence is accepted (see §13).

## 11. Bulk Operation Strategy

### Decision

**`setStatusBatch` is NOT in the initial API.** Phase A and beyond
use individual `setStatus` calls. The decision is reviewable after
Phase F based on profiling.

### Rationale

This is a measured tradeoff, not a confident "React handles it."

What React 18 auto-batching DOES solve:

- Multiple `setState` calls inside a single event handler tick
  produce ONE render per subscribed component. Listener-internal
  `setState` calls batch correctly.

What auto-batching does NOT solve:

- The synchronous LISTENER CALL ITSELF runs per `setStatus`. A
  loop of 100 `setStatus` calls fires the listener fan-out 100
  times sequentially.
- If a `subscribeAll` listener does non-trivial work (e.g., a
  surface-level overlay function that iterates 50 items), the
  cost is `100 (setStatus calls) × 5 (subscribeAll listeners) ×
  50 (items per overlay) ≈ 25,000 ops` synchronously within the
  same tick. At a few μs per op, that's ~5–10ms — borderline
  inside a 16ms frame.
- Per-key listeners only fire for matching keys; that part
  scales well.

### Why we still ship without `setStatusBatch`

- The dominant bulk caller today is `handleSaveWatchlistDraft`
  (potentially 100s of items) and `handleBulkMove`. Both are
  triggered by an explicit "Save" button, so a 5–10ms blocking
  tick is acceptable UX (users tolerate brief blocking on
  explicit confirmation actions).
- Adding `setStatusBatch` doubles the event-shape surface and
  forces every listener to handle a batched payload — speculative
  complexity before measurement.
- The API extension is purely ADDITIVE if later required.
  Existing per-item call sites continue to work.

### Profiling expectation

Phase F includes a checklist item: profile
`handleSaveWatchlistDraft` and `handleBulkMove` with 100+ items
post-migration. If the listener-fan-out tick measures consistently
above the 16ms frame budget on representative hardware, add
`setStatusBatch` in a follow-up. Until then, the decision stands.

### Rejected alternatives

- **`setStatusBatch(items: Array<...>)` shipped in Phase A.**
  Rejected: premature complexity before measurement. Adds
  surface area + test cost without proven need.
- **Throttle listener invocation inside the store** (debounce per
  key over a tick). Rejected: introduces nondeterminism — events
  may be coalesced in ways consumers can't predict. Loss of the
  one-event-per-mutation guarantee.

### Consequences

- Dashboard's bulk handlers loop calling `setStatus` per item.
- The first post-migration bulk run should be profiled.
- Listener authors should keep their callbacks lightweight
  (`setState`, ref writes, no heavy computation).

## 12. Event Payload Shape

### Decision

The event type IS:

```ts
type MediaStatusEvent = {
  tmdbId:         number;
  mediaType:      'movie' | 'tv';
  previousStatus: TLibraryStatus | null;
  nextStatus:     TLibraryStatus;
};
```

`previousStatus` is REQUIRED in every event payload. It is `null`
when the store had no prior value for this key (first observed
mutation).

**[AS BUILT]** The legacy `MovieStatusChangeEvent` /
`MovieStatusChangeListener` (from `types/deep-dive.ts`) have been
REMOVED (Phase E, committed). During Phases A–D they existed as a
deprecated compatibility shape paired with
`subscribeToMovieStatusChanges`; with that shim gone and every
consumer on `MediaStatusEvent`, the legacy types were deleted. The
historical shape, for reference only:

```ts
// REMOVED in Phase E — historical reference only.
/** @deprecated Use MediaStatusEvent from types/media-status. */
export type MovieStatusChangeEvent = {
  tmdbId:    number;
  mediaType: 'movie' | 'tv';
  status:    TLibraryStatus;  // = MediaStatusEvent.nextStatus
};
```

### Rationale

- `previousStatus` enables surface-level transition logic ("just
  moved nest → wishlist") without re-reading the store. Cheap to
  include.
- Making it REQUIRED (not optional) keeps event consumers honest:
  every listener sees the full transition.
- The deprecated alias supports per-surface migration in Phase C
  without forcing a single big-bang rewrite.

### Rejected alternatives

- **Keep `MovieStatusChangeEvent` permanently.** Rejected: two
  event types for the same concept invites drift.
- **Make `previousStatus` optional.** Rejected: optionality at the
  publisher (the store) when the publisher always knows the
  previous value is wasted nullability. Consumers that don't need
  it ignore the field.

### Consequences

- All Phase A subscribers (DeepDive stack-patcher) read
  `event.nextStatus`. Phase C–D subscribers may read both.
- Type system flags any consumer reading `event.status` after the
  alias is removed in Phase E.

## 13. Store Persistence Scope

### Decision

- **Survives SPA route transitions.** Provider mounts at
  `(app)/layout.tsx`; the layout persists across `/nest`,
  `/wishlist`, `/people`, `/franchises`, etc. The store ref is
  preserved.
- **Resets on full page reload.** Store is an in-memory ref; a
  hard reload drops it. The next page render starts with server
  DTOs as authoritative again.
- **No cross-tab sync.** A second browser tab's store is
  independent. Mutations in tab A do not appear in tab B until
  tab B reloads.

### Rationale

Matches the existing user mental model: refresh = re-fetch state
from server. SPA navigation = state preserved. Two tabs = two
sessions.

### Rejected alternatives

- **`BroadcastChannel` / `storage` event for cross-tab sync.**
  Out of scope (see §17). Adds complexity for a use case
  (two-tab simultaneous edit) that does not appear in usage
  metrics today.
- **Persist to `localStorage` so reload preserves overrides.**
  Rejected: server is authoritative; on reload the server data
  already reflects committed mutations. Persisting the overlay
  would risk showing rolled-back values on reload after a network
  failure.

### Consequences

- Bounded memory: store grows with unique titles touched in this
  session only. Capped naturally by session length.
- No serialization concerns.
- Cross-tab divergence is documented as accepted user-facing
  behavior — see the cross-tab note below.

### Cross-tab visibility note

Cross-tab divergence is not INTRODUCED by this store — two
browser tabs were already independent before, since each tab's
React state lived in its own process. What the store changes is
the VISIBILITY of that divergence:

- Pre-migration: a mutation in tab A took effect via either a
  `router.refresh()` on that tab (which only refreshed tab A's
  server data) or via a stale in-memory state that resolved on
  the user's next manual navigation.
- Post-migration: a mutation in tab A populates tab A's store
  immediately. Tab B's store has no entry for that key, so tab
  B's overlay shows the pre-mutation server data. The divergence
  persists for the lifetime of tab B (until reload).

Practical effects:

- A user keeping /nest open in two tabs and adding a movie via
  the DeepDive modal on tab A will see the new state in tab A
  immediately, while tab B continues to show stale data until
  refresh. Same as today's behavior, but more obviously
  "incoherent" because tab A reflects the change so clearly.
- Recommendation for surfaces especially prone to two-tab use
  (Dashboard /nest): consider adding a manual "Refresh" affordance
  in a future iteration. Not in scope here; flagged for future
  work in §17.

Cross-tab sync (via `BroadcastChannel` or `storage` events)
remains explicitly OUT OF SCOPE — see §17.

## 14. Hydration Interaction

### Decision

Phase 4 Dashboard fetch-on-miss hydration (`/api/media/{type}/{id}`)
remains in place. The interaction model:

1. DeepDive event fires for a `(tmdbId, mediaType)` not yet in
   Dashboard's `localMedia`.
2. Dashboard's listener (per-card or overlay) sees `getStatus`
   returns the new value but the surface has no item to overlay
   ONTO. Hydration kicks in.
3. Hydration fetches the slim DTO from `/api/media/{type}/{id}`.
4. Hydration writes the DTO into `localMedia` (Dashboard's local
   surface cache).
5. Hydration ALSO calls `store.setStatus(latestEventStatus)` for
   that key. Same-value no-op suppresses listener fire if the
   store already has this value (typically it does — the event
   triggered the hydration).
6. From now on, future status events for this key overlay onto
   the now-resident DTO via the overlay path.

### Rationale

- Hydration owns DTO-level cache enrichment (Dashboard's
  `localMedia` shape).
- Store owns status overlay.
- The two concerns are orthogonal; the interaction is one direction
  (hydration seeds; store overlays).

### Rejected alternatives

- **Make the store own DTOs too.** Rejected: store stays narrow,
  responsibilities clear, types small.
- **Skip hydration and rely on next-page reload.** Rejected:
  regresses Phase 4 UX.

### Consequences

- Hydration code in `dashboard.tsx` stays roughly as today,
  with one change: it calls `store.setStatus` instead of inferring
  from event payload. Easier to reason about.

## 15. DTO Overlay Behavior

### Decision

Overlay helpers are **conditional cloners**:

- If the would-be-overlaid wire fields equal the source item's
  current wire fields → return the SAME reference (no clone).
- If any overlaid wire field differs → clone via object spread
  with the new fields applied.

Reference example:

```ts
function overlayStatusOnMovieFromSearch(
  item: MovieFromSearch,
  s:    TLibraryStatus,
): MovieFromSearch {
  const nextInWatchList = s.inNest || s.inWishlist;
  const nextInWishList  = s.inWishlist;
  if (
    item.inWatchList === nextInWatchList &&
    item.inWishList  === nextInWishList
  ) {
    return item; // no observable change → preserve reference
  }
  return {
    ...item,
    inWatchList: nextInWatchList,
    inWishList:  nextInWishList,
  };
}
```

Same pattern applies to `overlayStatusOnTopMovieItem` (compare
`inLibrary`, `inWatchList`, `inWishList`) - the one overlay helper that
is left in `lib/media-status-overlay.ts`. The function of the example
above and `overlayStatusOnCollectionPart` had no caller and were
removed on 2026-12-18; the example is kept for the pattern.

### Rationale

The "always clone" alternative looks safer but actively destroys
the optimization the store enables:

- `useMediaStatusOverlay` re-runs `items.map(overlay)` on every
  store event (driven by version-bumped snapshot — §8 Model B).
- If every overlay call clones unconditionally, every event
  produces N new object references regardless of whether any
  field actually changed.
- Downstream `memo`'d card components see new references and
  re-render even when their data is unchanged.
- Net effect: 50-card surface × 1 event = 50 forced re-renders
  every time, defeating the per-card optimization that motivated
  the whole architecture.

The conditional-clone rule:

- **Memo-friendly:** unchanged cards keep the same item reference
  → `memo(Card, isEqual)` skips them.
- **Change detection still works:** changed cards get a new
  reference → React reconciler sees the diff and re-renders them.
- **Cost:** 3 field comparisons + 1 spread (in the change branch).
  Negligible.

### Store internal map

The store mutates its internal `Map<string, TLibraryStatus>` in
place (single allocation across the session). React change
detection for overlay subscribers uses the version counter from
§8 Model B — NOT Map identity. Per-key subscribers see new
`TLibraryStatus` object identity per write (§8 step 4 requires
fresh `TLibraryStatus` allocation), which drives their re-renders.

Map mutation in place is correct here because:

1. No consumer reads Map identity directly. They go through
   `useSyncExternalStore` snapshot callbacks (§8 Models A and B).
2. Map identity is not used as a React dependency.

### Rejected alternatives

- **Mutate the DTO in place.** Rejected for the immutability/memo
  reasons above. Performance gain is microscopic; correctness
  risk is real (passes a mutated reference back to React render
  paths that compare by identity).
- **Always clone the DTO.** Rejected: defeats the per-card
  optimization. See rationale above. This was the prior version
  of §15 and is now superseded.
- **Always clone, but rely on downstream `memo` with custom
  `isEqual` to skip.** Rejected: every card now needs its own
  `isEqual` function, every new card author must remember to
  write one, easy to get wrong. The overlay-helper-level
  conditional is in ONE place per shape and impossible to forget.

### Consequences

- Overlay helpers test `===` on each wire field before deciding
  to clone. Implementation is 3–4 lines per helper.
- Test coverage (Phase B, §16): for each overlay helper, assert
  that calling with the SAME wire fields returns the same
  reference (identity check via `toBe(item)`), and that calling
  with DIFFERENT wire fields returns a NEW reference (identity
  check via `not.toBe(item)`).
- Downstream `memo`'d cards skip render correctly without needing
  per-card `isEqual` customization.

## 16. Testing Philosophy

### What IS tested

- **Pure overlay helpers** (`lib/media-status-overlay.ts`) — every
  helper × every status × edge cases (both-false rollback,
  both-true precedence). ~12 tests.
- **Store logic** (`lib/media-status-store.ts`) — set/subscribe/
  unsubscribe, same-value no-op suppression, composite-identity
  isolation (`movie/123` vs `tv/123` independent), event payload
  correctness (previousStatus / nextStatus). ~10 tests.
- **Surface-level integration test** for PeopleExplorer (or
  equivalent) — mount, fire a store event, switch tabs / cards,
  assert the overlay reads the latest status without depending on
  any listener-mounted-at-event-time. The original PeopleExplorer
  repro becomes a regression test.
- **DeepDive stack patch integration** — existing pure-function
  tests (`applyMovieStatusToStack`) remain. Add ONE integration
  test that asserts `store.setStatus` triggers the DeepDive
  stack-patch subscriber correctly.
- **Composite identity collision** — `(123, 'movie')` and
  `(123, 'tv')` round-trip independently through the store.
- **Rollback** — `setStatus(optimistic)` → `setStatus(previous)`
  fires two events with correct `previousStatus`/`nextStatus`
  pairs.

### What is intentionally NOT tested

- **`useSyncExternalStore` semantics** — React platform behavior.
  We trust the platform.
- **Subscription cleanup ordering** — React's effect cleanup order
  is well-defined; we trust it.
- **Provider re-render propagation** — React Context behavior.
- **Per-surface render counts** — implementation detail; brittle.
  Symptom-based: if a surface shows stale data, write a behavior
  test for THAT symptom, not for "how many times did Component X
  render?".
- **Internal map identity** — `getSnapshot()` returning a stable
  reference is an implementation choice; consumers go through
  `useSyncExternalStore` which abstracts it.

### Rationale

Tests that lock in implementation details rot during refactors
without catching real bugs. We test the contract (what callers
observe) not the mechanism. React platform behavior is trusted
because it's covered by React's own test suite and changing it
would surface as a major React version bump we'd evaluate
separately.

### [AS BUILT] Final implementation checklist (end of Phase F)

| Area | State |
|---|---|
| Store logic tests (`media-status-store.test.ts`) | ✅ green |
| Overlay helper tests (`media-status-overlay.test.ts`) | ✅ green |
| Composite-identity tests (`deep-dive-identity.test.ts`) | ✅ green |
| Card-sync builder tests (`deep-dive-card-sync.test.ts` — `buildStatusFromCardChange`) | ✅ green |
| Dashboard sync helper tests (`dashboard-deep-dive-sync.test.ts`) | ✅ green |
| MovieCard fallback tests (`movie-card-with-status.test.ts`) | ✅ green |
| Full unit suite | ✅ 468/468 (31 files) |
| PeopleExplorer migrated (per-card `useMediaStatus`) | ✅ Phase C.1 |
| Dashboard membership-only sync | ✅ Phase C.2 |
| Franchises migrated | ✅ Phase C.3 |
| TopMovies migrated (`useTopMovieStoreStatus`) | ✅ Phase C.4 |
| MovieSearch / DiscoverTrending migrated (`MovieCardWithStatus`) | ✅ Phase C.5 |
| DeepDive movie / collection / ranking migrated | ✅ Phase D.1/D.2/D.3 |
| Compatibility shim + legacy types + `useDeepDiveCardSync` removed | ✅ Phase E |
| Composite identity enforced everywhere (no tmdbId-only status keys) | ✅ audited Phase F |
| PeopleExplorer surface-render regression test (`__tests__/components/people-explorer-status-regression.test.tsx`) | ✅ committed `593edda` |
| Store↔DeepDive integration test (`__tests__/components/media-status-deep-dive-integration.test.tsx`) | ✅ committed `593edda` |
| Bulk fan-out profiling (`scripts/profile-media-status.ts`; worst case ~12–15 ms for 1000 writes → `setStatusBatch` NOT needed, §11) | ✅ committed `593edda` |

## 17. Future Extension Boundaries

### In scope NOW

- Centralized client-side status overlay
- Per-key and global subscription APIs
- Overlay helpers for the three known wire shapes
  (`MovieFromSearch`, `TopMovieItem`, `CollectionPayload.parts`)
- DeepDive integration as publisher + subscriber

### OUT OF SCOPE

These are explicit rejections for the initial migration. Re-opening
any of them requires a new architecture pass.

- **WebSocket / server-sent events for live status updates.**
- **Cross-tab sync** (`BroadcastChannel`, `storage` event).
- **`localStorage` / `IndexedDB` persistence** of the overlay
  across full reloads.
- **Offline mutation queue.** Today's mutations require network;
  the store doesn't change that.
- **React Query migration.** See §18.
- **Generic server-state cache.** The store is for status overlay
  only, not arbitrary server data.

## 18. React Query

### Decision

**React Query is NOT part of this migration.** It is not part of
Phases A–F. It is not a dependency, not a transitive consideration,
not "introduced later in the same effort."

### Reasoning

- **Wrong tool for the problem.** RQ models server queries:
  fetch keyed by URL, cache, invalidate, refetch. The
  fragmentation we're fixing is not about server queries — it's
  about LOCAL optimistic overlay on top of server-rendered initial
  data. Status changes happen WITHOUT a refetch (the API response
  is "ok / failed", not "here's the new status"). Adapting RQ's
  query cache as a generic state store is a misuse.
- **Migration risk.** RQ touches the data-fetching shape of every
  surface (queries, mutations, devtools, hydration). The current
  bug class doesn't justify that blast radius. Doing both
  (MediaStatusStore + RQ) at once would blow change scope wide
  open and obscure which change fixed which behavior.
- **Scope boundary.** This document covers status overlay only.
  RQ would touch fetching, which is a separate concern owned by
  individual API routes + their consumers today. If we ever
  generalize hydration (Phase 4-style) across many surfaces, RQ
  becomes a reasonable candidate for THAT effort — separately,
  with its own architecture document.

### Re-evaluation trigger

After Phase F is complete and stable for one full release cycle,
AND Phase 4-style hydration spreads to a third surface, open a
new architecture pass to evaluate RQ adoption for hydration. Not
before.

## 19. Migration Phases (Binding)

The implementation MUST proceed through these phases in this order.
Phase boundaries are commit boundaries.

| Phase | Scope | Files | Risk |
|---|---|---|---|
| **A** | Provider + store + shim + **Dashboard publish-only**. `MediaStatusProvider`, `createMediaStatusStore` with two-subscription API + version counter, listener isolation, snapshot-iteration safety. `MovieStatusChangeEvent` shimmed via `subscribeAll`. DeepDive's `updateMovieStatusEverywhere` becomes a wrapper that calls `store.setStatus`. Stack-patch subscriber wired (DeepDive subscribes to `subscribeAll`, runs `applyMovieStatusToStack`). Layout mounts the provider above DeepDiveProvider. **AND** Dashboard's `handleMove` / `handleDelete` / `handleSaveWatchlistDraft` / `handleBulkMove` each gain a `store.setStatus(...)` publish call after their existing local mutation (publish-only — overlay consumer migration still happens in Phase C). See "Phase A scope rationale" below. | NEW: `types/media-status.ts`, `lib/media-status-store.ts`, `contexts/media-status-context.tsx`. MOD: `app/(app)/layout.tsx`, `contexts/deep-dive-context.tsx`, `components/dashboard.tsx`. | LOW (back-compat shim covers consumers; Dashboard publishes are additive) |
| **B** | Overlay helpers (with §15 conditional-clone rule) + store tests + overlay tests. | NEW: `lib/media-status-overlay.ts`, `__tests__/unit/media-status-store.test.ts`, `__tests__/unit/media-status-overlay.test.ts`. | NONE (additive) |
| **C** | Migrate parent surfaces. **One commit per surface.** PeopleExplorer FIRST (highest-impact bug). Then Dashboard (consumer-side: per-card overlay + page-level subscribeAll for bucket membership — see §7 "Dual-sync surfaces"), FranchisesDetailPane, MovieSearch, TopMoviesExplorer. Each replaces its bespoke listener / id-arrays / overrides map with the store hooks. | MOD: 5 surface files, one per commit. | MEDIUM per surface |
| **D** | Migrate DeepDive content surfaces. DeepDiveMovieContent uses `useMediaStatus`. DeepDiveCollectionContent + DeepDiveRankingContent: drop bespoke listeners (now redundant with stack-local + overlay); replace local items with overlay. | MOD: 3 deep-dive content files. | LOW |
| **E** | Remove `subscribeToMovieStatusChanges` from `TDeepDiveContext` + the deprecated `MovieStatusChangeEvent` alias. Type system confirms no callers remain. | MOD: `contexts/deep-dive-context.tsx`, `types/deep-dive.ts`. | LOW |
| **F** | Documentation sync + final non-code audit (this phase). Update this doc + `deep-dive-navigation.md` to match as-built. Audit for dead shim references / tmdbId-only matching / stray `router.refresh`. (Integration tests + bulk profiling deferred — see "Phase F as built" below.) | MOD: both architecture docs. | NONE |

**[AS BUILT] Phase status:**

| Phase | State |
|---|---|
| A — provider + store + shim + Dashboard publish | ✅ committed |
| B — overlay helpers + store/overlay tests | ✅ committed |
| Step 0 — canonical wire-mapper consolidation (`statusToWireFields`) | ✅ committed |
| C — parent surfaces (PeopleExplorer, Dashboard, Franchises, MovieSearch/DiscoverTrending, TopMoviesExplorer) | ✅ committed (one commit per surface) |
| D — DeepDive content surfaces (movie / collection / ranking) | ✅ committed (D.1/D.2/D.3) |
| E — shim + legacy types + `useDeepDiveCardSync` removed | ✅ committed |
| F — docs sync + final audit | ✅ this change |

**The MediaStatus migration is functionally complete.** Every surface
reads/writes status through the store; the legacy DeepDive pub/sub
shim is gone; the full unit suite is green.

**Originally deferred from the Phase F scope, now COMPLETED** (commit
`593edda`, after the Phase-F doc sync): the PeopleExplorer surface-
render regression test, the store↔DeepDive integration test, and the
`handleSaveWatchlistDraft` / `handleBulkMove` fan-out profiling (§11).
The profiling found the worst-case bulk fan-out at ~12–15 ms for 1000
writes (under one frame), confirming `setStatusBatch` is not needed.
The pure store/overlay/identity/card-sync unit tests (Phase B) remain
green alongside them.

Rollback strategy is per-commit revert. Each phase commit left
`npx tsc --noEmit` and the full Vitest unit suite green.

### Phase A scope rationale (Dashboard publish-only inclusion)

The original Phase A plan (provider + DeepDive wiring only) had a
gap: between Phase A and Phase C, Dashboard would consume store
events (via the DeepDive shim) without PUBLISHING its own
mutations. A user moving an item via Dashboard's `handleMove`
during that window would NOT propagate to other surfaces — they'd
miss the update until the next route navigation.

This is a temporary regression that the architecture should avoid
introducing. Phase A includes Dashboard's publish-only wiring
specifically to prevent it:

- `handleMove`, `handleDelete`, `handleSaveWatchlistDraft`,
  `handleBulkMove` each gain ONE additional line — `store.setStatus({...})`
  after their existing local-state mutation.
- These calls are write-only at this phase: Dashboard does not
  yet read from the store via overlay/per-card hooks (Phase C
  introduces consumption).
- Dashboard's existing Phase 3 `subscribeToMovieStatusChanges`
  listener KEEPS working through the back-compat shim that wraps
  `store.subscribeAll`.
- Result: by the end of Phase A, all paths publish to the store
  AND all existing subscribers (Dashboard, DeepDive, etc.) keep
  consuming via the shim. No regression window.

This couples Dashboard's `dashboard.tsx` into Phase A but keeps
the changes surgical (4 added lines). Worth it to avoid the
inter-phase regression.

## 20. Hook Contracts (Binding Signatures)

```ts
// contexts/media-status-context.tsx

export function MediaStatusProvider(props: { children: ReactNode }): JSX.Element;

export function useMediaStatusStore(): MediaStatusStore;

/**
 * Per-item subscription. Re-renders the calling component ONLY when an
 * event matches the given (mediaType, tmdbId). Returns the latest
 * store value, or the fallback when the store has none. Mandatory for
 * cards inside large lists (>50 items).
 *
 * Implementation: wraps `useSyncExternalStore` with
 *   subscribe:    (notify) => store.subscribeToKey(libraryId, notify)
 *   getSnapshot:  () => store.getStatus(mediaType, tmdbId)
 * Snapshot identity per §8 Model A — `TLibraryStatus | null`. New
 * object reference on every store write for this key drives React's
 * Object.is-based change detection.
 */
export function useMediaStatus(
  mediaType: 'movie' | 'tv',
  tmdbId:    number,
  fallback?: TLibraryStatus,
): TLibraryStatus | null;

/**
 * Surface-level overlay. ONE subscription per surface. Re-renders the
 * calling component on EVERY store event, regardless of which key
 * changed. Use only for small lists (≤50 items). `overlay` is a pure
 * function that produces a new item with status applied OR returns
 * the same item reference when wire fields are unchanged (§15
 * conditional-clone rule).
 *
 * Implementation: wraps `useSyncExternalStore` with
 *   subscribe:    (notify) => store.subscribeAll(notify)
 *   getSnapshot:  () => store.getVersion()      // monotonic int
 * Snapshot identity per §8 Model B — bare version number drives
 * React's change detection. After version observed, hook reads
 * `store.getSnapshot()` (the Map) and runs `items.map(overlay)`.
 * Conditional clone in `overlay` preserves item identity for
 * unchanged rows so downstream `memo`'d cards skip render.
 */
export function useMediaStatusOverlay<T extends { tmdbId: number; mediaType: 'movie' | 'tv' }>(
  items:   T[],
  overlay: (item: T, status: TLibraryStatus) => T,
): T[];
```

### Implementation note: snapshot models in practice

The two hooks use `useSyncExternalStore` differently:

- `useMediaStatus` (Model A) — change detection is **per-key
  value identity**. The store-side write replaces the Map entry
  with a fresh `TLibraryStatus`; the hook's snapshot is that
  value. Trivially correct, no version counter needed at this
  hook layer.
- `useMediaStatusOverlay` (Model B) — change detection is the
  **monotonic version counter** exposed by the store. The actual
  data is then read from `store.getSnapshot()` (the live Map)
  in the hook body after the version observation. Without the
  version counter, mutating the Map in place would be invisible
  to React.

Implementing this without the version counter (e.g., relying on
"new Map on every write") is rejected: O(N) copy on every mutation
in a store with potentially 10K+ keys is unacceptable.

## 21. Open Questions / Unresolved Items

None. All previously open questions are resolved above with binding
decisions. Re-opening any of them requires a new architecture pass
and an update to this document.

## 22. Readiness for Implementation

This architecture is implementation-ready. The next pull request
should be Phase A as defined in §19.

### Pre-implementation checklist

- [x] All 13 originally-open questions resolved (§5, §6, §7, §9,
      §10, §11, §12, §13, §14, §15, §16, §17, §18).
- [x] Risk-review refinements applied:
      - §7 — three-tier overlay strategy + Dashboard dual-sync;
        virtualization called out as the >1000-item prerequisite.
      - §8 — listener isolation (try/catch per listener);
        listener-set snapshotting before iteration; two snapshot
        models documented explicitly (per-key value identity vs
        version-counter); no-op suppression and rollback
        semantics clarified.
      - §11 — bulk-operation cost made explicit; profiling
        expectation added; `setStatusBatch` still deferred but
        with measurable trigger.
      - §13 — cross-tab visibility note added.
      - §15 — conditional-clone overlay rule (not always-clone);
        memo-friendly contract.
      - §19 — Phase A expanded to include Dashboard publish-only
        wiring to avoid the inter-phase regression window.
      - §20 — hook implementations tied to the two snapshot
        models explicitly.
      - §4 — store API extended with `getVersion()`.
- [x] Binding hook signatures defined (§20).
- [x] Binding store API defined (§4).
- [x] Phase order and per-phase scope defined (§19).
- [x] Invariants enumerated (§2).
- [x] Out-of-scope items explicitly listed (§17).
- [x] Testing philosophy committed (§16).

Implementation may begin.

## 23. Failure, Security, Consistency, and Operational Review

This section hardens the runtime behavior of the architecture defined
above. It introduces NO new decisions and reopens NO resolved ones —
every behavior here is a consequence of the binding decisions in §1–22.
Cross-references use `§N` to point back at the binding source.

### 23.1 Failure paths / recovery

**Failed `performLibraryAction`.** The mutation publisher
(card hover-overlay Add, DeepDive movie content's `useLibraryAddActions`,
Dashboard's `handleMove`/`handleDelete`/bulk handlers) follows the
optimistic flip + rollback pattern:

1. `setStatus(optimistic)` writes the optimistic value into the
   store, fires listeners (§8).
2. `await performLibraryAction(...)` round-trips to the server.
3. On `ok: false` (HTTP error, validation failure, auth expiry):
   `setStatus(previous)` — the caller's pre-flip captured value.
   Listeners fire with `previousStatus = optimistic`,
   `nextStatus = previous`. All consumers roll back together.
4. On `ok: true`: no further store action — the optimistic value
   IS the new authoritative client value. Server-side row state
   matches.

Failure UX: a destructive toast surfaces server failures (existing
behavior, not introduced here). The store-side rollback is silent.

**Same-value rollback no-op (§8 Rollback subsection).** If
`previous === currently-stored value` the rollback `setStatus` is a
silent no-op. This is correct — observable state (the value
returned by `getStatus`) is the rolled-back value either way; no
event fires because nothing observable changed. Surface logic that
needs to react to "rollback happened" must use the
performLibraryAction promise result directly, not the store's
event stream.

**Failed hydration / fetch-on-miss (§14).** Dashboard's per-card
fetch of `/api/media/{type}/{id}` on event-for-unknown-key is
best-effort:

- Fetch failure → `localMedia` is not augmented; the user sees a
  card missing for THIS event but every OTHER surface (DeepDive,
  /discover, /people) still has the correct overlay because they
  already have the item or fetch independently. No app-wide
  breakage from one surface's fetch failure.
- Store state for that key is set independently by the original
  publisher; the missed hydration only affects whether the card
  RENDERS in Dashboard's list, not whether the status is known.
- Recovery: next route navigation re-fetches server data;
  Dashboard re-derives `localMedia` from server, picks up the
  row.

**Stale optimistic UI during slow network.** The store reflects the
optimistic value immediately; the badge flips in <1 frame. The
spinner / busy state on the card itself (`TopMovieCard`'s `busy`
state) gates duplicate clicks until `performLibraryAction` resolves.
If the user navigates away mid-flight:

- Optimistic value remains in the store.
- The `performLibraryAction` promise still resolves; on failure
  the publisher's `setStatus(previous)` rollback still fires.
- Listeners on other mounted surfaces still receive the rollback.
- The originating surface is unmounted by then — its setState
  call after rollback is a React 18 silent no-op.

**Race ordering — optimistic → rollback → later hydration.**
Sequence on Dashboard for an item NOT yet in `localMedia`:

1. T0: External publisher (DeepDive) fires `setStatus(optimistic)`.
2. T1: Dashboard's `subscribeAll` listener observes the event,
   detects no `localMedia` entry, starts hydration fetch.
3. T2: External `performLibraryAction` fails.
4. T3: External publisher fires `setStatus(previous)` — rollback.
5. T4: Dashboard's listener observes the rollback. The hydration
   fetch from T1 may still be in flight.
6. T5: Hydration resolves.

Resolution (see §14, Phase 4): hydration completion checks the
latest store value BEFORE inserting into `localMedia`. If the
latest stored value is the rolled-back "both false" (item now not
in library), Dashboard does not insert. Other surfaces observed
the same rollback at T3 and reflect the original (pre-T0) state.

**Duplicate-click suppression.** Out of scope for the store. Each
card primitive (`TopMovieCard`, `MovieCard`) tracks its own
in-flight `busy` state and disables its action buttons until the
single `performLibraryAction` resolves. The store does not
de-duplicate at the mutation layer because deduplication
requires knowing the request shape (which the store has no view
into) and because optimistic flicker from rapid double-publish
self-cancels via the same-value no-op.

**Listener exception isolation (§8 Listener safety).** A listener
that throws cannot break other listeners. The store's `setStatus`
wraps each listener invocation in try/catch and logs to
`console.error`. The failed listener stays subscribed; if it
throws on every event, it logs on every event. Recovery is
developer-side (find and fix the broken listener); the store
does not auto-unsubscribe.

**What the user sees during failure.** Existing destructive toasts
(from `performLibraryAction`'s caller) surface the failure.
Visible badge state matches the rolled-back value. No
half-flipped state persists.

**What remains server-authoritative.** Section §10. Server DTOs
are the initial snapshot on every fresh page load. The store
overlays only client-session mutations. A failed mutation has
no server-side effect (server returned an error before
committing); on next page load the server state is unchanged
from before the optimistic attempt.

**MediaStatusStore session-consistency guarantee.** Within a
single SPA session, after every `setStatus` returns:

- `getStatus(mediaType, tmdbId)` returns the latest written value
  for that key (or the value before the rollback if rollback was
  a no-op).
- All `subscribeAll` listeners have been invoked once with the
  event (zero times in the no-op case).
- All `subscribeToKey(libraryId, …)` listeners for that key have
  been invoked once.
- The version counter (Model B, §8) has incremented exactly once
  (zero times in the no-op case).

These are the only consistency guarantees the store provides.
Cross-tab, cross-session, and post-reload consistency are NOT
guaranteed (§10, §13).

### 23.2 Security / auth / abuse

**MediaStatusStore is NOT a security boundary.** Repeat: the store
holds untrusted client memory. It can be inspected, modified, or
forged through DevTools. Application correctness MUST NOT depend
on store contents being legitimate.

**Store does not create or validate `UserMedia` rows.** The store
operates exclusively on `TLibraryStatus` shape (`{ inNest,
inWishlist }`) keyed by composite identity. It has no knowledge
of `mediaItemId`, `userMediaId`, ownership, session, or any DB
constraint. Mutations to the store are pure UI overlay writes.

**All real mutations go through authenticated API routes.** Every
`setStatus` call is accompanied (in the caller) by a
`performLibraryAction` POST/PATCH/DELETE to one of the
authenticated `/api/movies/...` routes. Server-side:

- `getServerSession` enforces a logged-in session on every
  mutation route. 401 on missing/expired session.
- Ownership: `UserMedia` rows are keyed by `userId`; queries and
  upserts always scope by `session.user.id`.
- Uniqueness: `UserMedia` has a `(userId, mediaItemId)` unique
  constraint preventing duplicate rows from racing optimistic
  flips.
- Bucket semantics (`inWishList` toggle, watchlist diff) are
  validated server-side.

**Optimistic overlay is NOT proof of ownership.** A surface that
reads `getStatus(...)` and shows "In Nest" is rendering a UI
hint, not a permission check. Any feature that gates behavior on
ownership (e.g., a Delete action) MUST query the server or rely
on server-supplied DTO state, not the store.

**Expired session / OAuth expiry during mutation.** Behavior:

1. Publisher fires `setStatus(optimistic)`.
2. `performLibraryAction` hits a 401 because the session expired.
3. The action's caller MUST treat 401 the same as any other
   failure: fire `setStatus(previous)` to roll back optimistic
   state.
4. The action MAY surface a redirect-to-login affordance via
   toast/global handler (existing behavior, not introduced here).
5. Store state for that key returns to the pre-mutation value.

The store cannot detect 401 directly because it does not call
the network. The caller is responsible for rolling back on
auth failure as on any other failure.

**Malicious client-side store mutation.** A user opening DevTools
and calling `store.setStatus({ tmdbId: 999, mediaType: 'movie',
status: { inNest: true, inWishlist: false } })` will:

- Briefly show "In Nest" badge on their own client.
- Server state is unaffected.
- Next page reload returns the server DTO; overlay forgets the
  injected value.
- No data leakage — overlay touches only the client's own UI.

This is the same threat model as today's `localMedia`/`items[]`
client state. The store changes nothing.

### 23.3 Data consistency / DB invariants

**Database is the source of truth.** The store is an in-session
client overlay. On a full reload (§13) the store is empty; the
next render reads server DTOs.

**Composite identity (§2 #1, §4).** Mandatory at the store API
boundary — `setStatus` requires both `tmdbId` and `mediaType`.
There is no API surface that accepts `tmdbId` alone. All store
keys are produced by `buildLibraryId(tmdbId, mediaType)`. The
existing `__tests__/unit/deep-dive-identity.test.ts` covers the
collision case (movie/123 ↔ tv/123 isolation); §23.7 adds the
store-layer regression test.

**No `tmdbId`-only writes anywhere in the system.** Every existing
publisher (DeepDive card surfaces via the per-card `useTopMovieStoreStatus` binding [formerly `useDeepDiveCardSync`, removed in Phase E], Dashboard
bulk handlers, etc.) already supplies both fields per Phase 6 +
Phase 7 work. The store API shape enforces this at compile time
for new publishers.

**UserMedia uniqueness / bucket constraints remain server-side.**
The store does not enforce uniqueness. Two concurrent
`setStatus({ ..., inNest: true })` calls for the same
`(userId, mediaItemId)` would both succeed at the store layer
(idempotent — second call is a same-value no-op per §8). The
authoritative uniqueness check is the server's Prisma constraint;
failure surfaces as a 409/500 → caller rollback per §23.1.

**Hydration never overwrites store ownership semantics (§14).**
Phase 4 Dashboard hydration calls `store.setStatus(latestEventStatus)`
after inserting the fetched DTO into `localMedia`. The store's
same-value no-op suppression (§8) prevents a double event if the
store already holds the value that triggered the hydration. The
store owns status; Dashboard's `localMedia` owns DTO presence.
Disjoint responsibilities.

**Store never owns canonical DTO data.** Title, poster, release
date, runtime, cast, etc. are NOT in the store. The store value
type is exactly `TLibraryStatus = { inNest, inWishlist }`. DTO
data lives in surface-local caches (`Dashboard.localMedia`,
DeepDive `entry.resolvedData`, `useTopMovies` items, etc.) and
on server-rendered initial pages. The store is intentionally
small.

### 23.4 External APIs

**Store does not call external APIs.** The store is pure in-memory
JS — no `fetch`, no TMDb, no OAuth, no SMTP. It cannot fail with
a network error.

**Hydration ownership stays with the caller (§14).** Dashboard's
fetch-on-miss path calls `/api/media/{type}/{id}` directly from
the Dashboard listener. The store is the publisher of the EVENT
that triggers hydration, but it has no knowledge of the fetch.

**TMDb failure cannot corrupt store state.** TMDb is reached only
through server routes (`/api/movies/[id]`, `/api/media/...`,
collection routes, ranking routes). A TMDb upstream failure
surfaces as a 5xx from the relevant API route, which becomes a
caller-side failure in the surface that initiated the fetch. The
store remains unchanged from a TMDb 5xx — no `setStatus` call
fires because the surface never reached the optimistic-mutation
path.

**OAuth / session expiry → caller-driven rollback.** See §23.2.
The store does not observe auth state; the caller does.

**External API failure degrades to stale server DTOs.** If a
hydration fetch fails:

- Dashboard's `localMedia` lacks the new row → user does not see
  it in /nest until next route navigation re-fetches server
  state.
- DeepDive's `entry.resolvedData` lacks the new fetch → DeepDive
  shows its loading/error state per §8 fetch effect (DeepDive
  has its own error UX).
- Other surfaces that already have the item in their server DTO
  continue to overlay correctly.

The user-visible degradation is bounded: the failing surface
shows its existing error state; siblings stay correct.

**SMTP / webhooks / notifications are OUT OF SCOPE.** The store
does not emit any cross-boundary side effect. Listeners stay
inside the React tree. No external system observes store events.

### 23.5 Operational readiness / deployment

**No database migration required.** The store is client memory.
Phase A ships zero schema changes. Phase A through F ship zero
schema changes.

**No persistent browser storage.** The store does not write to
`localStorage`, `sessionStorage`, `IndexedDB`, `Cache`, or
`Cookies`. State resets on full reload (§13).

**No backup implications.** No persisted state means no backup
scope change.

**No schema migration risk.** Same as above.

**Rollback strategy is commit-based (§19).** Each phase is a
single commit (or per-surface commits within Phase C). Reverting
a commit unmounts the changes; existing surfaces revert to their
pre-migration behavior. Phase A specifically can revert to the
legacy DeepDive pub/sub by reverting the three Phase A commits;
the back-compat shim (§9) means consumers do not break during
the revert.

**Deployment risk is UI/runtime behavior only.** No server
behavior changes in Phases A–F. The risk surface is exclusively:
client-side re-render cost, listener invocation correctness, and
overlay output identity. Each is covered by per-phase validation
(`npx tsc --noEmit`, Vitest suite, manual repros per §23.7).

**Store memory growth is bounded by touched ids during the SPA
lifetime (§13).** Each `setStatus` call adds at most one Map
entry. Entries are tiny (~50 bytes: key string + `TLibraryStatus`
object). Practical ceiling: a user touching 10K unique titles in
one session uses ~500KB of store memory. Bounded by user
activity per session; no eviction needed.

**Virtualization is the scaling strategy for very large mounted
surfaces (§7).** Per-card subscriptions reduce update fanout but
do not bound mount-time cost. Surfaces that may mount 1000+
cards simultaneously (Dashboard /nest at full library scale,
PeopleExplorer Filmography for prolific actors) require viewport
virtualization in a future phase. This is flagged in §7 and is
NOT in scope for Phase A–F.

**Listener cleanup expectations.** Every `subscribe*` returns an
unsubscribe function (§4). Consumer hooks (`useMediaStatus`,
`useMediaStatusOverlay`) wire the unsubscribe to
`useSyncExternalStore`'s subscribe-effect cleanup. Component
unmount → effect cleanup → unsubscribe. The store's internal
listener Set drops the reference.

**Empty listener-set cleanup expectations.** When the last
listener for a key unsubscribes from `subscribeToKey`, the
store's per-key listener map MUST drop the empty Set entry to
prevent unbounded growth on long sessions. This is an
implementation requirement; the store test (Phase B) asserts
it via inspecting the internal map size after subscribe →
unsubscribe round trip.

**Version-counter correctness expectations.** The version counter
(§4, §8 Model B) MUST increment exactly once per non-no-op
`setStatus` call, BEFORE listener fire. No-op `setStatus` calls
MUST NOT increment the version. The store test (Phase B)
asserts both.

**Runtime profiling expectations after Phase F.** Per §11, profile
`handleSaveWatchlistDraft` and `handleBulkMove` with 100+ items
on representative hardware. Target: total listener fan-out tick
≤16ms. If exceeded, file a follow-up for `setStatusBatch`. Other
profiling (DeepDive Back navigation latency, overlay re-render
cost on small surfaces) is optional and triggered only by user
complaints.

### 23.6 UX edge cases

**Slow mutation.** Badge flips immediately (optimistic). Card's
`busy` state shows spinner until the network resolves. User
cannot double-click the same action button (busy gate).

**Failed mutation.** Badge flips back (rollback via §23.1).
Destructive toast surfaces the error. No half-flipped state
persists.

**Duplicate clicks.** Each card's `busy` state suppresses
duplicate invocations of its OWN action handler. The store's
same-value no-op (§8) absorbs duplicate `setStatus` calls if
they somehow reach it. No duplicate `performLibraryAction` POSTs
unless explicitly bypassed.

**Bulk operations.** Per §11, `handleSaveWatchlistDraft` and
`handleBulkMove` fire `setStatus` per affected item.
React 18 auto-batching coalesces setState calls inside listeners.
Acceptable UI latency for explicit Save button actions. Profile
required (§23.5) to confirm.

**Cross-tab divergence (§13).** Tab A's mutation does not appear
in tab B until tab B reloads. Accepted. Not introduced by the
store; made more visible by it. No mitigation in scope.

**Hard reload resets overlay (§13).** On reload, store is empty.
Server DTOs render. Any prior client-only optimistic value is
lost (this is correct — successful mutations are also persisted
server-side and reappear in server DTOs; failed mutations rolled
back and are correctly absent).

**Stale secondary-tab behavior (§13, §23.5).** Per cross-tab note.
Surfaces especially prone to multi-tab use (Dashboard /nest) MAY
add a manual Refresh affordance in a future iteration. Not in
scope for Phase A–F.

**Newly hydrated item ordering (§14).** Phase 4 hydration inserts
the new row at the top of `localMedia` (no server-sort
reconstruction). Per the original Phase 4 spec, this is the
documented behavior. The user's current sort (e.g., date added
desc) typically agrees with "top" placement; other sorts may
need a re-sort on next interaction.

**Optimistic flicker.** None expected for steady-state operations.
The conditional-clone overlay rule (§15) prevents re-renders of
unchanged cards. Per-card subscriptions only re-render the
affected card.

**Large-list responsiveness.** Per-card subscriptions keep
update cost O(affected) not O(rendered). Virtualization (out of
scope, §7 Large tier) is the scaling strategy beyond 1000
mounted cards.

**Virtualization interaction with per-card subscriptions.** When
a card scrolls out of the viewport and is unmounted by the
virtualizer, its `useSyncExternalStore` cleanup fires →
`unsubscribe()` → listener Set drops the reference. When it
scrolls back in, fresh mount re-subscribes. This is the
correct contract and requires no special store-side handling.

### 23.7 QA / release checklist

#### Before implementation (Phase A pre-flight)

- [ ] Implementer has read §2 (Invariants) end to end.
- [ ] Implementer has read §6 (Loop Prevention) and understands
      that listeners NEVER call `setStatus`.
- [ ] Implementer has read §8 (Store Semantics) including
      listener-set snapshotting + try/catch isolation.
- [ ] Implementer has read §15 (DTO overlay conditional clone)
      and understands the memo-friendliness rationale.
- [ ] Implementer has read §20 (Hook Contracts) including the
      Model A vs Model B snapshot distinction.
- [ ] Code review trigger: any new `setStatus` call from inside a
      `subscribe*` callback is REJECTED.
- [ ] Code review trigger: any new store API consumer using
      `tmdbId` without `mediaType` is a type error and REJECTED.

#### Before release (post-Phase-F gate)

- [x] Bulk profiling completed (§11, §23.5): `handleBulkMove` and
      `handleSaveWatchlistDraft` measured with 100+ items on
      representative hardware; tick budget ≤16ms. Done 2026-05-30 with
      `scripts/profile-media-status.ts` (the real store in Node, 100 /
      500 / 1000 writes): worst case ~12-15 ms for 1000 writes, see
      "[AS BUILT] Phase status" in §19.
- [ ] All rollback flows verified (§23.1): induce a network
      failure on at least one card-Add path per surface, confirm
      badge rolls back and toast surfaces.
- [ ] Cross-surface sync verified: each manual scenario in §23.7
      manual list below executes correctly.
- [ ] DeepDive Back-navigation verified: ranking → movie →
      collection → Add → Back through layers → all layers show
      correct badges (Phase 7 regression check).
- [ ] PeopleExplorer inactive-tab scenario verified (the
      motivating bug for this entire architecture).
- [ ] Dashboard bucket-membership verified (per §7 Dual-sync):
      item moved out of /nest's bucket disappears from
      `localMedia`; item moved into /nest's bucket appears via
      hydration.
- [ ] Composite identity verified: a single tmdbId shared by
      movie + TV does not cross-talk in the store, in any
      listener, in any overlay.

#### Manual QA scenarios

These reproduce the bug classes the architecture is designed to
prevent. Each MUST pass before release.

1. **movie → collection → movie → back**: Open any movie in
   DeepDive → open its franchise → open another movie in the
   franchise → click Back twice. Each layer shows correct
   cached content with correct badges.
2. **Dashboard move / remove**: On /nest, use MediaDetails Move
   to send an item to Wishlist. Item disappears from /nest grid
   immediately. Open same item via DeepDive elsewhere — shows
   "In Wishlist" status.
3. **PeopleExplorer inactive Filmography**: Open person A's
   Filmography. Switch to person B. Add a movie from a DeepDive
   pushed from person B's Filmography. Switch back to person A's
   Filmography (without remounting). If person A's filmography
   includes the just-added movie, badge shows correct status.
4. **Cross-surface sync**: With DeepDive open on a movie, add
   from inside DeepDive. Close DeepDive. /nest grid (or other
   relevant surface) reflects the change without `router.refresh`.
5. **Rollback after failed mutation**: Simulate a network failure
   (DevTools throttle to offline) on an Add action. Badge
   optimistically flips, then rolls back when the request
   fails. Destructive toast appears.
6. **movie/tv same tmdbId collision**: Construct a test scenario
   where a movie and a tv show share a numeric tmdbId (use
   `87108`: movie *Few Options* and series *Chernobyl*).
   Mutating one does not affect the other in any UI surface.
7. **Long DeepDive stack navigation**: Push 5–6 layers deep
   (ranking → movie → collection → movie → collection → movie).
   Back-button to first layer. Each pop reveals fresh cached
   content with correct badges. No stale cards.

## 24. Production-Review Readiness Statement

This architecture is production-review ready as of this document
revision. §23 documents the binding runtime/operational behavior
that follows from §1–22's binding design decisions. Both layers
together constitute the complete implementation contract for
Phase A.

Future production-readiness updates (post-Phase-F profiling
results, observed UX edge cases not anticipated here, new manual
QA scenarios) append to §23 without reopening §1–22.
