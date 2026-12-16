# Features

```
Source of truth: UI behavior implemented in app/*
```

> User flow + technical flow for each major feature. Endpoint details
> in `API_FLOW.md`. UI components live in `components/`.

---

## Preview mode vs Library mode

Two write semantics coexist for TMDB titles. Don't confuse them.

**Preview mode** — `GET /api/media/[mediaType]/[tmdbId]`

- Read-only from the user's perspective.
- **Creates `MediaItem` if missing** (via `getOrCreateMediaItem`) so the
  catalog row gets cached on first preview.
- **Never creates `UserMedia`.** The user is not "adding" the title.
- Used by Discover preview dialog, People filmography preview, Top-by-year
  detail view.

**Library mode** — `POST /api/movies`

- Creates a `UserMedia` edge between the user and the `MediaItem`.
- If the `MediaItem` does not exist, it is created via the same
  `getOrCreateMediaItem` path.
- Idempotent — re-POSTing for an existing edge returns the current state.

Implication: opening preview repeatedly enriches the shared catalog but
never pollutes a user's Nest/Wishlist. Adding to library is a separate
explicit action.

---

## 1. Movie Search (Discover)

### User flow

1. User opens `/discover`.
2. Before typing, sees a "Trending this week" panel — up to 24 mixed
   movies + TV cards from TMDB. Header shows when the list was last
   refreshed; an Update button (next to a `(?)` tooltip) lets the user
   refresh on demand. The button is locked for 12 h after each
   successful refresh.
3. Types a title (and optionally a 4-digit year) into the search input.
4. Trending panel hides; sees up to 24 search results as cards with
   poster, title, rating, year, under a "Search results" header.
5. Each card shows badges if the title is already in their library
   (Nest or Wishlist). Hovering the grid cards reveals action buttons:
   "Add to Nest", "Add to Planned", "View Details".
6. Clicking a result either adds it to a list or opens the read-only
   preview dialog.

### Technical flow

- UI: `components/movie-search.tsx`, `components/movie-card.tsx`,
  `components/deep-dive/*` (the DeepDive window), `components/discover-trending.tsx`.
- Initial library snapshot: `GET /api/movies?summary=1` on mount →
  slim `{id, inWishList}[]` payload populates `existingIds` and
  `wishlistIds` for badges. Add-handlers patch the local sets after
  each successful POST so the panel doesn't re-fetch the library on
  every search.
- Search request: `GET /api/search?query=...&year=...` →
  `lib/media-search.ts → searchWithFallback`: the local catalogue
  (trigram index) first, TMDB `/search/multi` only when local hits are
  too few; results are merged and deduplicated by
  `(mediaType, tmdbId)`. Details: `API_FLOW.md → Search`.
- Trending panel: `GET /api/trending` →
  `lib/tmdb.ts → fetchTrendingWeek` → `/trending/all/week` on TMDB.
  Response cached in browser `localStorage` under
  `discover:trending:v2` (`{fetchedAt, items}`). First visit fetches
  once automatically; otherwise the cached list is shown indefinitely
  until the user clicks Update. No cron, no scheduled refresh — list
  can stay weeks or months stale; the "last updated …" label and
  tooltip make that explicit.
- "View Details": `GET /api/media/[mediaType]/[tmdbId]` →
  `formatMediaItem` payload → rendered by `<MediaDetails compact
  showActions={false} />`. The route may create the underlying
  `MediaItem` on first preview (so subsequent previews are cache hits).

---

## 2. Add to Personal Library (Nest / Wishlist)

### User flow

- From Discover: "Add to Nest" or "Add to Planned" on a search card.
- From the People page: same buttons appear in the credit grid /
  preview dialog.
- From Top-by-year: each card has +Nest / +Wishlist actions.
- From any modal preview (Discover, People, Top, Top-by-year): the
  preview-action row inside `<MediaDetails compact />` exposes the
  same Add buttons / "In Nest" / "Planned" labels — see Feature
  6's "Modal-preview action row" note.
- Optimistic toast + button state ("Added"/"Saved").
- The success toast ("Added to Nest!" / "Added to Planned!" / "Moved
  to Nest!") stays for 8 s and has an **Undo** button, on every surface
  that adds through `performLibraryAction`. Undo of an add removes the
  title from the library; undo of a move sends it back with the date it
  had before. The button is there only when the server confirmed that
  the click changed something (`created` / `previousBucketEnteredAt`,
  see `API_FLOW.md`) and the surface passed `onUndone`; the surface is
  put back only after the server confirmed the reversal. Not covered:
  bulk import and "Move multiple".

### Technical flow

- All client surfaces (movie-search, people-explorer, top-movie-card,
  the Top 10 mosaic, the Top 100 details pane, the DeepDive window, the
  franchise pane) funnel
  through `lib/library-actions.tsx →
  performLibraryAction(args)`. The helper picks POST vs PATCH based on
  `wasInLibrary`, sends a uniform request body, and emits unified
  success/error toasts ("Added to Nest!" / "Added to Wishlist!" /
  "Moved to Nest!"). Pre-centralization, six near-identical inline
  copies of this logic drifted on toast wording (e.g. "Success!" vs
  "Added to Nest!") and Move side-effects (only one of six set
  `inWatchList: true` on Move).
- Optimistic state mutation stays caller-side because each surface
  stores library status differently — id-Sets in movie-search,
  a single `statusOverrides` Map at `PeopleExplorer` (shared between
  every `FilmoCard` and the preview-modal handler), item-array
  `patchItem` in top-movies (mirrored across the hook's `cacheRef`
  so cross-bucket toggles stay consistent), modal-local
  `previewStatus` mirrored into the same `statusOverrides` Map on
  /people, etc. The pattern is uniform: snapshot → mutate locally →
  call `performLibraryAction(...)` → roll back on `{ ok: false }`.
- Underlying endpoint: `POST /api/movies` with
  `{ id: "tmdb-{mediaType}-{n}", mediaType, inWishList }` (the server
  takes the media type from the id).
- Server runs `getOrCreateMediaItem` (TMDB cache or fresh fetch +
  upsert), then upserts `UserMedia` for the session user.
- People sync runs only on **fresh** `MediaItem` (cache-miss branch),
  best-effort, never throws.
- The endpoint returns the formatted row with `people` projection.
- Frontend triggers `router.refresh()` (where applicable) so
  `/nest`/`/wishlist` pages re-fetch their server-rendered data.

> **Note**: `inWatchList` is hardcoded to `true` on insert, regardless
> of the destination. The Watchlist flag is orthogonal to Nest/Wishlist;
> see Feature 4 for how it's used downstream.

---

## 3. Watchlist flag (queued for watching)

### User flow

- A bookmark icon next to each item toggles "Watchlist".
- In **Nest**, Watchlist marks items the user wants to **rewatch**.
- In **Wishlist**, Watchlist marks items the user is **actively
  planning to watch soon**.
- The Random Pick uses Watchlist as one of two source modes (see #4).
- Items not in Watchlist appear under the "Watched" filter on Nest.

### Technical flow

- Toggle: `PATCH /api/movies/[id]?mediaType=...` with
  `{ inWatchList: true|false }`.
- Optimistic local update in `Dashboard` + rollback on failure.
- The open title stays open when its mark is taken off, also when the
  active filter no longer lists it (§ 5a).
- Server-side: just updates the boolean on `UserMedia`.

---

## 3a. Edit Watchlist — multi-select draft (bulk add/remove)

### User flow

1. On `/nest` or `/wishlist`, click **Edit Watchlist** - the icon
   button with a checklist beside the search, in the `MediaList`
   header row. While editing, that row shows **Save** and an **X**
   (cancel) in place of the two bulk-edit icons.
2. Each row's rating slot is replaced with a checkbox; until the user
   touches a row, it shows its **current** Watchlist membership.
3. Freely tick / untick rows (mouse or keyboard — see below). Counter
   in the row under the search shows `In Watchlist: X / Y` plus
   helper buttons `Select all` and `Remove all` that
   act on the current filter view.
4. Click **Save (+X / −Y)** to apply the diff (or "No changes" if
   the draft equals the current state — Save disabled then).
5. Cancel / Esc exits without applying.

### Keyboard navigation

- ArrowUp / ArrowDown move a focus ring through the whole shown list,
  auto-paginating when the cursor crosses page boundaries.
- Enter toggles the focused row.
- Mouse click on a row syncs the keyboard cursor to that row, so
  arrow keys continue from the click position (Excel/Finder model).

### Technical flow

- State owned by `Dashboard`: `editMode: 'watchlist' | 'move' | null`
  and `ticks: Map<string, boolean>`, only what the user has ticked or
  unticked in this mode. `kbFocusId: string | null` lives in `MediaList`.
- `selectedIds: Set<string>` (the *draft* membership) is computed: the
  user's tick, or `inWatchList` of the row as it is now. So a title that
  comes back while the mode is on - Undo, a refused delete, move or save -
  has its own mark, and Save does not take it off. Originally the set was
  copied from `inWatchList` on entering the mode: a title back by Undo
  was not in it, looked unticked, and Save removed its mark.
- Diff `{ toAdd, toRemove }` recomputed via `useMemo` on
  `[editMode, localMedia, selectedIds]`.
- Save: `POST /api/movies/watchlist/sync` with the diff. Server runs
  both `updateMany` calls in one Prisma transaction.
- Optimistic UX: Save flips local `inWatchList` immediately, exits
  edit mode, and the request flies in the background. While the
  request is in flight, `Dashboard` increments a `pendingBulkOps`
  counter that the right-pane `<MediaDetails>` reads to keep its
  single-row mutation buttons (Add/Remove from Watchlist, Move,
  Delete) disabled — prevents a row-level click from racing the
  bulk update mid-flight. Counter (not boolean) so a second bulk
  triggered before the first resolves doesn't unlock prematurely.
- Rollback on failure: snapshot of pre-mutation `inWatchList` flags
  per affected id; on error both `localMedia` and `detailsCache` are
  restored from the snapshot.

---

## 3b. Bulk Move (Nest ↔ Wishlist)

### User flow

1. Click **Move multiple** - the icon button beside the search: on
   `/nest` the ❤️ icon in sky-blue, on `/wishlist` the 📦 icon in green.
   Direction is implied by the page — never chosen by the user; the
   button's tooltip names it ("Move multiple - select several titles
   and move them to Planned" / "... to Nest"). (Originally the button was labelled
   "Move to Planned" / "Move to Nest" - the very words of the button
   under the poster, which moves the one open title. Renamed
   2026-11-28 so the two are told apart.)
2. Each row's rating slot is replaced with a coloured `→ ❤️` (on
   /nest) or `→ 📦` (on /wishlist) glyph: orange when ticked, grey
   when not.
3. Tick rows that should leave the current page. Confirm via
   **Move N to {Wishlist|Nest}** AlertDialog.
4. On Apply, ticked rows disappear from the current view and (after
   server commit) appear on the other page. The `inWatchList` marker
   of a moved row is not changed (same as single-row move).
5. Cancel / Esc exits without applying. In the dialog Esc closes only
   the dialog, the ticks stay; while the move is on its way it does
   nothing.

### Technical flow

- Same `editMode` and `ticks` as Edit Watchlist; `selectedIds` is the
  ticked rows alone, empty on enter (action selection, not membership).
- Apply: `POST /api/movies/move/bulk` `{ fromWishList, ids }`. Server
  resolves library ids → `UserMedia.id` via the same split-by-mediaType
  + `tmdbId IN (...)` lookup as `/sync`, then a single `updateMany`
  flips `inWishList` (and stamps `bucketEnteredAt`); `inWatchList` is
  not written.
- Optimistic update in `Dashboard.handleBulkMove`: filter moved rows
  out of `localMedia`, drop their `detailsCache` entries. If the open
  title is among them, its neighbour opens (§ 5a); if not, or if none is
  open, nothing changes on the right. Same `pendingBulkOps` lock as
  Edit Watchlist guards the right-pane buttons while the request flies.
- Heart-icon affordance: in Move mode on `/nest`, the per-row
  `→ ❤️` glyph fills (`fill-current`) when its checkbox is ticked,
  and the toolbar **Move N to Wishlist** button's heart fills when
  `moveCount > 0`. PackagePlus (the /wishlist counterpart) has no
  filled state.
- Rollback on failure: every row returns to its own place in
  `localMedia` (titles of equal rating are listed in that order, so
  another place could be another page), and so do the open title and the
  position, unless the user has changed them since.

### Mutual exclusion with Edit Watchlist

The two edit modes use the same UI surface (checkboxes/glyphs in the
list, frozen right pane, Esc handler) but different semantics. They
are mutually exclusive at the type level via `editMode` union — only
one mode can be active at a time. Entry buttons are hidden by the
cluster swap; in-mode the only visible cluster is Save/Cancel (for
watchlist) or Move-Apply/Cancel (for move).

---

## 4. Random Movie Pick

### User flow

1. Apply filters / search to narrow the list.
2. Choose source mode via toggle: **Watchlist** (only filtered items
   that are also in Watchlist) or **Filtered** (everything currently
   visible).
3. Press **Random Pick**. The button sinks a little, like a real one.
4. One random title opens at once, and the list goes to its page.
5. In Watchlist mode, the picked item is automatically removed from
   Watchlist so it won't come up again until re-added. In Filtered
   mode, nothing is mutated.
6. Under the Watchlist filter the picked title leaves the list with its
   mark. It stays open on the right, and the list stays on its page.
7. Disabled when the source pool is empty.

### Technical flow

- UI lives in `components/counters-bar.tsx`. Source pool =
  `searchFilteredMedia` from `Dashboard`. `CountersBar` only chooses the
  title; `Dashboard.pickTitle` opens it and the page follows (§ 5a).
- A shuffled bag of ids avoids a repeat until every title of the pool
  has come up; another pool starts a new bag.
- The title opens in the click itself. Nothing waits for the server or
  for the button.
- Watchlist mode: `inWatchList: false` is set at once and sent with
  `PATCH /api/movies/[id]`. Until the answer the button takes no second
  pick: it is `aria-disabled`, not `disabled`, which would take the
  keyboard focus off it. A refusal brings back the mark, the title that
  was open and the page, unless the user has changed them since, and a
  toast says so.
- Filtered mode: nothing is written.
- The press is plain CSS on that one button: `scale(0.96)` and two
  pixels down in 120 ms, nothing with `prefers-reduced-motion`. A mouse,
  a touch and the space bar show it; Enter picks without it, because the
  browser does not make the button `:active` for that key.

> Originally the title opened after the button had shaken for 0.8 s and
> the server had answered, so a pick could take the view away from
> whatever the user had done meanwhile. The page was counted from the
> order of adding and 23 rows, not from the list on screen.

---

## 5. Filters & Statistics

### User flow

- Both Nest and Wishlist share filters: type (movie/series), watchlist
  status, director/writer, star, genre, year.
- Filters are **faceted** — selecting a director trims the genre and
  star lists to only what appears in their films.
- Counter chips above the list show how many items match each filter.
- "Reset all" clears everything.

### Technical flow

- Local-only — filters never round-trip the server.
- `Dashboard` (in `components/dashboard.tsx`) computes a chain:
  - `typeFilteredMedia` from `selectedFilter` (movies/series/watchlist/watched/all)
  - `availablePersons`/`availableStars`/`availableGenres`/`availableYears`
    via `useMemo` over the partially-filtered set, so each list shows
    only options that wouldn't produce an empty result.
  - `filteredMedia` applies all filters; `searchFilteredMedia` adds
    the diacritics-insensitive title/genre search.
- Director and Stars dropdowns (`components/counters-bar.tsx`) render
  hybrid: when the cross-filtered list contains ≤ 200 unique names,
  the full list is shown immediately on open (browse mode); above
  that threshold the popup shows a "Type to search…" hint with a
  `(?)` tooltip and renders only matches once the user starts typing,
  capped at 200 to keep the DOM small. Genre/Year dropdowns (low
  cardinality) always render the full list.
- Search normalization (`lib/search-normalization.ts → matchesSearch`)
  is diacritics-insensitive and treats hyphens / en-dashes / em-dashes
  as word boundaries — so "X Files" matches "X-Files",
  "Spider-Man" matches "spider man", etc. Used by both the in-page
  search input and the dropdown filtering.
- Auto-clear: each filter is cleared if its current value disappears
  from `availableX` (e.g. director "Christopher Nolan" goes away when
  user filters to TV series).
  Not while the library is empty: then no list offers anything, which
  says nothing about the filter.
- Sort: ascending/descending by `imdbRating` (string-cast to number).
  Titles of equal rating keep the order of adding, newest first.
- Persistence: everything the user has set survives leaving the page
  within the tab - see § 5a.

---

## 5a. The list: position, open title, number of rows

How the left list of `/nest` and `/wishlist` and the title open on the
right belong together. `components/dashboard.tsx` owns all of it;
`components/media-list.tsx` draws one page and reports what the user
does and how much room it has; the calculations are pure functions in
`lib/list-position.ts`. (`/franchises` has a list of its own,
`components/franchises/franchises-list.tsx`. It shares the number of rows
and stands at a row too, but always goes to the open franchise.)

### Which title is open

| What happens | Open title | List |
|---|---|---|
| Filter changed | none | page 1 |
| Order changed | the first one (none during a search or in a bulk edit mode) | page 1 |
| Typing in the search | none | page 1 |
| Search cleared | the first one (none in a bulk edit mode) | page 1 |
| Row, arrow key, Random Pick | that one | its page |
| Page turned | stays | that page |
| The title drops out of the filter (its mark taken off) | stays | stays |
| The title leaves the library (delete, move, bulk move, DeepDive, another tab) | the next one in the order shown, else the previous, else none | goes along if it was following the title |
| Titles come or go with none open | none | stays |
| Undo of a move | the title that comes back | its page |

- `selectedId === null` is the only "nothing open". Nothing opens as a
  side effect of paging or of a list that got shorter.
- Arrow keys with no open title in the list enter the page on screen:
  Down takes its first row, Up its last.

### Where the list stands

- The state is a row, not a page: `{ index, id }`. `id` is the title the
  list follows - set by opening one, or by turning to the page that
  holds it - and null while the user only turns pages. `index` is the
  row to stand at when there is nothing to follow, or when the title is
  not in the list.
- The page, the number of pages and the rows are computed from it at
  render (`resolvePosition`), never stored. A row past the end becomes
  the last one there and then.
- There is one order, `listedMedia`: filters, search, rating. The page,
  the neighbour and the first row all come from it.

### How many rows

- As many rows of one line as the box of the list has room for, at least
  one, with no upper limit: `(height + gap) / (row + gap)`, rounded
  down. About 11 on a 1366x768 screen, 21 on Full HD, 33 on 4K at
  125 %, 45 on 4K at 100 %.
- The list measures before the first paint and then with a
  `ResizeObserver` (`hooks/use-rows-that-fit.ts`, also for `/franchises`). It reads the height of the box and the styles of a
  row, which the number of rows does not change, so a measurement never
  causes another.
- When the height changes, the row the list stands at stays on screen,
  and the page comes back when the height does. Rows come and go at
  once, without the animations of a delete or a page turn.
- A title of two lines is not cut; its page scrolls a little.
- The bulk edit modes do not move the rows: their bar is left out of the
  calculation, the rows there are a little lower instead.
- The loading state (`components/dashboard-skeleton.tsx`) shows the same
  rows in the same places. Keep it in step with the list.

### What is kept, and how it comes back

- `sessionStorage`, one entry per page (`dashboard:nest`,
  `dashboard:wishlist`): the open title or null, the position, the sort
  direction, the filters and the search. Not the edit mode.
- It is restored before the first paint. Until then the right pane is an
  empty frame, and no details are asked for: the server cannot know the
  saved view.
- No saved selection - a first visit - opens the first title shown. A
  saved null stays null. A saved title that has left the library is
  replaced by its neighbour - but only when the refresh asked for on
  mount confirms it: the copy of the page a browser Back shows first may
  be an old one, without a title added since.
- An empty library saves the sort and the filters, but no selection:
  having no titles is not the same as having closed one. The first
  titles to come are met as on a first visit.

### An operation that ends later

The user's last step wins. An operation that changes the view
(`beginOperation` in `Dashboard`) notes the user's steps as it begins.
When it ends - or is refused - it changes the open title and the
position each only if the user has not changed it since. The data change
all the same: a mark taken off stays off, a refused delete brings its
row back.

> Originally the page number lived in both `Dashboard` and `MediaList`,
> and effects copied it from one to the other after a render. Out of
> that came rows that blinked, a filter that did not return to page 1, a
> title that opened by itself, and rows that took no clicks.

---

## 6. Title Preview / Details Flow

### User flow

- From any list (Nest, Wishlist, Discover, People filmography,
  Top-by-year), click a title to open the detail view.
- Shows poster, tagline, year, country, genre, runtime, rating,
  director/writer/cast (clickable), production companies, budget /
  revenue (movies) or seasons / episodes / runtime (TV).
- Layout of the info column (`MediaDetails`): a header with the title,
  tagline and one line of facts (rating · year · type · runtime, or
  number of seasons for TV) and, under it, a row of chips (Trailer,
  IMDb, Top 10, Franchise, More like this). On viewports taller than
  1080px the header and the chips span both columns, so the first card
  and the poster start on one line; on shorter ones they open the left
  column and the poster stays at the top. Then three cards - **Overview** (genres,
  description), **Cast & crew**, **Details** (budget / revenue or
  episodes / episode runtime, country, production, awards) - with
  headings in the accent colour. (Originally every field was a card of
  its own, with the description at the bottom.)
- The poster (`lib/details-poster.ts`) is 420px wide and grows on
  `/nest`, `/wishlist` and the Top 100 where the pane has room to
  spare: up to 497px, with at least 40rem left for the text beside it,
  and only as far as nothing begins to scroll - 497 x 745 on a 4K screen
  at 125%, still 420 in a window of 1305px.
  Screens up to 1080px tall and the DeepDive window keep the 420px. The
  browser picks TMDb's `w500` or `w780` by the drawn size and the pixel
  density. The loading state uses the same rule. (Originally 420px on
  every screen, always `w500`, through `next/image`.)
- The title's TMDb backdrop is the background of the whole details pane
  on `/nest` and `/wishlist` and of the movie level of the DeepDive
  window (`lib/backdrop-background.ts`): it covers the surface, stays
  put while the content scrolls and darkens towards the bottom and in
  the top-left corner, under the title and links, while the top right
  stays bright. In the light theme it lightens towards the bottom, more
  gently, with a white glow under the title and links and another in the
  bottom-right corner, under the "Watch via TMDB" note (it used to be
  washed with pale indigo, then lightened evenly). TMDb serves
  backdrops in 16:9 only. The list rows of `/nest` and `/wishlist` do
  not carry the backdrop, so it appears when the full details arrive.
  (For a while it was a banner behind the header - a strip of about a
  third of the frame, which cut faces.)
- **Frames**: a title's frames - TMDb's backdrops without a language,
  re-uploads hidden by fingerprint, the title's own backdrop first
  (`components/backdrop-frames.tsx`), fetched when the details of a title
  first show (`GET /api/media/[mediaType]/[tmdbId]/backdrops`, then served
  from `MediaItem.backdropsJson`).
  - Everywhere the details show (`/nest`, `/wishlist` and the DeepDive
    window): a **Frames** card under the info cards with four frames - eight
    in two rows on `/nest`, `/wishlist` and the Top 100 in a window of at
    least 1780 x 1530, for a title that has them - those
    with at most 2 votes on TMDb, since promotional art collects the votes
    and sits at the top (TMDb does not mark which backdrops are frames of
    the film; a heuristic) - and the whole card opens the gallery: the frame
    large, arrows and ← →, "n / N", a strip of all frames, scrolled by the
    mouse wheel (over the frame the wheel leafs). Leafing in the gallery
    never changes the background.
  - On `/nest` and `/wishlist` only, the background can be set: the
    pane's background is the frame the user saved for the title
    (`UserMedia.backdropPathOverride`), else the title's own backdrop. A
    switcher at the right of the title - "no background", previous,
    "n / N", next, an eye, then a pin and a reset - leafs through the frames
    behind the pane as a preview; while the frame on screen is not the
    saved one, the pin (amber in the dark theme, indigo in the light one)
    saves it, and the reset drops the preview and goes back to the saved
    frame, saving nothing. (Originally the reset went back to the title's
    own backdrop; now that is frame 1 / N, set like any other.) The eye
    hides the details and the scrims
    for a while, to see the frame whole. "No background" turns the frame off
    for the title (`UserMedia.backdropHidden`) - the pane then looks like
    that of a title without a backdrop, the button stays pressed and the
    rest of the switcher is dimmed - and back on, to the frame saved before.
    The gallery there has "Set as background" too, which also turns a
    background that was off back on. (It also had "Reset background", back
    to the title's own backdrop - taken out for the same reason.) All save
    through
    `PATCH /api/movies/[id]` `{ backdropPathOverride, backdropHidden }`;
    without saving, another title or a reload shows the saved frame again.
  - In the DeepDive window the background stays the title's own backdrop:
    no switcher, and the gallery has no buttons.
- **Trailer / IMDb**: chips at the start of the row of chips under the
  header, in the same style as Top 10, franchise and More like this -
  a Trailer chip (when `hasTrailer`) opens the trailer dialog, an IMDb
  chip (when `imdbId` matches `/^tt\d+$/`) opens
  `https://www.imdb.com/title/{imdbId}/` in a new tab
  (`target="_blank"`, `rel="noopener noreferrer"`). (Originally two
  buttons above the poster, or under the header on viewports ≤1080px
  tall.)
- For Nest/Wishlist owned-row view (`showActions=true`): Add to
  Watchlist, Move to Planned/Nest, Delete - one row on every screen,
  Delete an icon at its end; on screens up to 1080px tall with a tighter
  padding, so the labels fit. (Originally the row was for screens wider
  than 1800px and taller than 1080px only; elsewhere the three were
  stacked.)
- A single-row move is not confirmed by a dialog. Its "Moved to ..."
  toast stays for 8 s and has an **Undo** button
  (`Dashboard.handleMove`): the row returns to the list, is selected
  again, and is sent back with the `bucketEnteredAt` it had before, so
  it does not look newly added. Undo waits for the move's own request
  to finish; if the undo request is not confirmed the row is shown as
  moved again and the page is refreshed from the server.
- **Modal-preview action row**: when `MediaDetails` is rendered
  inside a preview modal (Discover, People, Top, Top-by-year) AND
  the parent passes `previewActions={...}`, a 3-state row appears
  under the poster - two slots side by side, each half the column, as
  the collection actions on /nest and /wishlist: Planned on the left,
  Nest on the right (the owner's order; originally the slots were
  stacked, Nest on top):
  - **Not in library**: `[Add to Planned]` + `[Add to Nest]` outline
    buttons.
  - **In Planned**: the "Planned" label + `[Move to Nest]` outline
    button.
  - **In Nest**: the "In Nest" label only, across the whole row
    (Wishlist relation dropped).
  Color convention (all surfaces): not-added actions are outline
  buttons, added states are status labels (`LibraryBadge`) - a soft
  tinted pill with a check mark, no border and no solid fill, so that
  they cannot be taken for one more button. Originally they were solid
  boxes of the same size and place as the Add buttons and read as
  buttons that do nothing; plain coloured text, tried next, was too
  faint. The one solid form left is the small tag in the corner of a
  poster. On the hover overlay of a poster card the label is a tinted
  bar of the size and shape of the "View Details" button under it,
  without a border of its own (variants `overlay` / `overlayCompact`);
  as a larger pill it was the loudest thing on the card. Nest = green,
  Planned = sky blue (same hue in both themes).
  Watchlist toggle and Delete are NOT shown here — those belong to
  owned-row surfaces (`/nest`, `/wishlist`).

### Technical flow

- Component: `components/media-details.tsx` (`MediaDetails`).
- Props:
  - `showActions = true` — controls the owned-row mutation buttons
    (Watchlist/Move/Delete); set to `false` in modal previews.
  - `compact = false` — strips outer chrome for embedding in dialogs.
  - `onLibraryChange` — callback the parent uses to refresh server
    data (e.g. Top-by-year modal calling `router.refresh()` on `/nest`).
  - `previewActions?: { isInNest, isInWishlist, onAddToNest, onAddToWishlist }`
    — when provided alongside `showActions={false}`, renders the
    modal-preview action row described above. Add semantics are
    owned by the parent (each modal builds these handlers around
    `lib/library-actions.tsx → performLibraryAction` plus its own
    optimistic-state mutator). MediaDetails itself just fires the
    callbacks.
- For **read-only previews** (e.g. compact dialog without
  `previewActions`): renders the same component as a pure read-only
  view inside the DeepDive window, which fetches via
  `GET /api/media/[mediaType]/[tmdbId]`.
- Trailer playback: in-page modal renders a YouTube embed for
  `trailerKey`. The trailer is detected in the server response —
  `hasTrailer = trailerSite === 'YouTube' && Boolean(trailerKey)`.
- Clickable people: each director/writer/cast token routes to
  `/people?tmdbPersonId=...` (or similar — see `PeopleExplorer` for
  the deep-link logic).
- Modal-preview entrypoints + their library-status sources:
  - `/discover` — the DeepDive window opened from `MovieSearch`; status
    derived from `existingIds`/`wishlistIds` arrays already loaded
    via `GET /api/movies?summary=1`.
  - `/top-movies` — the DeepDive window opened from `TopMoviesExplorer`;
    status read from the cached `items` array (each TopMovieItem
    carries `inLibrary`/`inWishList`).
  - Top-by-year/decade modal (from `MediaDetails` on `/nest` and
    `/wishlist`) — detail-view renders `MediaDetails` directly with
    status from the modal's own `items` cacheRef.
  - `/people` — inline `<Dialog>` in `PeopleExplorer`. Status is
    captured at preview-open time and threaded through `onPreview`'s
    optional 3rd arg `(tmdbId, mediaType, status?: LibraryStatus)`.
    `handleAddToLibraryFromPreview` updates both `previewStatus`
    (modal labels) and the top-level `statusOverrides` Map (card
    badges) in lockstep, with both rolled back on `{ ok: false }` —
    so closing the modal after an add leaves the originating
    FilmoCard already showing the new status.

---

## 7. Top (Movies & TV)

### User flow

1. User opens `/top-movies` (route name retained; page covers both
   movies and TV).
2. One bar on top, at the full page width: "Top", then the media-type
   toggle **Movies | Series**, and three more toggles with
   mediaType-aware contents (size on the right):
3. The toggles:
   - **Mode**: All-Time (default) ↔ **Year** (movies) / **Decade** (TV).
     The year / decade picker appears only in that mode.
   - **Size**: Top 10 (default) ↔ Top 100. Top 10 renders as a mosaic of
     ten tiles that fills the screen (the higher the place, the bigger
     the tile - see PAGES.md); Top 100 renders as `/nest` does - the
     list on the left, the open title's details on the right, without
     changing its poster or background.
   - **Sort tab**: Rating ↔ Revenue — **shown for movies only**. TV is
     rating-only (TMDB has no revenue data for series), so the sort tabs
     hide entirely on the TV branch. A `(?)` info icon next to the
     switch explains how the lists are built: Top Rated weighs each
     rating by its number of votes (see "Rating order" below) and leaves
     out titles under a minimum TMDB vote count, so it is usually
     shorter than Top Grossing for the same year, which has no such
     threshold.
4. Each tile shows a poster (a frame on #1, #3, #4), rank, year,
   rating/votes (or revenue $X.XB on the movie revenue tab); #1 also the
   overview. Planned / Nest / Details buttons on hover or focus (#1
   always).
5. Clicking a Top 10 tile opens the preview dialog with full details;
   clicking a Top 100 row opens the title in the details pane beside
   the list. Both use the row's mediaType, so TV cards hit
   `/api/media/tv/{tmdbId}` and movie cards hit
   `/api/media/movie/{tmdbId}`.
6. URL state
   (`?mediaType=...&mode=...&year=...&decade=...&sort=...&size=...`) is
   the source of truth — deep links work; on first visit without URL
   params, last selection is restored from `sessionStorage`.

### Technical flow

- UI: `components/top-movies/top-movies-explorer.tsx`,
  `top-movies-mosaic.tsx` (size=10), `top-movie-card.tsx` (the
  `TopMovieItem` type; the card itself is used by the DeepDive
  lists), `top-movies-tabs.tsx` (sort, movies-only),
  `top-movies-list.tsx` + `top-movie-details-pane.tsx` (size=100: the
  sidebar list and the details pane),
  `media-type-toggle.tsx` (Movies/Series),
  `decade-picker.tsx` (TV decade dropdown over `SUPPORTED_DECADES`),
  `use-top-movies.ts` (unified hook — branches on `(mediaType, mode)`
  to dispatch to the matching endpoint).
- **First-visit defaults**: `mediaType='movie'`, `mode='all-time'`,
  `sort='revenue'`, `size=10`, `year=currentYear`, `decade=2020`.
  Returning users hydrate from `sessionStorage['topMovies:state']`
  (shape `{mediaType, mode, year, decade, sort, size}` — legacy
  pre-TV reads tolerated, missing fields fall through to defaults).
- **Cross-mediaType coercion** at write time: switching from movies/Year
  to Series translates intent — mode becomes `decade` (preserving "I want
  a time bucket" semantics). Series → movies/Decade flips back to `year`.
  TV with `sort='revenue'` is automatically rewritten to `sort='rating'`
  on the URL writer to prevent invalid combinations.
- **Movies endpoints** (existing):
  - `GET /api/movies/top-by-year?year=YYYY&sort=rating|revenue&limit=10|100`
    — `TopMovieRanking` snapshot path (DB-first), with a TMDB discover
    fallback for un-backfilled future years.
  - `GET /api/movies/top-all-time?sort=rating|revenue&limit=10|100|500`
    — derived directly from `MediaItem` (no snapshot, no fallback).
- **TV endpoints** (new):
  - `GET /api/series/top-by-decade?decade=YYYY&limit=10|100` — reads
    `TopMovieRanking` rows where `mediaType='tv' AND year=<decade-start>`.
    Strictly DB-only; no TMDB fallback. Returns `404` when the requested
    decade has no snapshot (legitimate for very sparse periods).
    Decade allowlist: `{1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020}`.
    1940s is intentionally excluded — TMDB has no TV from that decade
    meeting the `vote_count.gte=200` threshold.
  - `GET /api/series/top-all-time?limit=10|100|500` — derived from
    `MediaItem` where `mediaType='tv'` ordered by weighted rating with a
    proportionally smaller vote-count floor (1000 vs 5000 for movies).
    No `sort` query — implicit `'rating'`.
- **Rating order - weighted rating** (`lib/ranking-service.ts →
  rankByWeightedRating`), the same in every rating top (movies per year,
  series per decade, all-time movies and series):
  `WR = v/(v+m)·R + m/(v+m)·C`, where R is the title's TMDB average, v
  its votes counted up to 10,000, C the mean rating of the pool and m the
  median votes in it. A title with few votes is pulled towards the pool's
  mean; C and m come from the pool, so the rule fits a 1950s decade and a
  recent year alike. The cap keeps the tops about quality, not
  popularity: past 10,000 votes more votes give no edge. Without the
  cap TMDB's compressed counts turned the all-time movie top into a
  popularity sort (The Godfather Part II 5th → 17th, 12 Angry Men 4th →
  30th). A small fixed m (300), and on 2026-12-02 the median halved or
  less, was tried for the year and decade pools and rejected: titles
  rated by a few hundred fans (9.6 from 439, 9.9 from 143) climbed back
  to the top.
  The vote floors stay as the entry bar (per year / decade: 100 movies,
  200 series; all-time: 5000 / 1000). **All-time movies** use a fixed
  m = 300 instead of the median: above 5,000 votes the floor already
  keeps fandom out, so the order is nearly the plain rating (the top 100
  differs from it by one title). Until 2026-12-02 the floor was 10,000
  with the median as m: that kept out classics TMDB's small audience has
  only 5-10 thousand votes on (Casablanca, Rear Window, Vertigo,
  Apocalypse Now, City of God, Princess Mononoke); 27 titles of the top
  100 changed. Lowering the floor alone was not enough - the pool's
  median (about 8,200) put Casablanca 128th. The movie per-year floor
  was 500 until a
  one-off calibration on 2026-12-01 against an IMDb-style reference
  (IMDb's non-commercial ratings, used offline for the comparison only;
  the app reads nothing from IMDb): at 500 older years had almost nothing
  to rank (1970 - 17 titles) and missed the classics; at 100 they share
  84-96% of the reference top 50 instead of 28-36%, the top 10s unchanged.
  The same calibration found no floor or weight that brought the series
  closer (TMDB's audience rates anime and K-drama higher); for the
  all-time movies it scored the 5,000 floor best (top 50: 78% of the
  reference vs 76% at 10,000). The pool of a snapshot is the
  top-rated (5 discover pages) plus the most-voted (10 pages, same floor)
  of the year or decade; the first 100 by WR are stored. The all-time
  tops read the whole pool above their floor from `MediaItem`. Ties: more
  votes first. Revenue tops are unchanged (TMDB's revenue order). The
  `top-by-year` TMDB fallback (a year with no snapshot) still lists one
  discover page in TMDB's bare-rating order. Ranks feed the People
  leaderboard (`lib/people-leaderboard.ts`), so it follows the new order.
  Originally the rating tops sorted by the bare average above the floor;
  after the 2026-12-01 refresh the 2020s series were led by fresh titles
  with a few hundred votes (9.6 from 436 above Arcane's 8.7 from 6,350),
  which is why the weighting was introduced. Changing it needs the rating
  snapshots rebuilt: `npx tsx scripts/backfill-top-movie-rankings.ts
  --sort=rating` and `npx tsx scripts/backfill-tv-rankings.ts`.
- Both TV endpoints share the same `TopMovieItem` response shape as
  movies (with `mediaType: 'tv'`); `<TopMoviesMosaic />` and
  `<TopMoviesList />` consume both without branching. Each item carries
  `backdropPath` (the mosaic's frames) - also on the `top-by-year`
  TMDB fallback.
- `?limit` allowlist:
  - `top-by-year` / `top-by-decade`: `{10, 100}` (UI sizes only)
  - `top-all-time` (movies AND series): `{10, 100, 500}` (500 is a
    historical buffer-pool size kept on the contract; it powered an
    earlier on-Search-page suggestions widget that has been replaced
    by `/api/trending`. Preserved here so future deeper-list features
    don't need a contract change.)
- Snapshot generation:
  - Movies: `scripts/backfill-top-movie-rankings.ts` (1870→current ×
    {rating, revenue}) + `update-current-year-snapshots.ts` (monthly).
  - TV: `scripts/backfill-tv-rankings.ts` (1950s→2020s × rating only) —
    `npm run backfill:tv-rankings`. One-time cost ~10–15 min cold; warm
    rebuilds take seconds (catalog is cached).
- Revenue numbers come from `MediaItem.revenue` (BigInt → Number) on
  movie endpoints only. TV `revenue` is always `null`.
- Library status decoration: `getLibraryStatusByTmdbIds` is mediaType-
  aware — call it with `'tv'` for TV endpoints so user library flags
  correctly mark TV cards.
- Add-to-library from a card → `POST /api/movies` → optimistic UI
  update → `router.refresh()` so /nest re-renders if the user
  navigates back. (Endpoint name historical; handles both movies and
  TV based on the `mediaType` field in the body.)
- `<MediaDetails>` inside the preview dialog uses
  `compact + showActions`. The DeepDive window
  receives the dynamic mediaType so it hits the right
  `/api/media/{movie|tv}/{tmdbId}` endpoint.
- The ranking level of the DeepDive window
  (`components/deep-dive/deep-dive-ranking-content.tsx`) is invoked from
  the `<MediaDetails>` panel on `/nest` and `/wishlist` when the user
  clicks the **Top 10 of …** chip - in the row of chips under the
  header, next to the franchise and "More like this"
  chips (originally a gradient pill inside the Year cell, with
  Franchise and Recommendations as cards of their own). Surfaces "what
  else is top in this year/decade" without leaving the page. Two
  modes via the `mediaType` prop:
  - `mediaType='movie'` (default): hits
    `/api/movies/top-by-year?year=&sort=` with the release year;
    `<TopMoviesTabs>` (Top Rated / Top Grossing switch) is visible.
  - `mediaType='tv'`: hits `/api/series/top-by-decade?decade=` with
    the decade-start year (e.g. `"1990"` for 1990s); rating-only, so
    `<TopMoviesTabs>` is hidden. The button is computed from the
    show's start year, snapped to a decade, and gated to the
    `SUPPORTED_DECADES` range (1950..2020) — TV with a year outside
    that range falls back to the plain year row with no button.
  Detail-view fetch is unchanged (`/api/media/{mediaType}/{tmdbId}`)
  and works for both movie and TV ranking entries.

---

## 8. People Explorer

### User flow

1. `/people` shows a search input.
2. User types a name (Cyrillic / accents OK — diacritics-insensitive
   match).
3. Results appear from local DB first (popular Persons), then from
   TMDB if local has nothing.
4. Selecting a TMDB-only result imports it on demand.
5. Person page shows bio, photos, filmography (cast + crew, split
   into tabs).
6. Each filmography item shows whether it's in user's library, with
   add buttons. The items are poster cards - the same `MovieCard` grid
   view as on `/discover`, in its dense variant (`compact`) with the
   person's role as a caption line under the year and rating; the
   buttons ("Nest", "Planned", "Details") appear on hover. Two to seven
   cards per row depending on the width. (Originally horizontal tiles
   with a small poster, role chips and a "View Details" button.)

### Technical flow

- UI: `components/people-explorer.tsx` (search, the list and the page state) and
  `components/people/` (the person panel, its two tabs, the filmography card).
- Default leaderboard (when search box is empty): `GET /api/people/top`
  — Top Directors / Top Actors ranked by `SUM(101 - rank)` across the
  person's `TopMovieRanking` rows. Backed by an in-memory 1 h cache in
  `lib/people-leaderboard.ts`. No new schema, no Redis, no cron.
- Search: `POST /api/people/search` (DB+TMDB hybrid). For broader
  TMDB-only search there's `POST /api/people/search-tmdb`.
- Open person: `GET /api/people/[id]` — populates `Person` and
  `PersonCredit` lazily, with the cache-fill semantics described
  in `API_FLOW.md` and `lib/person-cache.ts`.
- Import (TMDB-only result): `POST /api/people/import`.
- Noise filter: cast self-appearances, talk shows, awards, "behind
  the scenes" entries get filtered out by `isRelevantCredit`. Crew
  is restricted to authorship roles (Director / Creator / Writer /
  Screenplay / Story / Teleplay).
- Library status: each credit item carries a `libraryStatus` block
  resolved by joining `PersonCredit.mediaId` to `MediaItem.tmdbId`
  and then to the user's `UserMedia`.
- "Add to Nest/Wishlist" from a credit grid opens the same `POST
  /api/movies` flow as Discover.

---

## 8a. Known For

### User flow

1. Opening a person lands on the **Information** tab. On a wide panel
   it has three columns: the photo with the facts under it, the
   biography, and **Known For** at the right edge, as narrow as its
   posters, so the biography gets the width in between. Narrower, Known
   For moves under the biography (lines of about 60 characters);
   narrower still, everything stacks, the photo beside the facts.
2. Up to 12 titles - the ones the person is most known for, one ranking
   across movies and series (no quota of either) - as bare posters, three
   to a row: no title, rating or status over them, a slight zoom on hover;
   a click opens the title's details in the DeepDive window, like a
   filmography credit. Beside the biography the posters are sized so
   that all twelve fit the screen without scrolling - about 100 x 150 px
   on a 1920 x 1080 screen; under the biography they fill its width and
   the tab scrolls. (Originally a horizontal strip of 10 posters above
   the biography, scrolled by the mouse wheel, and the biography ran
   across the whole panel under the photo. For a while they were the
   filmography's cards, with text over the poster.)
3. A title without a poster shows its name in place of it.
4. The **Filmography** tab offers a **Known For** sort mode alongside
   Newest / Oldest / Rating.

### Technical flow

- UI: `components/people/information-tab.tsx` — `InformationTab` (Known For, sized by
  `fitKnownForTiles` from `components/people/known-for.ts`) and
  `components/people/filmography-tab.tsx` — `FilmographyTab` (the sort mode).
- Score: `knownForScore = baseScore × episodeFactor` where
  `baseScore = log10(voteCount + 1)^2 * voteAverage` (title fame ×
  quality) and `episodeFactor = 1 + log10(episodeCount + 1)` (TV
  role-size weight; always ≥ 1, never a penalty). `vote_count` carries
  cumulative fame, `vote_average` carries quality; TMDb `popularity` is
  deliberately excluded (recency/airing-skewed — it surfaces talk-show
  cameos over iconic films). `episodeFactor` keeps a famous show from
  burying a person's signature TV role just because the show is famous:
  a 1-episode credit gets ~1.30, a 91-episode series-regular gets
  ~2.96. Movies and pre-backfill TV have `episodeCount = NULL` → factor
  1 (movies unchanged from the original voteCount-only era; pre-backfill
  TV self-heals via TTL). `compareByKnownFor` (score desc → voteCount
  desc → title asc) is shared by the strip and the sort, so the ordering
  rule lives in one place.
- Role-aware pool (`selectKnownFor`): the strip ranks the credits of
  the person's PRIMARY role, picked by TMDb `knownForDepartment` —
  `Acting` (or null) → cast credits; any other department (Directing,
  Writing, …) → crew credits filtered by matching `department`. So a
  director's Known For shows the films they directed, not the odd
  film they had a cameo in.
- Movies + TV are ranked separately (`rankKnownForByType` — movie vs
  TV vote counts sit on different scales) then merged
  balanced-with-backfill: aim 5 + 5, backfill the shortfall from the
  other type; top 10, deduped by `tmdbId`.
- The Filmography `knownFor` sort reuses `compareByKnownFor` but is
  role-blind — it orders the whole displayed list, not a curated pool.
- Data: `PersonCredit.voteCount` + `PersonCredit.episodeCount` (TMDB
  `vote_count` + `episode_count`, persisted by `lib/person-cache.ts` on
  every refresh) are exposed by `GET /api/people/[id]`. Pre-backfill /
  not-yet-warmed rows have both NULL; the feature degrades gracefully
  (NULL → neutral fallback in each factor) and the long tail self-heals
  via TTL refresh. One-time historical backfill of both fields in a
  single re-sync:
  `scripts/maintenance/backfill-person-credit-vote-count.ts`
  (fail-closed CLI — see the script header). Full design + as-shipped
  notes (including the episode_count follow-up):
  `docs/plans/KNOWN_FOR_SECTION.md`.

---

## 9. Account Linking (Google)

See `AUTH_AND_SECURITY.md → Account linking` and
`→ Google sign-in and the email address` for the full security
analysis. Quick summary:

### User flow

- There is no "Link Google" or "Unlink Google" button. The user presses
  "Continue with Google" on `/login`; the Google account is linked to
  their Movie Nest account the first time it is used.
- Gmail / Google Workspace address: signs in at once and joins the
  account that already exists for the address (or creates one).
- Any other address: one extra step - `/login` asks for the code emailed
  to that address. After that, signing in with Google works right away.
- The link cannot be removed on its own. Deleting the account removes it.

### Technical flow

- A returning Google account is matched by its `sub` (`Account` row).
- First sign-in: `lib/auth/google-authority.ts` decides whether Google's
  email claim is trusted on its own. If it is not, a signed 15-minute
  token (`lib/auth/google-pending.ts`) stays in the browser and the
  `Account` row is created once the emailed code or link is redeemed.

> Originally a password account linked Google by hand from Settings
> (HMAC nonce in a cookie, strict checks on the callback) and unlinked
> it with its password. Removed in stage 2 of the passwordless work
> (2026-11-23).

---

## 10. Account Lifecycle

### Sign in (the first time creates the account) → delete

- `/login` - passwordless sign-in: a 6-digit code and a link are
  emailed (`POST /api/email-signin/request`); either one signs in, once,
  within 10 minutes. No separate sign-up: an address without an account
  gets one on its first sign-in. "Continue with Google" is the other way
  in (see §9).
- `/settings → Security` lists the browsers the account is signed in
  from (system, browser, last activity) and lets the person sign out any
  other one, or all of them at once - the current one included, which
  ends on the sign-in page (`AUTH_AND_SECURITY.md → Managing sessions`).
- `/settings → Delete Account` sends a confirmation email
  (`POST /api/account/delete/request`, link valid 30 minutes) that opens
  `/settings/delete-account`; the account is deleted only after the
  "Delete permanently" button there is pressed
  (`POST /api/account/delete`). Hard delete (cascades to
  UserMedia/Account/UserMovieCollection). The same for every account.
- Originally a password flow lived next to this: `/signup` with an
  emailed confirmation link, `/forgot-password` → `/reset-password`, and
  deletion confirmed by typing the password. Removed in stage 2 of the
  passwordless work (2026-11-23).

> Deletion is final - a decision, not a gap (`KNOWN_ISSUES.md → Account
> deletion is final`). (Originally: "partially implemented", pointing at
> a soft-delete plan that will not be built.)

---

## 11. Shared / global media creation logic

The catalog is shared across users by design. The single path for
creating a `MediaItem` row from a TMDB id is:

`getOrCreateMediaItem(tmdbId, mediaType)` in `lib/media-item-service.ts`.

- Cache check: `prisma.mediaItem.findUnique({ where: { tmdbId_mediaType } })`.
- Cache miss: parallel TMDB calls for details + videos →
  `mediaItemFromMovieDetails` / `mediaItemFromTVDetails` mappers
  (with `enrichmentFieldsFor*`) → atomic upsert (composite-unique
  upsert handles concurrent creators of the same title).
- After creation: `syncPeopleCreditsForMediaItem` enriches `Person` /
  `PersonCredit` from the *same* TMDB payload, best-effort.
- Used by: `POST /api/movies`, `GET /api/media/[mediaType]/[tmdbId]`,
  the import script `scripts/backfill-top-revenue-movies-by-year.ts`.

`enrichExistingMediaItem` is a parallel, **whitelisted** backfill helper
that **never** overwrites populated fields. Used by maintenance
scripts only.

---

## 12. UI conveniences worth knowing

- **Diacritics-insensitive search**: `lib/search-normalization.ts`
  normalizes both haystack and needle (NFD + strip combining marks +
  punctuation aliases). Used by Dashboard search and People search
  filtering.
- **Theme & animations**: `next-themes` (dark default, no system),
  `contexts/animation-context.tsx` lets users disable framer-motion
  animations globally. Toggles in `Header`.
- **Toasts**: `@radix-ui/react-toast` via `hooks/use-toast.ts` and
  `components/ui/toaster.tsx`.
- **Background canvases**: `auth-canvas.tsx`, `background-canvas.tsx`,
  `vhs-overlay.tsx` — pure visual layers; no functional state.
- **Keyboard nav / a11y**: Radix primitives provide focus trap and
  keyboard handling for dialogs, dropdowns, popovers.
- **Cursors**: the app draws its own, in the colour of the theme -
  indigo in the light theme, amber in the dark one: an arrowhead, a
  pointing hand over anything that can be clicked, and "not allowed" (a
  red slashed ring), "wait" (a ring in the theme's colour) and "help" (the
  arrowhead with a "?"). Each has a white outline and a soft shadow. Over
  clickable things it has to be a hand, and nothing is drawn next to the
  arrow - a picture beside the mouse reads as "loading" (the owner's
  rules from the first set). History: the first set was chosen by the
  owner on 2026-11-28 from four cinema-themed sets - amber in both
  themes, an arrow with a tail and a hand with a black cuff, with a dark
  outline, and on the dark theme a thin white rim outside it as well
  (with the dark outline alone they melted into the dark background).
  On 2026-11-30 the owner picked the present set ("modern") from six
  drawn ones, and asked for it bigger: it is shown at 36 px instead of
  the first set's 32 (40 px was tried first), and then the light set's
  outline near-black instead of white. On 2026-12-02 the owner had the
  light set's outline made white again and the light set 2 px larger
  (38 px, the hand 36). Two sets, by theme (`<name>`
  and `<name>-dark`). The `dark` class the theme puts on <html> switches
  them; the home page forces the dark theme, so it always shows the dark
  set. Text fields keep the system text cursor. Pictures:
  `styles/cursors/` (`<name>.svg` is the drawing,
  `<name>.png` 38 px and `<name>-2x.png` 76 px for sharp screens - the
  hand a little smaller, 36 and 72 px, the owner's choice - and
  the same with `-dark` for the dark theme, 2 px smaller: 36 and 72 px,
  the hand 34 and 68; the build serves them under
  hashed names, cached for a year). Rules: the last section of
  `app/globals.css`. It maps every way a cursor keyword reaches an
  element here - the base rules for links, buttons, labels and disabled
  controls, and the `cursor-*` utilities in use (`pointer`, `default`,
  `not-allowed`, `wait`, `help`, with their `disabled:` / `enabled:`
  forms). A keyword it does not map (`cursor-grab`, `cursor-move`, ...)
  shows the system cursor. Disabled shadcn `Button`s take no cursor of
  their own (`pointer-events-none`), so the arrow of what lies under them
  shows; other disabled controls show "not allowed". Checked on the
  stand, in both themes: every element of 15 screens gets one of these
  cursors of its theme, the text fields the system text cursor; the rest
  of the built CSS is unchanged.
