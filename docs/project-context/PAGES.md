# Pages

```
Source of truth: app/* page server components
```

```
This file does NOT define behavior handled by the other routing/page document.

ROUTING.md defines access control and redirects only.

PAGES.md defines UI logic and data loading only.
```

> One section per page. Auth/redirect rules are in `ROUTING.md`.
> API endpoints invoked here are documented in `API_FLOW.md`.

## `/` — Landing (`app/(public)/page.tsx`)

- **Audience**: anonymous (authed users get redirected by middleware).
- **Purpose**: marketing surface. Hero + feature chips + "How it works" + footer CTA.
- **Rendering**: on request (`dynamic = "force-dynamic"`), never at
  build time - a build must not need the database.
- **Data loading**: `lib/home-preview.ts → getHomePreview()` runs 4
  parallel Prisma queries against `MediaItem` and keeps a complete
  result in the server's memory. It never throws, and returns `null`
  when it has nothing complete to show.
  - Normal operation: the four queries run **once an hour per server
    process**, however many visitors there are.
  - After a failure, or a result in which one of the four lists is
    empty: a new attempt **every 30 seconds** until a complete result
    arrives. A failed attempt is logged each time (`[home-preview]`);
    an incomplete catalogue is reported once.
  - A failed or incomplete refresh never discards a complete result
    that is already in memory.
- **"How it works" is shown only with a complete preview** - all four
  lists non-empty. Otherwise the whole block is left out: heading,
  subtitle, steps and frames. Nothing else on the page changes, and the
  SEO metadata is static.

  | Situation | What the visitor sees |
  |---|---|
  | data loaded | the block, as designed |
  | database unreachable, an earlier result still in memory | the block, with the remembered posters |
  | database unreachable, nothing in memory yet | no block; the page is then shorter than the window and the footer stays at its bottom |
  | catalogue empty, or one of the four lists empty | no block |
  | database back / data complete again | the block returns on the next successful attempt - no rebuild, no restart |

  The four lists power the block's 3-step demo:
  - `searchPreview` — top 5 movies by `revenue` (Step 2 "Add titles" illustration)
  - `nestPreview`   — top 20 movies by `tmdbRating` with `tmdbVoteCount ≥ 10K`
    (Step 1 NestPreview grid; the vote-count floor excludes obscure 1920s/30s posters.
    It mirrored `ALL_TIME_RATING_VOTE_FLOOR_MOVIE` in `lib/ranking-service.ts` until
    that went to 5K on 2026-12-02; the showcase keeps 10K)
  - `seriesPreview` — top 5 TV series by `tmdbRating` with `tmdbVoteCount ≥ 1K`
    (Step 2 Movies/Series toggle; floor mirrors `ALL_TIME_RATING_VOTE_FLOOR_TV`)
  - `talentPreview` — James Cameron's filmography by hardcoded TMDB IDs
    (Step 3 TalentPreview, 3×4 grid; IDs are verified against the seeded
    catalog and re-ordered post-fetch to match the array)
- **Actions**: links to `/login`, `/terms`, `/privacy`. "Create your
  Nest", "Get started" and "Sign in" all lead to `/login` - there is no
  separate sign-up page.
- **Visuals**: `BackgroundCanvas` (interactive particle field, 300 particles
  with `CONNECT_DIST=120`), `HeroTitle`, `Footer`, `PublicNav`, `ForceDark`.
  `HomeNotifications` shows toasts for `?deleted=true`.

## `/login` (`app/(public)/login/page.tsx`)

- **Purpose**: the single sign-in page - a code sent by email, or
  Google. Also the way to create an account: a new address gets one on
  its first sign-in, so there is no separate sign-up page.
- **Client component** wrapped in `<Suspense>` (uses `useSearchParams`).
- **Data loading**: none — purely interactive form.
- **UI**, top to bottom:
  - `<EmailCodeSignIn />` (client), two steps:
    1. email → "Send code" → `POST /api/email-signin/request`;
    2. 6-digit code → "Sign in" → `signIn("email-code", { email, code })`,
       then a full navigation to `callbackUrl` or `/auth/redirect`.
       "Send a new code" (kills the previous one) and "Use another email".

    A code that expired or ran out of tries disables "Sign in" and points
    at "Send a new code".

    A request for the email that is refused with a waiting time (`429`
    with `Retry-After`) shows it and counts it down in minutes - "Too
    many sign-in emails were requested. You can request another one in
    23 minutes." - and keeps "Send code" / "Send a new code" switched
    off until it is up; "Sign in" stays usable. The refusal belongs to
    the address it was given for: another address is let through. All
    of it is display only - after a reload the form knows nothing and
    the server refuses again (`AUTH_AND_SECURITY.md → Passwordless
    sign-in by email → Limits`). A refusal without a time is shown as
    the server worded it, with no number and nothing switched off.
  - "or" + `<GoogleAuthButton />` ("Continue with Google").
  - Notice "By continuing, you agree to our Terms of Service and Privacy
    Policy" (links to `/terms` and `/privacy`). It sits here because the
    first sign-in creates the account.
- **Finishing a Google sign-in** (`?email=…&googleLink=…`, set by the
  Google `signIn` callback when Google does not host the address): the
  address is fixed and read-only, a notice explains the extra step, the
  Google button is hidden, and the token is kept
  in `localStorage` (`lib/pending-google-link.ts`) and sent along with
  the code as `googleLink`.
- **Error params**: reads `error=` from URL (`AccessDenied`,
  `OAuthAccountNotLinked`, `RateLimit`; anything else gets a generic
  message), shows a toast, wipes the param. `callbackUrl=` is kept for
  the post-login redirect (sanitized).
- **Backend dependency**: `next-auth`.

> Originally this page was the password form, and the code form lived on
> `/login/code`. The pages `/login/code`, `/signup`, `/verify-email`,
> `/forgot-password` and `/reset-password` were removed in stage 2 of
> the passwordless work (2026-11-23); `next.config.js` redirects each of
> them to `/login`.

## `/login/link` (`app/(public)/login/link/page.tsx`)

- **Purpose**: landing page of the "Sign in" button in the sign-in email.
- **UI**: `<EmailLinkSignIn />` (client). Shows "Finish signing in" and a
  button; only the button calls `signIn("email-code", { token })`.
  Opening the page changes nothing. A dead link (used, replaced, expired,
  missing token) shows why and links to `/login`. If this browser
  holds a pending Google sign-in (`localStorage`), it is sent along as
  `googleLink`; the emailed link itself never carries it.
- `metadata.referrer = "no-referrer"` — the token is in the URL.

## `/terms`, `/privacy`

Static legal pages. No data, no actions.

> **Partially implemented**: both pages describe passwordless sign-in.
> The Privacy Policy describes self-service deletion from Settings
> (confirmed by an emailed link, permanent), and so does Terms § 5.
> Deletion is final by decision (`KNOWN_ISSUES.md → Account deletion is
> final`); no recovery period is coming. (Originally this note said
> Terms § 5 still asked for deletion by email - that copy had been
> replaced.)

## `/auth/redirect` (`app/(app)/auth/redirect/page.tsx`)

- **Purpose**: post-login landing. Runs server-side.
- **Logic**: always `redirect("/nest")`; no database query.
- **No UI** — server component does an immediate `redirect()`.

## `/nest` (`app/(app)/nest/page.tsx`)

- **Purpose**: Nest. Shows everything user has marked as
  owned/watched (`UserMedia.inWishList === false`).
- **Data loading**: server component:
  1. `requireUserId()`.
  2. `prisma.userMedia.findMany({ userId, inWishList: false })` with
     `select: userMediaSlimSelect` - list columns only.
  3. `formatUserMediaSlim` + `attachFranchiseReleasedCounts`, then
     hands off to `<DashboardWrapper media={...} mode="nest" />`.

  Detail-only fields (overview, poster, trailer, budget / revenue,
  people) are loaded when a row is selected, via
  `GET /api/movies/[id]`.
- **Actions** (via `Dashboard` → `MediaDetails` for single-row, via
  `MediaList` header for bulk):
  - Filter (type, director/writer, star, genre, year)
  - Search (diacritics-insensitive). The list's header is one row: the
    search field, which carries the count ("214 in Nest", or
    "150 / 214 in Nest" when filters or the search trim it), then the
    rating sort and the two bulk-edit entries as icon buttons. The open
    title is marked by an accent bar at the left of its row; a page has
    as many rows as the window has room for. The /franchises list shares
    the look - pane, search field with the count, icon buttons, open
    row, pagination (`lib/list-styles.ts`) - but still has 24 rows a page
    (19 on screens up to 1080px tall). The list is
    equally wide on all four pages, the Top 100 included: up to 519px
    (`LIST_COLUMNS`).
  - Random Pick (in `CountersBar` top row, beside filters): opens the
    title at the click
  - Single-row: Move to Planned / Delete / Toggle watchlist /
    Trailer chip (when cached trailer exists) / IMDb chip (when
    `imdbId` is a valid `tt…` id; opens
    `https://www.imdb.com/title/{imdbId}/` in a new tab) /
    **Top 10 of …** modal — opens the DeepDive window on its ranking level. For a movie
    row it's "Top 10 of {year}" against `/api/movies/top-by-year`;
    for a TV row it's "Top 10 of {decade}s" against
    `/api/series/top-by-decade`, gated to the `SUPPORTED_DECADES`
    range. Trailer + IMDb live on the same row above the poster —
    each takes half-width when both exist, otherwise the lone one
    stretches full-width.
  - **Bulk Edit Watchlist** — multi-select draft mode; ticks reflect
    current Watchlist membership, Save applies the diff via
    `POST /api/movies/watchlist/sync`. See FEATURES.md §3a.
  - **Bulk move to Planned** (button "Move multiple") — multi-select
    action mode; ticks select rows to relocate. Apply via
    `POST /api/movies/move/bulk`. See FEATURES.md §3b.
- **Edit-mode state** (`editMode: 'watchlist' \| 'move' \| null`,
  `ticks: Map<string, boolean>`, `kbFocusId`) lives in `Dashboard` and
  `MediaList`; **NOT persisted** to sessionStorage — exited on save,
  cancel, Esc, or route change.
- **The rest of the view is persisted** per page in sessionStorage: the
  open title (or none), the position of the list, the sort direction,
  the filters and the search. Which title opens when, how the page is
  found and how many rows it has: FEATURES.md § 5a.
- **Layout** (after the actions move): `CountersBar` is single-row
  (filters left + Random Pick right with a divider). The watchlist /
  move action cluster lives in `MediaList` header above the search
  input — controls sit next to the data they operate on.

## `/wishlist` (`app/(app)/wishlist/page.tsx`)

- **Purpose**: the Wishlist of "want to see". Same UI as `/nest` but
  filtered to `inWishList: true` and `mode="wishlist"`.
- **Single-row move** here is "Move to Nest" (sets `inWishList: false`).
- **Bulk move** goes to the Nest here: the same "Move multiple" button,
  with the `📦` icon (vs `❤️` on /nest).
  Same `POST /api/movies/move/bulk` endpoint with
  `fromWishList: true`.
- Same data-loading shape as `/nest`.

## `/discover` (`app/(app)/discover/page.tsx`)

- **Purpose**: TMDB search and add-to-library flow, plus a manually
  refreshed "Trending this week" panel that fills the screen before
  the user types.
- **Client component**: `<MovieSearch />` orchestrates the input,
  results panel, and the trending panel.
- **Data loading**:
  - Library status seed: `GET /api/movies?summary=1` on mount —
    populates `existingIds` and `wishlistIds` for the "already in
    library" badges. Slim payload (only `{id, inWishList}[]`) instead
    of the full library; no people batch, no MediaItem join. Fires
    only on mount; add-handlers patch the local sets after each
    successful POST so re-fetching isn't needed.
  - Search results: `GET /api/search?query=...&year=...` — the local
    catalogue first, TMDB `/search/multi` only when local hits are too
    few (`lib/media-search.ts → searchWithFallback`; see
    `API_FLOW.md → Search`).
  - Trending panel: `GET /api/trending` — TMDB `/trending/all/week`.
    Cached in browser `localStorage` (key `discover:trending:v2`).
    First-ever visit auto-fetches once so the panel isn't blank;
    after that the list stays put until the user clicks **Update**,
    which is locked for 12 h after each successful refresh. No cron,
    no scheduled refresh — list can stay days/weeks/years stale until
    the user explicitly updates it.
- **Header behaviour**:
  - Empty input → renders `<DiscoverTrending />` (mixed
    movie + TV row, header "Trending this week", Update button + (?)
    tooltip on the right).
  - With results → renders the search-results grid/list. Header is
    "Search results" in the same accent palette
    (`text-indigo-700 dark:text-amber-400`).
- **Actions on each result card**:
  - "Add to Nest" / "Add to Planned" — funnel through
    `lib/library-actions.tsx → performLibraryAction`. Optimistic UX:
    `existingIds`/`wishlistIds` flip immediately; rolled back on
    failure.
  - "View Details" → opens the DeepDive window, which fetches
    `GET /api/media/[mediaType]/[tmdbId]` and renders
    `<MediaDetails showActions={false} compact previewActions={…}>`.
    The dialog gets `existingIds` / `wishlistIds` / `handleAddToNest`
    / `handleAddToWishlist` from the page, so the in-modal stack can
    show "Add" buttons or "In …" labels and trigger add-actions
    without closing.

## `/people` (`app/(app)/people/page.tsx`)

- **Purpose**: search and browse persons; view their filmography with
  per-credit library status.
- **Server component** that calls `requireUserId()` first and then
  renders `<PeopleExplorer />`. (Originally it had no auth code of its
  own and relied on `app/(app)/layout.tsx`; a layout is not rendered
  again on a navigation inside the app.)
- **Data loading**:
  - Default view (search box empty): `GET /api/people/top?role=director|actor&limit=20`
    — Top Directors / Top Actors leaderboard, computed from
    `TopMovieRanking` × `PersonCredit` with a 1 h in-memory cache.
  - Search: `POST /api/people/search` (DB first, TMDB fallback).
  - Open person: `GET /api/people/[id]` — DB-first, TMDB fallback.
    Stale entries trigger background refresh; never-synced entries
    block until populated.
  - Import (when source was TMDB): `POST /api/people/import` to persist.
- **Actions**:
  - Open a credit → opens an inline `<Dialog>` rendering
    `<MediaDetails compact />`. `onPreview(tmdbId, mediaType, status?)`
    captures the credit's current library status at open time and
    drops it into `previewStatus`, so the in-modal preview-action
    stack can display "Add" / "In Nest" / "Planned" labels
    without a re-fetch.
  - Add to Nest/Wishlist from the credit card OR from the modal —
    both routes go through `lib/library-actions.tsx →
    performLibraryAction`. Optimistic state lives in a single
    `statusOverrides: Map<"${mediaType}:${tmdbId}", LibraryStatus>`
    owned by `PeopleExplorer` (reset on `selectedId` change). Both
    `FilmoCard` and the preview-modal handler write to the same map,
    so a modal-add immediately flips the badge on the card behind.
    `FilmoCard` reads `override ?? item.libraryStatus`; lifting the
    map above the role-filter also keeps the optimistic flip after
    the user toggles between All / Actor / Director / Writer.

## `/top-movies` (`app/(app)/top-movies/page.tsx`)

- **Purpose**: explore top movies AND TV series — All-Time or by year
  (movies) / by decade (TV), in Top 10 (a mosaic of ten tiles) or Top
  100 (a list with a details pane, as on `/nest`) layout, at the full
  width of the other pages. One
  bar on top: "Top", the media-type toggle (the route name is retained
  for URL stability; the page covers both), sort (movies only), mode
  with its year / decade picker (shown only in that mode), size on the
  right. (Originally a centred heading with a subtitle, a three-column
  toolbar with the picker always shown - greyed out in All-Time - and a
  5 x 2 poster grid in a container narrowed to 1600 px so it fitted the
  screen.)
- **Sync server component** that just renders `<TopMoviesExplorer />`
  (`components/top-movies/...`). Auth enforced by the `(app)` layout
  guard.
- **URL state (source of truth)**:
  `?mediaType=movie|tv&mode=all-time|year|decade&year=YYYY&decade=YYYY&sort=rating|revenue&size=10|100`.
  Defaults on first visit: `mediaType='movie'`, `mode='all-time'`,
  `sort='revenue'`, `size=10`, `year=currentYear`, `decade=2020`.
  Year is clamped to `[1920, currentYear]`; decade must be in
  `SUPPORTED_DECADES` (1950..2020).
- **Data loading** (driven by `(mediaType, mode)`):
  - `movie + year`: `GET /api/movies/top-by-year?year=YYYY&sort=...&limit=...`
    — snapshot path; TMDB discover fallback for un-backfilled future years.
  - `movie + all-time`: `GET /api/movies/top-all-time?sort=...&limit=...`
    — derived from `MediaItem`, no snapshot, no TMDB calls.
  - `tv + decade`: `GET /api/series/top-by-decade?decade=YYYY&limit=...`
    — `TopMovieRanking` rows where `mediaType='tv'`. No TMDB fallback;
    missing snapshot returns `404`.
  - `tv + all-time`: `GET /api/series/top-all-time?limit=...` — derived
    from `MediaItem` where `mediaType='tv'`, rating-only. No `sort` param.
  - Per-bucket endpoints validate `limit ∈ {10, 100}`; all-time endpoints
    additionally accept `500` as a buffer pool.
- **Cross-mediaType coercion**: switching mediaType auto-translates
  `mode='year'` ↔ `mode='decade'` and forces `sort='rating'` for TV so
  invalid combinations (e.g. `tv+year`, `tv+revenue`) never appear in
  the URL. Implemented in `setQueryParams` inside `TopMoviesExplorer`.
- **State persistence**: full `{mediaType, mode, year, decade, sort, size}`
  cached in `sessionStorage['topMovies:state']`. Legacy reads (missing
  `mediaType` / `decade` fields from pre-TV saves) are tolerated — fall
  through to defaults. Hydration only fires when no URL params are
  present, so deep links always win.
- **Layout variants**:
  - `size=10` → mosaic (`<TopMoviesMosaic />`): from `lg` a 12-column
    grid filling the rest of the screen - #1 a frame over 6 columns and
    two rows (overview and buttons always shown), #2 a tall poster, #3 /
    #4 frames stacked, #5-#10 posters in the bottom row (1.516 x an
    upper row, so 2:3 on 2K); the page scrolls only below `min-h`
    600 px. Narrower: two columns, #1 across both, the rest posters.
    The place sits in the top-left corner: #1-#3 in a laurel wreath
    (gold, silver, bronze), #4-#10 in a thin ring.
    Tiles bind status per tile (`useTopMovieStoreStatus`), open the
    DeepDive on click / Enter / Space, show Planned / Nest / Details on
    hover or focus (#1 always). The frames come from the response's
    `backdropPath`.
  - `size=100` → the `/nest` layout, same columns as the Dashboard: on
    the left `<TopMoviesList />` - all 100 places in one scrolling list
    (no pages, search or bulk edit), a row being the place, the title
    and the rating (or the box office, always in billions: $2.9B,
    $0.8B, $0.05B), tinted emerald / sky when the
    title is in Nest / Planned; on the right `<TopMovieDetailsPane />` -
    `MediaDetails` in its page form for the open title (the first place
    until a row is clicked; ArrowUp / ArrowDown move through the list).
    Limits against `/nest`: Planned / Nest add buttons instead of
    Watchlist / Move / Delete, and no poster or background-frame choice
    (`canChangeArt={false}`). Details come from
    `/api/media/{type}/{tmdbId}`; until then, or if that fails, the
    pane shows the row's own data and the next open retries.
    (Originally a full-width list of cards with Add buttons on each row,
    a click opening the DeepDive window.)
- **Actions**:
  - Switch mediaType (Movies / Series), switch mode (All-Time / Year /
    Decade per mediaType), switch sort (Rating / Revenue, movies only),
    switch size (Top 10 / Top 100), navigate year (input + ←/→) or
    decade (←/→ over `SUPPORTED_DECADES`) - the picker is shown only in
    the Year / Decade mode.
  - Open a Top 10 tile → the DeepDive window (dynamic per
    row mediaType — TV cards open `/api/media/tv/{tmdbId}`, movie cards
    open `/api/media/movie/{tmdbId}`). The dialog receives
    `existingIds`/`wishlistIds` derived from the cached `items` array
    plus an `handleAddToLibrary` wrapper (built around
    `lib/library-actions.tsx → performLibraryAction` and the hook's
    `patchItem`), so the in-modal preview-action row can Add / Move
    without closing and the card behind stays in sync via `patchItem`.
  - Add to library from card OR from the preview modal — both routes
    funnel through `lib/library-actions.tsx → performLibraryAction`,
    which picks POST `/api/movies` (new edge) or PATCH
    `/api/movies/[id]` (Wishlist→Nest move) and emits unified toasts.

## `/guide` (`app/(app)/guide/page.tsx`)

- **Purpose**: in-app explainer for Nest, Wishlist, Watchlist flag,
  Random Pick, Discover, title details, trailer, filters.
- **Sync server component** that renders `<GuideContent />` from
  `components/guide-content.tsx` (extracted because the inline
  `Section` helper uses `useState`). Auth enforced by the `(app)`
  layout guard.
- **Static content**, expandable accordion sections. No backend.

## `/settings` (`app/(app)/settings/page.tsx`)

- **Purpose**: account info, active sessions, danger zone.
- **Data loading**: server component pulls `User` (`email`, `name`,
  `nickname`) for the session user.
- **Sections**:
  - **Account**: email, with the hint "You sign in with a code sent to
    this address, or with Google." under it; name (if present);
    nickname (`<NicknameForm />`).
  - **Security**: `<ActiveSessions />` (no props, a client component;
    `components/active-sessions.tsx`). Loads `GET /api/account/sessions`
    by itself - the page passes it nothing. Shows the count, one row per
    session (system · browser - each word with a small decorative mark
    in front, `components/device-icons.tsx` - last activity in words,
    "Current" on this browser's own), "Sign out" on every other row and
    "Sign out from all devices" underneath, each behind a confirmation
    dialog. More than seven sessions: the list alone scrolls and is as
    high as its first seven rows really are (measured, not a fixed
    number of pixels). States:
    loading, the list, an empty list, "couldn't load" with "Check
    again". The rules for errors - above all that a `503` is reported
    as "couldn't confirm", never as "still active" - are in
    `AUTH_AND_SECURITY.md → Managing sessions → In the interface`. On a
    narrow screen the rows stack and the buttons are taller.
  - **Danger Zone**: `<DeleteAccountForm />` (no props), the same for
    every account. "Delete Account" → "Send confirmation email"
    → `POST /api/account/delete/request`. The form then shows a
    "check your inbox" state with "Send again". Nothing is deleted
    from this page.
- Originally the page also had an "Authentication methods" section
  (password and Google status, "Link Google" / "Unlink Google") with
  `<SettingsNotifications />` toasts for the link result, and a password
  account deleted itself right here by typing its password. Removed in
  stage 2 of the passwordless work (2026-11-23).

## `/settings/delete-account` (`app/(app)/settings/delete-account/page.tsx`)

- **Purpose**: landing page of the emailed deletion link. Every account
  deletes through it. Opening it never deletes anything.
- **Data loading**: server component reads `?token=` and the session
  user's `email`, and pre-checks the token with
  `verifyDeleteToken` (read-only).
- **States**:
  - Token valid → `<DeleteAccountConfirm token email />`: shows the
    account email, "Delete permanently" (POSTs `{ token }` to
    `/api/account/delete`; on success a full page load of
    `/?deleted=true`) and "Cancel" (back to `/settings`). There is no
    sign-out step: the success answer has already removed the session
    cookie and the account's sessions are gone with it. Any other answer
    shows a message and leaves the person signed in - "temporarily
    unavailable ... nothing was deleted" for a 503. (Originally the
    component signed out through NextAuth after the deletion and had a
    "couldn't sign you out" state for when that failed.)
  - Missing / invalid / expired token, or link issued for another
    account → explanatory message + "Back to Settings". Shows which
    account is signed in.
- `metadata.referrer = "no-referrer"` — the token is in the URL.

## 404 (`app/not-found.tsx`)

Minimal "404 — please check the URL or go home" page with the
`<Glitch>` effect. No data.

---

## Data-loading conventions

- **Auth enforcement** is centralized in `app/(app)/layout.tsx` for all
  protected pages. Pages do not call `redirect("/login")` themselves
  anymore — the layout guarantees a valid session by the time a
  protected page renders.
- **Every page under `app/(app)` calls `requireUserId()` first**
  (`lib/auth/require-user.ts`), which redirects to `/session-expired`
  when the session is not accepted. Layouts are not re-rendered on
  client-side navigation, so a page can run with a session that was
  revoked after the layout check. The pages that need user context
  (`nest`, `wishlist`, `franchises`, `settings`,
  `settings/delete-account`) use the returned id; `guide`, `people`,
  `top-movies`, `discover` and `transfer` call it only for the check.
  (Originally the first group asserted `session!.user.id` and the second
  had no check of its own.) Prisma queries run on the server with no
  extra round-trip.
- **Server components that don't need session data** (`discover`,
  `guide`, `people`, `top-movies`) still call `requireUserId()` as
  their first statement and then render their client subtree - every
  page under `app/(app)` does (`ROUTING.md → Protected`). (Originally
  these four had zero auth code.)
- **Client components** for interactive UIs (`Dashboard`, `MovieSearch`,
  `PeopleExplorer`, `TopMoviesExplorer`, `GuideContent`). They call
  REST endpoints under `/api/...`.
- **Hybrid pattern**: server component reads initial state, then client
  component handles mutations + optimistic updates +
  `router.refresh()` to re-pull authoritative data.
- **Slim first payload**: `/nest` and `/wishlist` load only list
  columns (`userMediaSlimSelect` → `formatUserMediaSlim`); people and
  the other details of a title arrive when it is opened.
  `fetchPeopleForMediaBatch` is still what `GET /api/movies` uses for
  the full library payload.
