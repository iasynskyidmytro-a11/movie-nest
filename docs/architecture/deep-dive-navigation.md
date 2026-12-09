# DeepDive Navigation Architecture

## 1. Purpose

DeepDive is the app-wide navigation/detail modal system. It owns
every media-exploration drill-down — a single `Dialog` mounted once
at `app/(app)/layout.tsx` whose body content swaps as the user
navigates. The pre-DeepDive codebase had multiple per-surface detail
modals (`MoviePreviewDialog`, the old `TopByYearModal`, etc.) that
stacked on top of each other; those were removed in Phases 1–2 of
the migration so the UX rule below holds.

**Goal:** at most one navigation/detail modal visible at a time.

The DeepDive stack supports recursive drill-down:

```
ranking list → movie → collection → another movie → another collection → …
```

Back unwinds one layer; close clears the entire stack.

**DeepDive is not for everything.** Utility dialogs stay as regular
`Dialog`s — they are leaf surfaces (no nav from inside them) and the
single-modal-at-a-time rule does not require unifying them:

- Confirmation / `AlertDialog` (Save Watchlist, Delete title, …)
- Poster pickers (`PosterPickerModal`, `FranchisePosterPickerModal`)
- Wizards / forms (`BulkImportDialog`)
- Media-player surfaces (trailer iframe inside `MediaDetails`)
- Filter popovers (counters bar)

The classification rule is in §7.

### Scope boundary — what DeepDive does NOT own

DeepDive does NOT own app-wide media-status synchronization.
That responsibility belongs to **MediaStatusStore** (see
`docs/architecture/media-status-architecture.md`).

| Concern | Owner |
|---|---|
| Navigation stack | DeepDive |
| Modal lifecycle (open / close / back / clear) | DeepDive |
| Stack-local cached entry consistency (`applyMovieStatusToStack`) | DeepDive |
| Back-navigation cache freshness | DeepDive |
| App-wide media-status pub/sub | MediaStatusStore |
| Cross-surface status overlay (Dashboard, PeopleExplorer, …) | MediaStatusStore |
| Optimistic flip + rollback propagation | MediaStatusStore |
| Inactive/unmounted surface consistency on remount | MediaStatusStore |

DeepDive consumes the store like any other surface — it subscribes
on mount, runs its stack-patching logic in response to events, and
publishes via `updateMovieStatusEverywhere(...)` which is now a
thin wrapper that calls `store.setStatus(...)`. DeepDive's `stack`
remains its private state; the store does not know stack exists.

This split was finalized as part of the MediaStatusStore architecture
pass, now fully implemented (Phases A–E). DeepDive's status pub/sub
(`subscribeToMovieStatusChanges`), its legacy event types, and the
`useDeepDiveCardSync` publish hook have all been **removed** — see
§6 below for the current model. Treat
`docs/architecture/media-status-architecture.md` as authoritative
for everything status-sync related; this document is authoritative
for everything navigation/stack related.

## 2. Core UX Rule

> **There must never be stacked navigation/detail modals.**

**Bad** (what the codebase used to do, removed in Phases 1–2):

```
TopByYearModal (Dialog) → MoviePreviewDialog (Dialog on top)
                                   → DeepDiveModal (Dialog on top)  [collection]
```

Three Dialogs stacked, each with its own backdrop and close
affordance. Users could not tell which "Back" or "×" applied to
which layer.

**Good** (current architecture):

```
DeepDive stack: [TopByYear ranking → movie → collection → movie]
```

Single Dialog, content swaps per `current = stack.at(-1)`. The Back
button (`stack.length > 1`) pops one layer. Close/ESC/backdrop
(`onOpenChange(false)` → `clear()`) drops the whole stack.

## 3. DeepDive Stack Model

### Components

| Piece | File | Role |
|---|---|---|
| `DeepDiveProvider` | `contexts/deep-dive-context.tsx` | Owns `stack` state + mutators. Wraps the `(app)` route group. |
| `DeepDiveModal`    | `components/deep-dive/deep-dive-modal.tsx` | The single `<Dialog>` mount. Reads `current` from context; dispatches to one of the content components below. Owns per-fetch loading/error transient state per kind (one fetch effect per entry kind). |
| `DeepDiveMovieContent`      | `components/deep-dive/deep-dive-movie-content.tsx`      | Renders a movie/TV entry. Wraps `MediaDetails` with `compact showActions={false}` plus `previewActions` wired through `useLibraryAddActions`. |
| `DeepDiveCollectionContent` | `components/deep-dive/deep-dive-collection-content.tsx` | Renders a collection entry (TMDb `belongs_to_collection` payload) as a grid of `TopMovieCard`s. |
| `DeepDiveRankingContent`    | `components/deep-dive/deep-dive-ranking-content.tsx`    | Renders a `topByYear` / `topByDecade` entry — header + (movies only) sort tabs + 10-card grid. Sort tab clicks call `replaceCurrent` to flip `entry.sort` + clear `resolvedData` → `DeepDiveModal` re-fetches. |
| `useDeepDive()` | `contexts/deep-dive-context.tsx` | Consumer hook. Throws when used outside the provider. |

Layout wiring (`app/(app)/layout.tsx`):

```tsx
<DeepDiveProvider>
  <DeepDiveModal />
  <AppShell>{children}</AppShell>
</DeepDiveProvider>
```

`DeepDiveModal` is mounted as a sibling of `AppShell` (not nested)
so future shell refactors cannot orphan the modal and the shell's
`overflow:hidden` + backdrop-blur stacking context cannot trap the
Radix Portal.

### Stack invariants

(From `contexts/deep-dive-context.tsx`.)

- `stack` is the SOLE source of truth. `current` and `isOpen` are
  pure projections — no duplicated state.
- `stack.at(-1)` is the entry currently visible.
- `isOpen === stack.length > 0`.
- Each entry MAY carry a `resolvedData` payload — fetched content
  cached **on the entry itself**. Back-navigation lands on already-
  loaded content with zero spinner / refetch. Cache lifecycle is
  bound to entry lifecycle: drop a level → drop its cache; clear /
  hit cap → drop everything. No separate eviction logic.
- Soft cap `STACK_CAP = 20` guards against pathological click-spam;
  realistic usage stays under 5 levels.

### Mutators (all referentially stable via `useCallback([])`)

| Op | Behavior |
|---|---|
| `push(entry)` | Append. Truncates from the FRONT at cap. |
| `pop()` | Drop `stack.at(-1)`. No-op when empty. |
| `clear()` | Reset to `[]`. Wired to ESC / × / backdrop. |
| `replaceCurrent(updater)` | Immutable replace of the last entry. Updater returning the SAME reference is the no-op contract (skips context-value churn). Used by `DeepDiveModal`'s fetch resolves to attach `resolvedData`, and by `DeepDiveRankingContent`'s sort flip to invalidate the cached payload. |
| `updateMovieStatusEverywhere(params)` | Thin wrapper over `store.setStatus(...)`. The store's fan-out drives the stack-patch subscriber (cross-stack patch, see §6) and every other store consumer. |

The full `TDeepDiveContext` surface as built: `stack`, `current`,
`isOpen`, `push`, `pop`, `clear`, `replaceCurrent`,
`updateMovieStatusEverywhere`. There is **no**
`subscribeToMovieStatusChanges` — it was removed in Phase E of the
MediaStatusStore migration; status events flow through the store, not
through DeepDive.

### Entry types

Discriminated union in `types/deep-dive.ts`:

```ts
type TDeepDiveEntry =
  | { kind: 'movie';        id: number; mediaType: 'movie' | 'tv';
      initialStatus?: TLibraryStatus; resolvedData?: MovieFromSearch }
  | { kind: 'collection';   id: number; resolvedData?: CollectionPayload }
  | { kind: 'topByYear';    year: string;   sort: SortKey;
      resolvedData?: TopByYearResponse }
  | { kind: 'topByDecade';  decade: string; resolvedData?: TopByYearResponse };
```

Notes:

- **`movie.initialStatus`** is the user-scoped status known by the
  push site (e.g. franchise pane's id-arrays, deep-dive collection
  part's `libraryStatus`). It is stored on the entry because
  `/api/media/{type}/{id}` is user-agnostic — without this hint the
  movie body would show "Add to Nest" even for already-owned titles.
- **`topByYear.sort`** lives on the entry (rather than as
  `DeepDiveRankingContent` local state) because the `/api/movies/top-
  by-year` endpoint REQUIRES the `sort` param (400 otherwise) AND
  because storing it on the entry lets a sort flip persist across
  back-nav: the user clicks Revenue → drills into a movie → backs
  out → still on Revenue. Sort flips call `replaceCurrent` to swap
  `entry.sort` + clear `resolvedData` → `DeepDiveModal` re-fetches.
- **`topByDecade`** carries no `sort` — the `/api/series/top-by-
  decade` endpoint is rating-only and refuses a `sort` param.

The four-kind discriminated-union shape is preferred over a generic
`kind:'rankingList'`. Revisit only if a third+ ranking surface
arrives (see §10).

## 4. Composite Identity Invariant

> **Media identity is `(mediaType, tmdbId)` — never `tmdbId` alone.**

TMDb maintains separate id sequences for movies and TV. Numerically
the same id can name two unrelated entities (id `87108` is the
movie *Few Options* AND the TV series *Chernobyl*; this is real and
verified during the DeepDive audit). Any cross-stack, cross-list,
or cross-surface lookup MUST scope by both fields.

### What enforces it

- **Stack mutation** (`applyMovieStatusToStack` in
  `contexts/deep-dive-context.tsx`): the movie-entry guard is
  `entry.kind === 'movie' && entry.id === tmdbId && entry.mediaType === mediaType`.
  Collection-part patching is gated by `mediaType === 'movie'` because
  `belongs_to_collection` parts are movie-only per TMDb's contract.
- **Mutation API surface**: `updateMovieStatusEverywhere`'s param
  type (`UpdateMovieStatusParams` in `types/deep-dive.ts`) makes
  `mediaType` REQUIRED so tmdbId-only calls don't typecheck.
- **Movie fetch identity guard** (`deep-dive-modal.tsx`): the
  movie-payload `replaceCurrent` updater re-checks both `entry.id` AND
  `entry.mediaType` against the snapshot taken at fetch-start, so a
  fast push of `tv/123` over an in-flight `movie/123` fetch cannot
  land the wrong payload.
- **Ranking fetch identity guard** (`deep-dive-modal.tsx`): the
  ranking-payload `replaceCurrent` updater re-checks `entry.kind` +
  `entry.year`+`entry.sort` (movies) or `entry.decade` (TV) against
  the snapshot, blocking a late landing onto a different ranking
  entry (e.g. user flipped sort from Rating→Revenue and the rating
  fetch resolved second).
- **Canonical id helper** (`lib/library-id.ts`):
  `buildLibraryId(tmdbId, mediaType) → 'tmdb-{movie|tv}-{id}'`. Use
  this for id-arrays (`existingIds`, `wishlistIds`), React keys,
  Map/Set string keys whenever a context is — or could become —
  mixed-media.

### Bugs this prevents

Two real classes of bugs hit before the invariant was enforced:

1. **Cross-talk in status propagation.** A movie Add update silently
   wrote `initialStatus` onto a TV entry with the same tmdbId in the
   stack, flipping its badge. Symmetric for TV → movie. Fixed by the
   composite guard above.
2. **React-key / dedup collisions.** `Map<number, ...>` in
   `selectKnownFor` (`components/people/known-for.ts`) was collapsing
   a movie + TV credit that shared a tmdbId into one entry, losing
   the other from the Known For display. Fixed by switching to
   `Map<string, ...>` keyed `${mediaType}:${tmdbId}`.

### Tests

`__tests__/unit/deep-dive-identity.test.ts` (12 tests) covers the
`applyMovieStatusToStack` invariant — `movie/123` ↔ `tv/123`
isolation, same-reference no-op contract, collection-part patching
(movie only), and sequential opposite-type coexistence.

`__tests__/unit/dashboard-deep-dive-sync.test.ts` covers the
Dashboard wire-field mapping and hydration assembly — the pure
helpers extracted from `dashboard.tsx`'s listener (see §6).

### When `tmdbId`-only is safe

Inside a provably single-mediaType scope (collection parts which are
movie-only per TMDb's contract, a list endpoint that returns only
one mediaType for the modal session, a page filtered by mediaType).
In those cases `tmdbId`-only matching is safe — but **document the
invariant** in a code comment so the next refactor toward mixed-media
doesn't silently break it.

## 5. Library Status Model

Canonical app-level type (`types/library-status.ts`):

```ts
export type TLibraryStatus = {
  inNest:     boolean;
  inWishlist: boolean;
};
```

Mutually-exclusive bucket model: a movie is either in Nest (owned)
or on Wishlist (queued), never both. The two flags exist (rather
than a single enum) so future actions can branch on more than just
"is owned" without growing the contract.

### Boundary mapping

The API / wire / DTO shape is intentionally **different**:

```ts
{
  inLibrary:   boolean;   // owned or wishlisted (either)
  inWatchList: boolean;   // owned or wishlisted (either)
  inWishList:  boolean;   // wishlisted specifically
}
```

This wider shape lives on `CollectionPayload.parts.libraryStatus` and
`TopMovieItem`. `MovieFromSearch` (used by Dashboard) carries a
narrower subset — only `inWatchList` + `inWishList`; the `inLibrary`
fact is derivable from `inWatchList && !inWishList`. Server code
(Prisma reads, `/api/collections/[id]`, `/api/movies/top-by-year`,
`/api/movies/[id]`, etc.) produces these shapes; do **not** rename
the wire field names.

Translation happens at exactly three boundary helpers:

1. **Stack-local** (`contexts/deep-dive-context.tsx`):
   ```ts
   mediaStatusToCollectionPartFields(s: TLibraryStatus) → {
     inWishlist=true → { inLibrary: false, inWatchList: true,  inWishList: true  },
     inNest=true     → { inLibrary: true,  inWatchList: true,  inWishList: false },
     both false      → { inLibrary: false, inWatchList: false, inWishList: false },
   }
   ```

2. **Dashboard surface** (`lib/dashboard-deep-dive-sync.ts`):
   `statusToDashboardWireFields(s: TLibraryStatus)` — same semantics
   but returns the narrower `MovieFromSearch` field subset
   `{ inWatchList, inWishList }` only.

3. **Inverse derivation** at the consumer side
   (`deep-dive-movie-content.tsx`):
   ```ts
   inNest:     Boolean(data.inWatchList) && !Boolean(data.inWishList),
   inWishlist: Boolean(data.inWishList),
   ```

The same inverse derivation appears wherever a surface derives a
fallback `TLibraryStatus` from its server DTO. **[AS BUILT]** Note the
`inLibrary` field is NOT uniform across endpoints — People/Collections
routes mean Nest-owned (`inNest = inLibrary`), while ranking
(`TopMovieItem`) means "any UserMedia row" (`inNest = inLibrary &&
!inWishList`). See the fallback-semantics table in §7.x of
`media-status-architecture.md` for the per-source derivation. Keep the
mapping in one direction explicit at each boundary; do not push
`TLibraryStatus` across the network. The canonical forward mapper is
`statusToWireFields` (`lib/media-status-overlay.ts`).

## 6. Status Propagation

**[AS BUILT — final model]** Status propagation is owned by the
app-level **MediaStatusStore**, not by DeepDive. The flow is:

1. A mutation source (a card Add, MediaDetails Move/Delete, Dashboard
   bulk op) calls `store.setStatus(...)`. Inside DeepDive content,
   the call site is the per-card `useTopMovieStoreStatus.publishChange`
   or `useLibraryAddActions.applyOptimistic`; both reduce to
   `store.setStatus`. `updateMovieStatusEverywhere` is the DeepDive
   context's thin wrapper over the same `store.setStatus`.
2. The store publishes one `MediaStatusEvent` to all subscribers.
3. **DeepDive's stack subscriber** (registered once in
   `DeepDiveProvider` via `store.subscribeAll`) patches stack-local
   cached entries — `applyMovieStatusToStack` (Layer 1 below).
4. **Individual rendered cards** re-render via their own per-card
   `useMediaStatus` / `useTopMovieStoreStatus` subscriptions — no
   DeepDive-level relay needed.
5. **Parent surfaces** sync via their own store-backed hooks
   (Dashboard's page-level `subscribeAll` for bucket membership;
   /discover, /top-movies, /people, /franchises via per-card
   bindings).
6. **No DeepDive compatibility shim remains** — the former
   `subscribeToMovieStatusChanges` Layer 2 (below) was removed in
   Phase E.

Layer 1 (stack-local) is DeepDive's only remaining
status-propagation responsibility. Layer 2 is **historical** (kept
for context, no longer code). Layer 3 (Dashboard hydration) is owned
by Dashboard, not DeepDive.

### Layer 1 — Stack-local propagation (current)

**`updateMovieStatusEverywhere(params)`**
(`contexts/deep-dive-context.tsx`).

Purpose: keep cached DeepDive entries in sync after the user adds /
moves a movie from inside the modal. As built it calls
`store.setStatus(params)`; the provider's own `store.subscribeAll`
subscriber then runs the pure helper `applyMovieStatusToStack`
against the new event. (The stack patch is a *consequence* of the
store fan-out, keeping a single source of truth for "who reacts to a
status change".)

What it patches:

- Matching `kind:'movie'` entries' `initialStatus`, identified by
  composite `(tmdbId, mediaType)`.
- Per-part `libraryStatus` on any `kind:'collection'` entry whose
  parts contain this tmdbId (movie-only — TV updates skip the
  collection patch entirely).

Returns the SAME stack reference when nothing matched (no-op
contract), so the provider's `setStack` does not churn the context
value identity.

Without this, Back navigation to a parent collection would render
stale "Add" badges on the just-added card, and a re-push into the
same movie would derive `initialStatus` from the stale per-part
status.

### Layer 2 — Surface pub/sub patching (HISTORICAL — removed in Phase E)

> **This layer no longer exists in code.** It is preserved here as
> history so the evolution is legible. The DeepDive-hosted
> `subscribeToMovieStatusChanges` listener registry and the
> `MovieStatusChangeEvent` type were removed in Phase E of the
> MediaStatusStore migration. Parent/list surfaces now subscribe to
> the **store** directly (page-level `store.subscribeAll` for
> Dashboard membership) or render through **per-card** store bindings
> (`useMediaStatus` / `useTopMovieStoreStatus` / `MovieCardWithStatus`)
> that re-render only the affected card.

Historical purpose: keep parent / list surfaces synchronized when the
user mutated a movie from inside DeepDive. Historical subscribers and
their AS-BUILT replacements:

| Surface | File | AS BUILT replacement |
|---|---|---|
| Dashboard (/nest, /wishlist) | `components/dashboard.tsx` | page-level `store.subscribeAll` (membership-only; no per-card badge) |
| Franchises detail pane | `components/franchises/franchises-detail-pane.tsx` | per-card store binding; `router.refresh` retained only for franchise progress/`ownedPercent` (non-status aggregate) |
| DeepDive ranking content | `components/deep-dive/deep-dive-ranking-content.tsx` | per-card `useTopMovieStoreStatus` |
| /discover (movie-search) | `components/movie-search.tsx` | per-card `useMediaStatus` via `MovieCardWithStatus` (+ `existingIds`/`wishlistIds` fallback seed) |
| /top-movies (explorer) | `components/top-movies/top-movies-explorer.tsx` | per-card `useTopMovieStoreStatus` |

### Layer 3 — Dashboard fetch-on-miss hydration

When the user adds a title from inside DeepDive that isn't already
in Dashboard's `localMedia` (e.g. drilled into a year ranking from
an existing item, then added a NEW movie), Layer 2 alone can't
display it — the event payload carries only `(tmdbId, mediaType,
status)`, not title/poster/etc.

Dashboard handles this in `components/dashboard.tsx`:

1. Listener detects the missing item via `localMediaRef`.
2. Gates: only hydrate when the new status fits the current page's
   bucket (Nest items on /nest, Wishlist items on /wishlist).
3. De-dupes concurrent fetches per `libraryId` via
   `inFlightHydrationsRef`.
4. Records the latest known status in `latestStatusRef` so the
   resolve handler can re-check: if the user flipped status mid-
   fetch such that the item no longer belongs to the current mode,
   the insert is discarded.
5. Fetches `/api/media/{mediaType}/{tmdbId}` (read-only; returns a
   `MovieFromSearch`-compatible payload via `formatMediaItem`).
6. Overrides the endpoint's user-agnostic `inWatchList:false,
   inWishList:false` defaults using the latest event status; stamps
   `createdAt` / `bucketEnteredAt` to `now` so the new row is
   correctly visible in the "recent" filter immediately.
7. Inserts at the top of `localMedia` with a `prev.some` second-line
   guard against double-insert.

The wire-mapping + hydration assembly are extracted into
`lib/dashboard-deep-dive-sync.ts` as three pure helpers for unit
testing — see §9.

### Why no `router.refresh`

The app's `router.refresh()` would re-fetch the server-rendered
page (e.g. /nest grid) and risk unmounting DeepDive mid-flight.
Listeners patch local state instead — instant, contained, no race.
Direct card-overlay Add actions (not initiated from inside DeepDive)
on /discover, /top-movies, /franchises still use
`router.refresh()` via their own `useLibraryAddActions` `onSuccess`
— those are page-local flows, not DeepDive sync, so they don't risk
unmounting DeepDive (no DeepDive in play when those fire).

## 7. DeepDive vs Legacy Modal Flows

Two classes of dialogs exist in the codebase. (The "legacy modals
to migrate" class — `MoviePreviewDialog`, `TopByYearModal` — was
emptied in Phases 1–2; both files are deleted.)

### A. DeepDive — navigation/detail flows

Any surface that opens media details and can drill further (movie →
franchise → movie, ranking → movie, …) belongs here. Push onto the
stack via `useDeepDive().push(...)`.

Currently using DeepDive:

| Surface | File | Push call |
|---|---|---|
| Franchises page card click | `components/franchises/franchises-detail-pane.tsx` | `{ kind:'movie', … }` |
| People filmography Filmo card | `components/people/filmo-card.tsx` | `{ kind:'movie', … }` |
| DeepDive collection part click (recursive drill) | `components/deep-dive/deep-dive-collection-content.tsx` | `{ kind:'movie', … }` |
| DeepDive ranking card "View Details" (recursive drill) | `components/deep-dive/deep-dive-ranking-content.tsx` | `{ kind:'movie', … }` |
| `/discover` grid card "View Details" | `components/movie-search.tsx` | `{ kind:'movie', … }` |
| `/top-movies` ranking card "View Details" | `components/top-movies/top-movies-explorer.tsx` | `{ kind:'movie', … }` |
| `MediaDetails` franchise pill (every consumer) | `components/media-details.tsx` | `{ kind:'collection', … }` |
| `MediaDetails` "Top 10 of {year}" pill | `components/media-details.tsx` | `{ kind:'topByYear', year, sort:'rating' }` |
| `MediaDetails` "Top 10 of {decade}s" pill | `components/media-details.tsx` | `{ kind:'topByDecade', decade }` |

### B. Utility dialogs — KEEP as regular `Dialog`s

Leaf surfaces with no navigation from inside them. These are
correctly Dialogs and stay that way:

| Dialog | File | Why utility |
|---|---|---|
| `<AlertDialog>` Save Watchlist | `components/media-list.tsx` | Confirmation |
| `<AlertDialog>` Save Wishlist  | `components/media-list.tsx` | Confirmation |
| `<AlertDialog>` Delete title   | `components/media-details.tsx` | Destructive confirmation |
| `PosterPickerModal`            | `components/poster-picker-modal.tsx` | Picker; gated `!compact && showActions` so it never mounts inside DeepDive |
| `FranchisePosterPickerModal`   | `components/franchises/franchise-poster-picker-modal.tsx` | Picker; opens from non-modal page |
| `BulkImportDialog`             | `components/bulk-import-dialog.tsx` | Multi-step form/wizard, terminal flow |
| Trailer `<Dialog>`             | `components/media-details.tsx` | YouTube iframe — media-player leaf |
| `CommandDialog` (cmdk)         | `components/ui/command.tsx` | Library primitive; currently unmounted at app level |
| Counters-bar `<Popover>`s (×5) | `components/counters-bar.tsx` | Filter comboboxes, not full modals |

### Rule

> Do not introduce new nested modal navigation systems. If a new
> surface needs to open a media detail / collection / ranking list,
> push it onto the DeepDive stack. If it needs to confirm an action,
> pick a poster, run a wizard, or play media — a plain `Dialog` is
> correct.

## 8. Migration Strategy

The migration backlog from the original audit is **empty** — no
legacy nav/detail modals remain. This procedure stays here for
future contributors auditing a new surface:

1. **Find the mount sites.** `<Dialog`, `<AlertDialog`, anything
   named `*Modal` / `*Dialog`.
2. **Classify each** (§7):
   - Utility (confirm / picker / form / wizard / player) → KEEP.
   - Navigation / detail flow that can open another media surface →
     MIGRATE to DeepDive.
3. **For a MIGRATE item, pick the entry kind:**
   - Movie / TV title → existing `{ kind:'movie', id, mediaType, initialStatus }`.
   - TMDb collection / franchise → existing `{ kind:'collection', id }`.
   - Year ranking → existing `{ kind:'topByYear', year, sort }`.
   - Decade ranking → existing `{ kind:'topByDecade', decade }`.
   - Other ranking / list surface → extend the discriminated union
     in `types/deep-dive.ts`, add a fetch effect to
     `DeepDiveModal`, add a new content component, update the
     `current.kind` switch (see §10 if this happens for a third+
     ranking surface).
4. **Wire surface propagation** if the source surface owns its own
   item list — render its cards through a per-card store binding
   (`useMediaStatus`, or `useTopMovieStoreStatus` for `TopMovieCard`
   surfaces, or `MovieCardWithStatus` for `MovieCard` surfaces) so
   each card re-renders on its own status event. For bucket-membership
   surfaces (like Dashboard), add a page-level `store.subscribeAll`
   listener that splices `localMedia` by composite identity. Do NOT
   reintroduce a DeepDive-hosted listener — that shim was removed in
   Phase E. Mirror an existing surface (see the AS-BUILT table in §6).
5. **If the surface needs to display NEW items the user adds from
   inside DeepDive** (not just patch existing rows), add a
   fetch-on-miss hydration path mirroring Dashboard (Layer 3). See
   `lib/dashboard-deep-dive-sync.ts` for the pure helpers.
6. **Delete the legacy dialog file** once all its callers are gone.

## 9. Testing / Validation

### Automated

- **`__tests__/unit/deep-dive-identity.test.ts`** (12 tests) —
  composite-identity invariant on the pure stack mutation
  (`applyMovieStatusToStack`) and the boundary mapper
  (`mediaStatusToCollectionPartFields`). Proves:
  - `movie/123` update does NOT affect a `tv/123` entry (and vice
    versa) — pure-function invariant equivalent to the live context
    path.
  - Same-reference no-op contract when nothing matches.
  - Collection-part patching gated on `mediaType === 'movie'`.
  - Sequential opposite-type updates coexist (no cross-talk).
  - Wire-shape translation precedence rules (the `inWishlist wins
    when both true` deterministic fallback documents the malformed-
    input handling).
- **`__tests__/unit/dashboard-deep-dive-sync.test.ts`** — pure
  helpers extracted from Dashboard's DeepDive listener
  (`lib/dashboard-deep-dive-sync.ts`). Proves:
  - `belongsToDashboardMode(status, mode)` returns true only when
    the status fits the page's bucket (Nest items on /nest, Wishlist
    items on /wishlist; both-false belongs nowhere).
  - `statusToDashboardWireFields(status)` produces the same
    semantics as `mediaStatusToCollectionPartFields` but in the
    narrower `MovieFromSearch` field subset.
  - `buildHydratedDashboardItem(payload, eventStatus, nowIso)`
    overrides the user-agnostic wire flags from event status and
    stamps `createdAt` / `bucketEnteredAt` when missing.

Run all: `npx vitest run __tests__/unit/`.

### Manual

When changing any navigation flow:

1. **Single-modal check.** Open the surface, drill movie → franchise
   → movie via DeepDive. Inspect the DOM: only ONE
   `[data-radix-portal]` with `[data-state="open"]` for the
   navigation surface should be present at any time (utility
   dialogs may legitimately stack on top — that's allowed).
2. **Back behavior.** With `stack.length > 1`, the Back button is
   visible and pops one layer; the previous layer's content
   reappears WITH its cached `resolvedData` (no spinner).
3. **Layer 1 — stack-local propagation.** Add a movie inside
   DeepDive. Back-nav to a containing collection: the just-added
   movie's badge should already reflect the new state.
4. **Layer 2 — surface sync (store-backed).** Close DeepDive
   entirely: any parent list surface should also reflect the new
   state with no `router.refresh()`, via its per-card store binding
   or (Dashboard) its page-level `subscribeAll`. On /nest or
   /wishlist, items that moved into the OTHER bucket should disappear
   from the grid.
5. **Layer 3 — Dashboard hydration.** On /nest, open DeepDive on
   an existing item → drill into a year ranking → Add a NEW movie
   (one not already in your library). The new movie should appear
   at the top of the /nest grid without a page refresh.
6. **Composite identity.** If the surface mixes movie and TV items
   (people Known For, search results, etc.), confirm that any
   change to a movie does NOT visually affect a TV title with the
   same numeric tmdbId. Grep new code for `Map<number,` and
   `.find(x => x.tmdbId === id)` red flags.

## 10. Known Technical Debt / Future Work

- ~~**Extract pub/sub from `DeepDiveContext`.**~~ **DONE** (Media-
  StatusStore migration, Phases A–E). The generic listener registry
  moved out of DeepDive into the app-level `MediaStatusStore`
  (`lib/media-status-store.ts` + `contexts/media-status-context.tsx`);
  DeepDive is now one publisher + one subscriber among many. The
  DeepDive-hosted `subscribeToMovieStatusChanges` shim, its legacy
  event types, and the `useDeepDiveCardSync` hook were removed in
  Phase E. See `docs/architecture/media-status-architecture.md`.
- **Shared resolved-data cache.** Each `TDeepDiveEntry` caches its
  own `resolvedData` for the lifetime of the entry. When the same
  movie is pushed twice in different stack sessions, it re-fetches.
  A shared `Map<libraryId, payload>` cache layer (with TTL) would
  remove the second fetch. Trade-off: cache invalidation becomes a
  new concern; current behavior is simple and bounded.
- **Generic vs specific ranking entry kinds.** Two specific
  (`topByYear`, `topByDecade`) is acceptable; four would not be.
  If a third ranking surface arrives (e.g. top-all-time movies /
  top-all-time series), reconsider whether a generic
  `{ kind:'rankingList', source, params }` is cleaner than
  per-source kinds.
- **Trailer Dialog inside DeepDive.** The trailer `<Dialog>` in
  `MediaDetails` is rendered even in `compact` mode, so it can
  stack on top of DeepDive's movie content. Acceptable today
  (utility leaf, no nav), but if strict single-Dialog-at-a-time is
  ever required, inline the YouTube iframe into
  `DeepDiveMovieContent` instead.
- **Dashboard hydration brand-new item enrichments.** Items
  hydrated via `/api/media/{type}/{id}` carry client-stamped
  `createdAt` / `bucketEnteredAt` until the next page reload. The
  next natural navigation back to /nest or /wishlist replaces them
  with the true server timestamps. Acceptable; rebuild-from-server-
  on-close would be more correct but defeats the no-router-refresh
  property.
- **Dashboard hydration unmount race.** If the Dashboard unmounts
  while a hydration fetch is in flight, the `setState`-after-unmount
  is silently swallowed by React 18. No explicit `isMounted` ref
  was added; revisit if observed as wasted work in profiling.
- **Hydration orchestration tests.** The pure helpers in
  `lib/dashboard-deep-dive-sync.ts` are unit-tested. The
  orchestration around them (race re-check via `latestStatusRef`,
  in-flight de-dupe via `inFlightHydrationsRef`) is NOT covered by
  automated tests — would require a full component-render harness
  with mocked `fetch` + provider. Skipped per the "don't over-test
  implementation details" rule; document behavior in code comments
  instead.
