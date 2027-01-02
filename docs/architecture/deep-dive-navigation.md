# DeepDive navigation architecture

> The one navigation window for drilling through media -
> `ranking → title → franchise → title → ...`: what it owns, how its
> stack works and how it stays correct under fast clicks. Library status
> is not its subject: `docs/architecture/media-status-architecture.md`
> is authoritative for everything about status sync, this document for
> everything about navigation and the stack.
>
> Section numbers are stable, because other documents cite them. The
> number 10 is not used.

## 1. Purpose and boundaries

DeepDive is the app-wide navigation/detail modal system: a single
`Dialog`, mounted once in `app/(app)/layout.tsx`, whose body is swapped
as the user navigates. Back unwinds one level; closing clears the whole
stack.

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
| Which rows `/nest` and `/wishlist` list after a status change | Dashboard (`components/dashboard.tsx`) |

DeepDive consumes the store like any other surface - it subscribes on
mount, patches its stack in response to events, and publishes via
`updateMovieStatusEverywhere(...)`, a thin wrapper that calls
`store.setStatus(...)`. The `stack` remains its private state; the store
does not know a stack exists.

## 2. Core UX rule

> **There must never be stacked navigation/detail modals.**

With one detail modal per surface, opened on top of each other, every
layer has its own backdrop and close button, and a user cannot tell
which "Back" or "×" applies to which layer. So there is one Dialog, and
its content is `current = stack.at(-1)`:

- The Back button is shown while `stack.length > 1` and pops one level.
- Close, ESC and a click on the backdrop all land on one
  `onOpenChange(false)` → `clear()`, which drops the whole stack.
- A page that navigates away from under the modal clears the stack
  itself: `/people` calls `clear()` when its `personId` changes,
  otherwise a cast or director link clicked inside the modal would leave
  it hanging over the new person's page.

Which dialogs are not DeepDive: § 7.

## 3. DeepDive stack model

| Piece | File | Role |
|---|---|---|
| `DeepDiveProvider`, `useDeepDive()` | `contexts/deep-dive-context.tsx` | Owns `stack` and its mutators; wraps the `(app)` route group |
| `DeepDiveModal` | `components/deep-dive/deep-dive-modal.tsx` | The single `<Dialog>`. Fetches the data of `current`, keeps the loading / error state, hands the payload to one content component |
| Content components | `components/deep-dive/deep-dive-*-content.tsx` | One per kind of entry - a title, a franchise, a ranking, a recommendations list. They render a resolved payload and never fetch |
| Types | `types/deep-dive.ts` | The entry union and the context type, free of React |

In the layout `MediaStatusProvider` must wrap `DeepDiveProvider`, which
subscribes to the store at mount. `DeepDiveModal` is a sibling of
`AppShell`, not a child: the shell's `overflow:hidden` and backdrop-blur
stacking context cannot trap the Dialog's Radix portal.

### Stack invariants

- `stack` is the SOLE source of truth. `current` and `isOpen` are pure
  projections - no duplicated state. `isOpen === stack.length > 0`.
- Each entry MAY carry a `resolvedData` payload - fetched content cached
  **on the entry itself**. Back-navigation lands on already-loaded
  content with zero spinner / refetch. Cache lifecycle is bound to entry
  lifecycle: drop a level → drop its cache; `clear()` drops all of
  them; at the cap the oldest entries go with theirs. No separate
  eviction logic, and no cache shared between entries: the same title
  pushed again is fetched again.
- Soft cap `STACK_CAP = 20` guards against click-spam: at the cap the
  oldest entries drop from the FRONT. Real use stays under 5 levels.

### Mutators (all referentially stable)

| Op | Behavior |
|---|---|
| `push(entry)` | Append. Truncates from the FRONT at cap. |
| `pop()` | Drop `stack.at(-1)`. No-op when empty. |
| `clear()` | Reset to `[]`. |
| `replaceCurrent(updater)` | Immutable replace of the last entry. Updater returning the SAME reference is the no-op contract (skips context-value churn). Used by `DeepDiveModal` to attach `resolvedData`, and by the ranking content's sort flip to invalidate the cached payload. |
| `updateMovieStatusEverywhere(params)` | Thin wrapper over `store.setStatus(...)`. The stack is not patched here: that runs from the store's fan-out (§ 6). |

A content component takes only the mutators it needs, once at its top,
so its cards do not subscribe to the whole context, which changes on
every push and pop.

### Entry kinds

A discriminated union in `types/deep-dive.ts`; `kind` defines both the
content and the identity fields, and every kind may carry
`resolvedData`.

- **`movie`** (`id`, `mediaType`) - a movie or a series.
  `initialStatus` is the user-scoped status known by the push site. It
  is on the entry because `/api/media/{type}/{id}` is user-agnostic -
  without this hint the body would show "Add to Nest" even for an owned
  title. Status changes patch this field, never `resolvedData`: catalog
  data and user state stay apart.
- **`collection`** (`id`) - a franchise.
- **`topByYear`** (`year`, `sort`). `sort` lives on the entry because
  the endpoint REQUIRES it (400 otherwise) AND so that a sort choice
  survives Back: Revenue → drill into a movie → back → still Revenue. A
  sort flip calls `replaceCurrent` to swap `entry.sort` and clear
  `resolvedData`, so the modal re-fetches; the choice of a ranking does not
  belong in Back history.
- **`topByDecade`** (`decade`) - series. The window shows them by rating
  alone, the default of the endpoint, so there is no `sort`. Its cached payload reuses the type
  `TopByYearResponse`.
- **`recommendations`** (`id`, `mediaType`, `title`) - `id` and
  `mediaType` identify the SOURCE title; `title` is on the entry so the
  heading is right while loading.

The two ranking sources have a kind each, not one generic `rankingList`
kind with a source and parameters: two specific kinds are acceptable,
four would not be.

### Loading and caching

- **One fetch effect per kind** (the two rankings share one), with plain
  `fetch`: the entry is the cache. Loading and error are local state of
  the modal, never on the entry, and an effect clears its own state when
  another kind is on top, so Back never paints the leftover state of the
  previous level.
- **Cache hit**: an effect does not fetch when the entry already has
  `resolvedData`.
- **Two guards against races.** (1) The effect's cleanup aborts the
  request, when the window closes as well: one that waits for TMDb would
  keep a connection of the browser (`useExtrasTurn` in
  `components/media-details.tsx`). (2) On resolve, the updater inside `replaceCurrent` compares
  the entry's identity once more with the snapshot taken at fetch start
  and returns the entry unchanged on a mismatch: `kind` + `id`
  (collection), `id` + `mediaType` (movie, recommendations), `year` +
  `sort` or `decade` (ranking). A fast push of `tv/123` over an
  in-flight `movie/123` fetch cannot land the wrong payload, and a
  rating fetch that resolves after another ranking was chosen is dropped.
- **The effects depend on those identity values, not on `current`**:
  `current` is a new object after every `replaceCurrent()`, so depending
  on it would re-run the effect that has just completed.

## 4. Composite identity invariant

> **Media identity is `(mediaType, tmdbId)` - never `tmdbId` alone.**

TMDb maintains separate id sequences for movies and TV. Numerically the
same id can name two unrelated entities (id `87108` is the movie *Few
Options* AND the TV series *Chernobyl*). Any cross-stack, cross-list or
cross-surface lookup MUST scope by both fields. Without it a status
update of a movie flips the badge of the series with the same number,
and a `Map<number, ...>` or a React key by `tmdbId` collapses two
titles into one.

What enforces it:

- **Stack mutation** (`applyMovieStatusToStack`): a movie entry matches
  on `entry.id === tmdbId && entry.mediaType === mediaType`; a ranking
  item on both fields too. Collection parts carry no media type - they
  are movies by TMDb's `belongs_to_collection` contract - so only a
  `mediaType === 'movie'` update patches them.
- **Mutation API surface**: `UpdateMovieStatusParams`
  (`types/deep-dive.ts`) makes `mediaType` REQUIRED, so a tmdbId-only
  call does not typecheck.
- **Fetch identity guards** in `DeepDiveModal` (§ 3).
- **Canonical id helper** (`lib/library-id.ts`):
  `buildLibraryId(tmdbId, mediaType) → 'tmdb-{movie|tv}-{id}'`. Use it
  for id-arrays, React keys and Map/Set string keys wherever a context
  is - or could become - mixed-media.

`tmdbId` alone is safe only inside a provably single-mediaType scope
(collection parts, a list endpoint that returns one media type, a page
filtered by media type). **Document that invariant** in a code comment
there, so the next change toward mixed media does not silently break it.

## 5. Library status model

The app-level type is `TLibraryStatus = { inNest, inWishlist }`
(`types/library-status.ts`): a title is either in Nest (kept) or on
Wishlist (queued), never both. For malformed input with both flags true,
`inWishlist` wins. It is two flags and not one enum so that an action
can branch on more than "is in the library" without the contract growing.

The API / wire shape is intentionally **different** -
`{ inLibrary, inWatchList, inWishList }` on `CollectionPayload` parts
and `TopMovieItem`, and the narrower `{ inWatchList, inWishList }` on
`MovieFromSearch`. Server code produces these shapes; do **not** rename
the wire fields, and do not push `TLibraryStatus` across the network.
Translation happens at explicit boundary helpers:

| Direction | Helper | Result |
|---|---|---|
| status → wire | `statusToWireFields` (`lib/media-status-overlay.ts`); `mediaStatusToCollectionPartFields` in the context is a named wrapper around it | `inWishlist` → `{ inLibrary: false, inWatchList: true, inWishList: true }`; `inNest` → `{ inLibrary: true, inWatchList: true, inWishList: false }`; neither → all `false` |
| status → Dashboard row | `statusToDashboardWireFields` (`lib/dashboard-deep-dive-sync.ts`) | The same, without `inLibrary` |
| card change → status | `buildStatusFromCardChange` (`lib/deep-dive-card-sync.ts`) | `inNest = inLibrary && !inWishList`, `inWishlist = inWishList` |
| title payload → status | `DeepDiveMovieContent` | Only when the entry carries no `initialStatus`: `inNest = inWatchList && !inWishList`, `inWishlist = inWishList`. The title route sets neither field per user, so both come out `false` |

The `inLibrary` wire field does NOT mean the same on every endpoint
(in Nest on some, any library row on the ranking ones); the
derivation per source is in `media-status-architecture.md`.

## 6. Status propagation

Status is owned by the app-level **MediaStatusStore**, not by DeepDive.
A mutation source calls `store.setStatus(...)` - inside the window that
is a card's `useTopMovieStoreStatus.publishChange` or
`useLibraryAddActions.applyOptimistic`. The store publishes one event to
all subscribers: rendered cards re-render through their own per-card
bindings, parent surfaces through their own store-backed hooks, and
DeepDive's one subscriber patches the stack. No surface listens to
DeepDive, and status is not synced with `router.refresh` (the rule:
`media-status-architecture.md`).

### The stack patch

When the user goes deeper, the upper levels are **unmounted**: their
per-card subscriptions are inactive, and Back renders them from the
cache. So the store is the source of truth for status, and the cache in
the stack is its mirror for unmounted levels. The subscriber -
registered once in `DeepDiveProvider` via `store.subscribeAll` - runs
the pure `applyMovieStatusToStack`, which patches:

- `initialStatus` of the matching `kind:'movie'` entries;
- the per-part `libraryStatus` in `parts` and `upcomingParts` of every
  cached collection that contains the film;
- the wire fields of the matching item of every cached ranking.

It returns the SAME stack reference when nothing matched, so the context
value does not churn, and it calls only `setStack`, never `setStatus`,
so events cannot loop. Without the patch, Back to a parent franchise
would show a stale "Add" on the card just added, and a second click
would push a stale `initialStatus`.

### Optimistic add and rollback

`useLibraryAddActions` owns the pattern; the instance for a title in
the window lives in `DeepDiveMovieContent`. `applyOptimistic` runs
before the network: it publishes the next status and **returns a
`rollback` closure** that holds the previous one. On a failed
`performLibraryAction` the hook calls `rollback()`, which re-publishes
the previous status through the same fan-out - the store, the stack and
every surface roll back by one mechanism. "Undo" in the success toast
runs the same `rollback()` once the server has confirmed the reversal.

The previous value is captured at the click: a snapshot taken when the
hook is created would be stale. The one limit: clicks faster than a
React re-render.

### Dashboard: fetch-on-miss hydration

Owned by the Dashboard, not by DeepDive. Its page-level `subscribeAll`
listener matches events by composite identity: an event that takes a
listed row out of the page's bucket removes it, one that keeps it
patches the wire fields. A title that is NOT listed yet - added from
inside the window - cannot be shown from the event, which carries only
`(tmdbId, mediaType, status)`. When its status fits the page's bucket,
the listener fetches the read-only `/api/media/{mediaType}/{tmdbId}`
and inserts the row with the event's wire fields over the user-agnostic
payload, and with `createdAt` / `bucketEnteredAt` stamped "now", so the
row shows in the "Recent" filters until a reload brings the real dates.

Three guards make it safe: fetches are de-duped per library id; the
latest status of the title is recorded, and an insert is discarded when
the title no longer belongs to the page once the fetch resolves; the
insert re-checks against a double insert. A failed fetch leaves the page
as it is. The listener never calls `store.setStatus` (it would loop).
The pure helpers are in `lib/dashboard-deep-dive-sync.ts`; the race
handling is stateful and stays in the component.

## 7. DeepDive vs utility dialogs

**DeepDive** - any surface that opens media details and can drill
further. It pushes with `useDeepDive().push(...)`:

- a title (`kind:'movie'`, with `initialStatus`): the cards of the
  franchise page, the people filmography, `/discover`, `/top-movies`,
  and the cards inside the window's own franchise, ranking and
  recommendations content;
- from `MediaDetails`: the Franchise pill (`collection`) and "More like
  this" (`recommendations`) for every consumer of it; "Top 10 of
  {year}" (`topByYear`, sort `rating`) and "Top 10 of {decade}s"
  (`topByDecade`) only where it is not `compact` - so not from inside
  the window - and only for a period that has a top by rating
  (`lib/ranking-rules.ts`, `lib/decade.ts`).

**Utility dialogs** stay regular `Dialog`s: leaf surfaces with no
navigation from inside them - a confirmation (`AlertDialog`), a picker
(`PosterPickerModal`, `FranchisePosterPickerModal`), the trailer player,
the filter popovers. A utility
dialog may sit on top of DeepDive: the trailer dialog of `MediaDetails`
is rendered in `compact` mode too. The poster picker is gated by
`!compact && showActions`, so it never mounts inside the window.

> Do not introduce new nested modal navigation systems. If a new
> surface needs to open a media detail / collection / ranking list,
> push it onto the DeepDive stack. If it needs to confirm an action,
> pick a poster, run a wizard, or play media - a plain `Dialog` is
> correct.

## 8. Adding a surface or an entry kind

1. **Classify** the dialog (§ 7): utility → a plain `Dialog`;
   navigation / detail → DeepDive.
2. **Pick the entry kind.** A new kind extends the union in
   `types/deep-dive.ts` and needs a fetch effect in `DeepDiveModal` with
   both race guards (§ 3), a content component and a branch for
   `current.kind`.
3. **Wire status** if the surface owns a list: render its cards through
   a per-card store binding (`useMediaStatus`, `useTopMovieStoreStatus`
   for `TopMovieCard` surfaces, `MovieCardWithStatus` for `MovieCard`
   surfaces). A surface that shows bucket membership, like the
   Dashboard, adds a page-level `store.subscribeAll` listener that
   matches by composite identity. Do NOT host a listener in DeepDive.
4. **If the surface must show NEW items** added from inside DeepDive,
   not only patch rows it has, add a fetch-on-miss path like the
   Dashboard's (§ 6).

## 9. Tests and manual checks

The stack patch and the identity rule are pinned by
`__tests__/unit/deep-dive-identity.test.ts`; the Dashboard's pure
helpers by `__tests__/unit/dashboard-deep-dive-sync.test.ts`; the wiring
of the real providers by
`__tests__/components/media-status-deep-dive-integration.test.tsx`.

When a navigation flow changes, check by hand:

1. **One navigation modal.** Drill title → franchise → title: only one
   open navigation Dialog exists at any time.
2. **Back.** The previous level reappears from its cache, no spinner.
3. **Stack patch.** Add a title inside the window, go Back to its
   franchise: the badge already shows the new state.
4. **Surfaces.** Close the window: the page behind shows the new state
   without a reload; on `/nest` or `/wishlist` a title moved to the
   other bucket is gone, and a NEW title added from inside appears in
   the list.
5. **Composite identity.** Where a surface mixes movies and series, a
   change to a movie does not show on a series with the same number.
   Look for `Map<number,` and `.find(x => x.tmdbId === id)` in new code.
