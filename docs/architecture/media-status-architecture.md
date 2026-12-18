# Media status architecture

> How the library status of a title - in Nest, in Wishlist, in neither -
> is kept in step across every surface of the signed-in app. Companion
> document: `docs/architecture/deep-dive-navigation.md`.
>
> Section numbers are stable, because code comments and other documents
> cite them. The numbers 12, 13 and 18 to 22 are not used.

## 1. Purpose and terms

A single in-memory store, mounted once at the `(app)` route group
layout, owns app-wide client-side media-status overlay state. Every
surface that displays library status reads it from this store. Every
surface that changes library status publishes to this store via a single
`setStatus` call. DeepDive is one publisher and one subscriber among
many; its private stack-local mirror remains its responsibility.

The store eliminates the "inactive / unmounted surface misses the event"
class of bugs: the latest status is discoverable on mount through the
same hook a consumer already uses to render.

- **overlay** - merging the latest `TLibraryStatus` of the store onto a
  server DTO to produce what is rendered. It neither fetches nor
  publishes.
- **wire fields** - the status fields of the server DTOs (`inLibrary`,
  `inWatchList`, `inWishList`), distinct from the app's canonical
  `TLibraryStatus = { inNest, inWishlist }` (`types/library-status.ts`).
  The translation happens at the overlay boundary.
- **surface-local cache** - a surface's own DTOs (`localMedia` and
  `detailsCache` of the list pages, the items of a Top page, the parts
  of a franchise). **stack-local cache** - DeepDive's `resolvedData` on
  each entry of its stack. The store sees neither.
- **publisher** - code that calls `setStatus` after a user action;
  **subscriber** - code that reads the store. A subscriber never
  publishes (§6).

## 2. Invariants

These invariants are LOAD-BEARING. Violating any of them is a bug.

1. **Composite identity.** Media identity is `(mediaType, tmdbId)`.
   Store keys are produced by `buildLibraryId(tmdbId, mediaType)`
   exclusively. No code path produces a store key from `tmdbId` alone.
2. **Listeners never call `setStatus`.** Listeners observe and patch
   their own local state; publishers - user actions - are the ONLY
   callers of `setStatus`. See §6.
3. **Server data is authoritative on first paint.** The store starts
   empty, and the overlay takes effect only after a client mutation has
   populated a key. See §10.
4. **Overlays clone; they do not mutate.** A new object when a field
   changes, the same reference when nothing does. See §15.
5. **No `router.refresh` for status sync.** The store is how another
   surface learns a status. Where `router.refresh` is called - the list
   pages, the counters bar, the watchlist toggle of the details pane,
   the franchise pane, the folder import - it brings up to date server
   data the store does not model: the cached snapshot of `/nest` and
   `/wishlist` (so that browser Back cannot restore a stale list), the
   server-computed progress of a franchise, the result of an import. A
   new `router.refresh` has to be justified the same way.

## 3. Module layout

| File | Role |
|---|---|
| `types/media-status.ts` | `MediaStatusEvent`, `MediaStatusListener`, `MediaStatusStore`. No React |
| `lib/media-status-store.ts` | `createMediaStatusStore()` - pure factory. No React |
| `lib/media-status-overlay.ts` | `statusToWireFields`, the canonical status-to-wire mapper, and the overlay helper `overlayStatusOnTopMovieItem`. No React |
| `contexts/media-status-context.tsx` | `MediaStatusProvider`, `useMediaStatusStore`, `useMediaStatus`, `useMediaStatusOverlay`. The React boundary |
| `components/top-movies/use-top-movie-store-status.ts`, `components/movie-card-with-status.tsx` | The per-card bindings of a ranking card and of a search card |
| `lib/deep-dive-card-sync.ts`, `lib/dashboard-deep-dive-sync.ts` | Pure helpers: a card's change as a status; bucket membership and the fetched row of the list pages |

`MediaStatusProvider` is mounted in `app/(app)/layout.tsx` ABOVE
`DeepDiveProvider`, which subscribes to the store when it mounts.

## 4. Store API

The binding types are in `types/media-status.ts`.

| Member | Contract |
|---|---|
| `getStatus(mediaType, tmdbId)` | The latest status of the key, or `null` when no client mutation has populated it - the caller then falls back to its server DTO |
| `setStatus({ tmdbId, mediaType, status })` | The single mutation entry point. Writing the same value again is a silent no-op (§8) |
| `subscribeToKey(libraryId, listener)` | Fires only for that key. Returns an unsubscribe function |
| `subscribeAll(listener)` | Fires for every real write. Returns an unsubscribe function |
| `getVersion()` | Monotonic counter, bumped on every real write; what overlay subscribers observe (§8) |
| `getSnapshot()` | The live status map, read-only by contract. Its reference is the same across writes: change detection goes through `getVersion()`, never through Map identity |

The event is `{ tmdbId, mediaType, previousStatus, nextStatus }`.
`previousStatus` is REQUIRED and is `null` when the store had no value
for the key: a listener can react to a direction ("from Nest to
Wishlist") without reading the store again. There is no batch write
(§11).

## 5. Subscription model

Two subscription modes, each with one hook over it:

| Store API | Hook | Mandatory for |
|---|---|---|
| `subscribeToKey` | `useMediaStatus(mediaType, tmdbId, fallback?)` - the store value, else `fallback`, else `null`; re-renders only on an event for THIS key | Cards in every list of more than 50 items |
| `subscribeAll` | `useMediaStatusOverlay(items, overlay)` - one subscription per surface; re-renders on EVERY event and maps `overlay` over the items | - (allowed only up to 50 items) |

`subscribeAll` is also used without a hook by the two subscribers that
patch a cache of their own: DeepDive's stack (§9) and the list pages
(§7, §14).

**Why two modes.** A library holds from 10 to 10,000+ titles. With one
subscription for everything, every event costs a selector evaluation per
mounted consumer - `O(events × consumers)`; per-key subscriptions make
it `O(events × affected cards)`. Selector-based subscriptions were
rejected: no use case beyond "this key" and "anything".

**The threshold of 50** is the upper end of the small lists of this app.
It is a contract for review, not a runtime check. A surface near the
boundary may use either mode; it states the choice in a comment, with
the number of items it expects.

On the server render the store is empty, so both hooks return what the
caller gave them, and the first client render matches.

## 6. Loop prevention

**Listeners NEVER call `setStatus`.** No exceptions.

A listener that publishes creates a cycle: `setStatus` → listeners →
`setStatus` → ... The same-value no-op (§8) breaks it only when nothing
changes; a listener that derives a new status from an event would loop
indefinitely. With this rule the store needs no cycle detection, and one
user action is exactly one publish.

Publishers are user actions: a card's add (`publishChange` of
`useTopMovieStoreStatus`, `FilmoCard`, the franchise pane), the
`applyOptimistic` a surface gives to `useLibraryAddActions`
(`lib/use-library-add-actions.ts`), DeepDive's
`updateMovieStatusEverywhere` (§9), and move, delete and bulk move on
the list pages (`publishStatus` in `components/dashboard.tsx`) - each
with its rollback. Undo is offered by the success toast of an add and
of the move of one title; a delete and a bulk move have none
(`FEATURES.md` § 2).

A listener touches only its own state: React setters, refs, a fetch of
its own data.

## 7. Overlay strategy

Three tiers, by the number of items mounted at the same time:

| Tier | Items | Binding | Additional requirement |
|---|---|---|---|
| Small | ≤ 50 | `useMediaStatusOverlay`, or per card | - |
| Medium | 50 - 1000 | per-card `useMediaStatus` | - |
| Large | 1000+ | per-card `useMediaStatus` **+ viewport virtualization** | virtualization is a PREREQUISITE; per-card hooks alone do not solve the cost of the mounted tree |

"Mounted at the same time" means in the DOM: a virtualized list that
mounts about 30 cards is Medium whatever the size of its data.

**Why.** A list-wide overlay over 50 cards fits in a frame; over 1000 it
is perceptible, and per-card subscriptions reduce it to the one affected
card. Per-key subscriptions reduce the fan-out of an update, NOT the
cost of having 10K components mounted (first render, listener
registration, memory) - that is bounded only by virtualization. No
surface is virtualized today. One threshold instead of three was
rejected: it would hide that 10K cards is a different class of problem
from 100.

### Surfaces

Every surface that renders a shared card binds per card, whatever its
size: one card path, one pattern, no list-wide pass per event.

| Surface | Binding |
|---|---|
| DeepDive ranking, collection and recommendations content; the Top pages | per-card `useTopMovieStoreStatus` |
| DeepDive movie content; the details pane of a Top list | `useMediaStatus` for the one title |
| Search results and trending on `/discover` | per-card `useMediaStatus` through `MovieCardWithStatus` |
| People page, filmography (`FilmoCard`) | per-card `useMediaStatus` |
| Franchise pane (the parts of one franchise) | `useMediaStatusOverlay` - a small list with a view shape of its own |
| List pages `/nest`, `/wishlist` (`Dashboard`) | page-level `subscribeAll` ONLY - bucket membership, no per-card overlay |

### Bucket membership

A surface can have two separate concerns: does this card's badge show
the latest status, and does this item still belong in the list at all.
The second needs a page-level `subscribeAll` listener that changes the
surface-local collection.

The list pages have only the second. A row there shows no Nest /
Wishlist badge - the page itself is the bucket - so a per-card
subscription would be thousands of subscriptions that render nothing.
One listener per page decides for each event: the row leaves
(`belongsToDashboardMode` is false), stays and is patched, or is fetched
in (§14). If the list pages ever render a per-row Nest / Wishlist badge,
per-card `useMediaStatus` becomes REQUIRED beside that listener.

Surfaces that do not filter by bucket need no membership listener: an
item belongs in their list whatever its status.

### Fallback semantics differ by DTO source

Until the store has a value for a key, a surface derives the status from
its server DTO. **The wire fields do NOT mean the same thing on every
endpoint**, so the derivation is per surface and is checked against the
route, not assumed.

| Surface | DTO source | `inLibrary` means | Fallback |
|---|---|---|---|
| People page | `/api/people/[id]` | in Nest (`has && !inWishList`) | `inNest = inLibrary` |
| Franchise pane | `/api/collections/[id]` | in Nest (`has && !inWishList`) | `inNest = inLibrary` |
| DeepDive collection and recommendations | `/api/collections/[id]`, `/api/media/[mediaType]/[tmdbId]/recommendations` | in Nest | `inNest = inLibrary && !inWishList` - the card hook of the rankings; the result is the same, because `inLibrary` already excludes Wishlist here |
| Top pages, DeepDive ranking (`TopMovieItem`) | the ranking routes | any library row, Nest OR Wishlist (`lib/ranking-service.ts`) | `inNest = inLibrary && !inWishList` |
| Search results, trending | `/api/movies?summary=1` | no per-item field | `fallbackStatusFromArrays`: in `wishlistIds` → Wishlist; else in `existingIds` → Nest |
| DeepDive movie content | `/api/media/[mediaType]/[tmdbId]`, which carries no per-user flags | - | the `initialStatus` of the pushed entry, else both false |
| List pages | the page's own query | - | the page's `mode` and its rows; not a badge |

`inWatchList` is NOT a reliable Nest / Wishlist signal: on some DTOs it
is the separate "watchlist" marker of a library row. Derive
`TLibraryStatus` from `inLibrary` and `inWishList` as in the table. The
one forward mapper is `statusToWireFields`; the inverse derivations live
at each surface.

## 8. Store semantics

### Mutation

`setStatus({ tmdbId, mediaType, status })`:

1. Compute the key and read the previous status (may be `null`).
2. **No-op suppression:** if a previous status exists and both flags are
   equal, return - no map write, no version bump, no listener.
3. Write a NEW `TLibraryStatus` object into the map, never a re-used
   reference, and bump the version counter.
4. Build the event and copy both listener sets.
5. Fire the `subscribeAll` listeners, then the listeners of this key,
   synchronously, each in its own try/catch.

The order is intentional. The map and the version are written BEFORE any
listener runs, so a listener that reads the store sees the new state.
The listener sets are copied BEFORE the loop, so a listener that
subscribes or unsubscribes during it takes effect on the NEXT write.
`subscribeAll` fires first, so DeepDive's stack patcher runs before the
cards.

### Listener safety

One broken listener must NOT block the rest: the store's job is reliable
fan-out, not listener correctness. A listener that throws is logged with
`console.error` - a developer's bug, not something to show the user -
and stays subscribed. Without this isolation one stale closure in
surface A would desynchronize surface B.

### Snapshot models

Both hooks sit on `useSyncExternalStore`, with different snapshots.

**Model A - per-key value** (`useMediaStatus`). The snapshot is
`store.getStatus(mediaType, tmdbId)`; the subscription is
`subscribeToKey`. Every real write replaces the map entry with a new
object, so `Object.is` detects a change for THIS key, and an event for
another key never reaches the hook.

**Model B - version** (`useMediaStatusOverlay`). The snapshot is
`store.getVersion()`; the subscription is `subscribeAll`. When the
version has changed, the hook reads the status of each item and maps the
overlay function over the items; the conditional clone of §15 keeps the
reference of every unchanged one.

The version counter exists because the map is mutated in place. A new
Map on every write would let Model B use Map identity, at the price of
an O(N) copy per mutation in a store that may hold 10K+ keys.

### Rollback and no-op suppression

Because a same-value write fires nothing, a rollback
(`setStatus(previous)`) is a no-op when `previous` equals what the store
holds. **Guaranteed:** after `setStatus` returns, `getStatus` returns
the written value. **NOT guaranteed:** an event for every call. Code
that reacts to "a rollback happened" (a toast) uses the result of its
own request, never the store's events.

## 9. DeepDive boundary

| Concern | Owner |
|---|---|
| Navigation stack; back-navigation from `entry.resolvedData` | DeepDive |
| Patching the stack-local cache (movie, collection and ranking entries) | DeepDive |
| App-wide status pub/sub; status on a surface that mounts later | MediaStatusStore |

`DeepDiveProvider` subscribes with `subscribeAll` when it mounts; its
listener runs the pure `applyMovieStatusToStack` over the stack. Ranking
entries are patched there too: after ranking → movie → collection, an
add on the deeper level happens while the ranking content is unmounted,
and Back renders it from the stack-local cache.

`updateMovieStatusEverywhere(params)` on the DeepDive context is a thin
wrapper around `store.setStatus(params)`; the stack is patched by the
subscription, not by the wrapper. The context exposes nothing else about
status.

**Why.** Pub/sub is generic. Hosted in DeepDive it made every other
surface depend on DeepDive for events that are not DeepDive's concern,
and a surface that was not mounted when the event fired never learned of
it. Now DeepDive depends on the store and the store on nothing. Keeping
pub/sub in both was rejected: two sources of truth.

## 10. Server data, persistence and tabs

- Server DTOs are the AUTHORITATIVE initial snapshot; the store is a
  CLIENT-SIDE MUTATION OVERLAY. A key gets a value only when a client
  mutation publishes for it, and the hooks fall back to the DTO
  otherwise.
- **The store survives navigation inside the app** - the provider lives
  in the `(app)` layout - **and resets on a full reload**, after which
  the server data already holds every committed change.
- **No cross-tab sync.** A change in tab A does not show in tab B until
  B reloads. The tabs were independent before the store too; it only
  makes the difference more visible. Accepted.

**Why.** Server data answers "what is in the database"; the store
answers "what has the user changed in this tab since the page loaded".
Seeding the store from server data was rejected: the store would become
authoritative for everything displayed, and every render would raise the
question of who is right. Persisting the overlay was rejected: after a
failed request a reload could show a value that was rolled back.

## 11. Bulk operations

There is no `setStatusBatch`: a bulk publisher - the bulk move of the
list pages, "add the missing ones" of a franchise - calls `setStatus`
once per title.

React batches the state updates made inside listeners, but the listener
calls themselves run once per write, synchronously. A bulk publish
therefore costs writes × `subscribeAll` listeners × the work of each, so
a listener stays light: a setter, a ref write, no heavy computation.

The fan-out was measured (`scripts/profile-media-status.ts` repeats the
measurement): the worst case stays under one frame for 1000 writes, and
a bulk action is a deliberate step where a short blocking tick is
acceptable. A batch API would add a second event shape that every
listener has to handle, for no measured need; it can be added later
without changing existing calls. Throttling inside the store was
rejected: events would be merged in ways a consumer cannot predict.

## 14. Hydration on the list pages

`/nest` and `/wishlist` hold only the rows of their own bucket. When a
status event says a title now belongs to the page and the page does not
hold it, the page fetches it (`components/dashboard.tsx`):

1. The listener records the newest status of the title. A row that is
   listed is patched or removed (§7); for an unlisted title nothing
   more happens unless its new status belongs to the page.
2. It fetches the title from the read-only
   `/api/media/[mediaType]/[tmdbId]` - at most one fetch per title at a
   time.
3. When the fetch returns it checks again: an Undo may have brought the
   row back meanwhile, or the status may have moved on. The newest
   status decides, not the one that started the fetch.
4. The row goes into `localMedia` and the details cache with the
   event's wire fields and client-side timestamps, so it is in the right
   bucket and counts as recent at once.

Hydration writes DTOs into the surface-local caches and NOTHING into the
store, which already holds the status that started it. A failed fetch is
logged and leaves the page as it was; the row appears with the next load
of the page. DTOs stay out of the store on purpose: it holds a status
per title and nothing else.

## 15. DTO Overlay Behavior

Overlay helpers are **conditional cloners**:

- the overlaid wire fields equal the item's current ones → return the
  SAME reference;
- any of them differs → return a clone with the new fields.

`overlayStatusOnTopMovieItem` (`lib/media-status-overlay.ts`) compares
`inLibrary`, `inWatchList`, `inWishList`; a surface with a view shape of
its own follows the same rule (`withStatus` of the franchise pane). The
wire fields come from `statusToWireFields`, where `inWishlist` wins if
both flags are true - a state normal operation never produces.

**Why not always clone.** An overlay runs for every item on every store
event. Cloning unconditionally would hand N new references to memoized
children on every event and re-render all of them - the cost the
per-card design exists to avoid. With the conditional clone an unchanged
card keeps its reference and is skipped; the price is three comparisons.

**Rejected.** Mutating the DTO in place - it hands a changed object to
render paths that compare by identity. Always cloning and relying on a
custom `isEqual` per card - every new card would have to remember one;
the conditional is in ONE place per shape.

The store's own map is mutated in place, which is correct because no
consumer reads its identity (§8).

## 16. What is tested

The contract, not the mechanism: the store (no-op suppression, the event
payload, listener isolation, cleanup of empty listener sets, isolation
of `movie/123` from `tv/123`), the overlay helpers (same reference when
unchanged, a new one on a change), the pure helpers of the cards and of
the list pages, the store-to-DeepDive subscription, and the case that
motivated the store - a title added while its card was not mounted.

Intentionally NOT tested: `useSyncExternalStore` and effect cleanup
order (React's own behaviour), render counts (test the stale-data
symptom instead), the identity of the internal map.

## 17. Out of scope by decision

Re-opening any of these needs a new architecture pass: live updates from
the server (WebSocket, server-sent events); cross-tab sync
(`BroadcastChannel`, `storage` events); persistence of the overlay
across a reload; an offline mutation queue; a generic cache of server
data - the store holds status only.

**React Query** is not used for this. It models server queries (fetch by
key, cache, invalidate, refetch), while the problem here is a local
optimistic overlay on server-rendered data: a status changes WITHOUT a
refetch. It would also change how every surface fetches. It becomes a
candidate only if fetch-on-miss hydration (§14) spreads to more
surfaces - as a separate decision about fetching.

## 23. Failure, security and operation

### 23.1 Failure paths and recovery

Every publisher follows one pattern:

1. Take the effective status before the change (the store value, else
   the fallback) and call `setStatus(optimistic)`.
2. Send the request.
3. On failure - an HTTP error, an expired session, no answer - call
   `setStatus(previous)`. Every surface rolls back together, and a
   destructive toast tells the user.
4. On success nothing more is published. Where the success toast has
   "Undo", it publishes the previous status again, like a rollback.

- **The user leaves mid-request.** The optimistic value stays in the
  store; the request still settles, and a failure still publishes the
  rollback to whatever is mounted.
- **Duplicate clicks** are the card's concern: it holds a `busy` state
  until its request settles. The store does not deduplicate; a repeated
  identical publish is a no-op.
- **`previous` is the status rendered at the click.** Flips faster than
  a re-render can roll back to a stale value - accepted at click
  cadence.
- **After `setStatus` returns**, `getStatus` returns the written value,
  every listener has run once and the version has gone up by one - or,
  for a no-op, nothing happened. Nothing is promised across tabs or
  reloads (§10).

### 23.2 Security

**The store is NOT a security boundary.** It is client memory that can
be read and changed in DevTools; a forged value changes only that
browser's badges until the next reload. Every real change goes through
an authenticated API route, which checks the session, scopes every row
to the caller and enforces uniqueness. A status in the store is a UI
hint, never proof of ownership. The store does not see the network, so
a `401` is handled by the publisher like any other failure: roll back.

### 23.3 Data consistency

The database is the source of truth. The store API takes `tmdbId` and
`mediaType` together, so a key from `tmdbId` alone does not type-check.
The store holds `TLibraryStatus` and nothing else - no titles, posters,
row ids or owners - and enforces no constraint: the uniqueness of a
library row is the server's check.

### 23.4 External APIs

The store calls none. A failed TMDb or API request fails in the surface
that made it and leaves the store unchanged.

### 23.5 Operation

- **Nothing persistent.** No database migration, no browser storage, no
  backup scope.
- **Memory is bounded by the titles touched in the session**: one small
  map entry per title. No eviction is needed.
- **Listener cleanup.** Every `subscribe*` returns an unsubscribe
  function, which the hooks hand to `useSyncExternalStore`, so an
  unmounted component leaves no listener. When the LAST listener of a
  key unsubscribes, the store drops the key's empty set: a long session
  that mounts and unmounts many cards does not accumulate empty entries.
- **The version counter** goes up exactly once per real write, BEFORE
  the listeners run, and never for a no-op.
