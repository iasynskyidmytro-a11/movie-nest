# Known Issues, Tech Debt & Risky Areas

> Known issues, tech debt and risky areas of the application code. Some
> sections are kept with the internal documents, outside this repository.

---

## High-priority items (incomplete features / shipped half-done)

### Account deletion is final - *decided, not an open issue*

- **Decision (owner, 2026-11-27)**: deleting an account is permanent.
  There is no recovery period and none is planned.
  `app/api/account/delete/route.ts` hard-deletes via
  `prisma.user.delete()`; the library, the Google links and the sessions
  go with the row (cascade).
- The person is told so everywhere: the confirmation page ("This cannot
  be undone"), the notice email ("permanently deleted"), the Privacy
  Policy and Terms § 5 ("is permanent and cannot be undone").
- Originally a known limitation with an open decision: a soft-delete +
  30-day recovery flow was drafted in
  `docs/account-deletion-recovery-plan.md` (`deletedAt`, a restore
  route, a cleanup job). It was never built and will not be. The same
  entry also said that Terms § 5 still asked for deletion by email -
  that text had already been replaced.
- What this leaves to operations: the only way back for a deleted
  account is a database backup (`DATABASE.md`), and a restore brings
  back everything else of that moment as well.

### `POST /api/people/import` doesn't persist credits

- **Status**: Partially implemented.
- **Where**: `app/api/people/import/route.ts` (comments mention
  "Phase 4 will cache them; for now we just confirm they exist
  upstream").
- **Behaviour**: it fetches `getPersonCombinedCredits` but only writes
  `Person`. Credits are populated lazily later via
  `refreshPersonCache` (called from the read path
  `GET /api/people/[id]`).
- **Implication**: the stored `creditsSyncedAt = now` after import
  is misleading — it's set without any rows being inserted. Read-time
  detection of "no rows yet" relies on `row.personCredits.length === 0`,
  which still works, but the timestamp is currently a half-truth.
  *Needs verification* before the next people-related refactor.

### Pre-fill / bootstrap people without `detailsSyncedAt`

- **Where**: `app/api/people/[id]/route.ts → GET`.
- **Behaviour**: when a `Person` exists but `detailsSyncedAt === null`
  (left over from `scripts/prefill-people.ts` or older import code),
  the request **awaits** `refreshPersonCache` to fill the row before
  responding. First-time loads of those rows are slower than steady-state.
- **Risk**: TMDB unavailable → fallback uses bare DB row + best-effort
  live credits fetch. Not a bug, but failure mode is non-obvious.

### Verify-* scripts indicate ongoing checks

In `scripts/`:

- `verify-mediaitem-composite-unique.ts`
- `verify-getorcreate-mediaitem.ts`
- `verify-syncpeople.ts`
- `verify-backfill-coverage.ts`
- `verify-preview-endpoint.ts`
- `verify-stars-fix.ts`
- `verify-people-projection.ts`

These suggest open verification work that hasn't been folded into
automated tests. Review each before relying on the corresponding
behaviour to remain stable. *Needs verification*: which of these are
still meaningful vs. retired.

---

## Schema & migration risks

### `MediaItem` denormalized name strings

- `MediaItem.director`, `.writer`, `.actors` are name lists stored as
  one ` * `-joined string (`lib/people-names.ts`). Dedup at write time
  is `lib/media-item-service.ts → uniqueNamesInOrder` (commit
  `f7afa24` removed duplicates like `"Cameron, ..., Cameron"`).
- **Was comma-joined until 2026-10-24.** Names with a comma inside
  (`"Meghan, Duchess of Sussex"`, `"Ray Parker, Jr."` — 33 persons /
  24 titles in the dev catalogue) were split in two by every reader, so
  the Stars row showed them as plain text and the Dashboard Stars
  filter listed `"Jr."` as an actor. Migration
  `20261024215348_people_name_separator_asterisk` rewrote existing rows,
  re-merging the comma-names it could find in `Person`.
- **Residual risk**: a comma-name that was *not* yet in `Person` at
  migration time stays split (`"Meghan * Duchess of Sussex"`) until the
  title is rewritten from TMDb (`refresh:stale-rows`,
  `refresh:from-changes`, `backfill-cast-and-creators`). A TMDb name
  containing `*` would break the format; none exists today (0 of ~68k).
- The clickable-people projection uses `PersonCredit` instead.
- **Risk**: two parallel representations can drift. Backfill scripts
  exist (`backfill-people-credits.ts`,
  `backfill-missing-main-people.ts`) — likely meant to keep them
  consistent, but their behaviour against the latest schema *needs
  verification*.

### `(tmdbId, mediaType)` composite-unique migration

- Migration `20260427175521_media_item_tmdbid_mediatype_unique`
  switched `MediaItem` from globally-unique `tmdbId` to composite
  unique `(tmdbId, mediaType)`.
- Several read paths (`/api/movies/[id]`, `/api/people/[id]`) keep
  legacy fallback logic for callers that omit `?mediaType`. They
  return `400 — Ambiguous tmdbId` when both movie + tv exist with
  the same id.
- **Risk**: any new endpoint that reads by `tmdbId` alone will
  silently break once collisions occur. Always pass mediaType or
  use the resolver pattern in `app/api/movies/[id]/route.ts`.

### SQLite → PostgreSQL recent cutover

- Cutover commit: `7845219` (April 2026).
- One-shot scripts (`scripts/audit-sqlite.ts`,
  `scripts/export-sqlite.ts`, `scripts/import-postgres.ts`) are not
  part of the runtime path.
- **Risk**: any new dev forking from older history may still expect
  SQLite. Onboarding doc / runbook should explicitly point at
  `npm run db:start` and `docker-compose.yml`.

### `User.password` and `PasswordReset` - removed

- Originally a known leftover: after stage 2 of the passwordless work
  the column and the table were unused but still in the schema. Fixed
  by stage 3 (2026-11-23): migration `20261123120000_drop_passwords`
  drops both, the `bcrypt` package is removed and the one-shot SQLite
  scripts no longer carry them. See `DATABASE.md → Passwords removed
  from the database`.

---

## Behavioural quirks

### `inWatchList` defaults `true` on genuine first add

- `app/api/movies/route.ts → POST` sets `inWatchList: true` on insert,
  regardless of whether the user is adding to Nest or Wishlist. This is
  intended for first-add; it is **not** a forced overwrite (see the move
  note below — moves preserve the marker).
- Older rows can have `inWatchList: false`. The `Nest`/`Wishlist`
  page filter is `inWishList: false|true` — `inWatchList` doesn't
  affect placement. The flag is consumed only by Random Pick and
  the `Watchlist`/`Watched` filter pills.
- Historical note: this default used to also be force-applied on every
  bucket move (single + bulk), silently resetting a user's watched
  marker. That side-effect was removed in `c08a983` — moves now preserve
  the existing `inWatchList`; only genuine insert defaults it.
- See the comment block in
  `app/api/people/[id]/route.ts → attachLibraryStatus` for the
  full story.

### Dashboard `inWatchList` marker reverts on browser Back — *resolved*

- **Status**: **Resolved in `0051eaf`** (was previously deferred).
- **Was**: browser Back after a Wishlist → Nest move and an
  `inWatchList` toggle could restore a stale Router Cache snapshot and
  hide the movie from the "Not In Watchlist" filter. `/nest`+`/people`
  are sibling route segments, so navigating away unmounted `Dashboard`;
  the browser Back button restored `/nest` from the client
  router/history cache **without refetching**, so the server-rendered
  `media` prop was reseeded with its pre-toggle value, `Dashboard`
  re-derived `localMedia` from that stale prop, and the `!inWatchList`
  filter hid the just-toggled row (a hard refresh restored it). **Not** a
  MediaStatusStore / bucket-sync issue — `inWatchList` is the orthogonal
  marker the store deliberately does not model; the bucket (`inWishList`)
  was correct throughout.
- **Fix**: after a successful explicit watchlist-marker update,
  `router.refresh()` refreshes the current App Router cache entry,
  preventing stale `inWatchList` values from being restored on browser
  Back navigation. Scoped to the three explicit marker paths only —
  `handleSaveWatchlistDraft` (bulk Edit-Watchlist save) in
  `dashboard.tsx`, `toggleWatchlist` (per-item detail-pane toggle) in
  `media-details.tsx`, and the Random Pick mutation (`inWatchList: false`
  on the picked title) in `counters-bar.tsx`. The move/bucket-sync path
  deliberately does NOT refresh (it relies on optimistic local state +
  the MediaStatusStore).
- **History** (why the fix has its shape — prior attempts, do not
  repeat): `revalidatePath('/nest'|'/wishlist')` in the mutation routes
  was **verified ineffective** — it invalidates for the next *forward*
  navigation, but browser-Back restores from history without issuing the
  request, so the stale prop returned. A sessionStorage `inWatchList`
  override overlay fixed back-nav but introduced a **worse regression**:
  after a Nest↔Wishlist bucket move a stale per-mode override re-applied,
  so a moved item showed "In Watchlist" visually yet landed in the "not
  in watchlist" filter (marker vs filter disagreement). A blanket
  `router.refresh()` on every *move* was rejected as too broad. The
  shipped fix narrows the refresh to the explicit marker-save paths,
  avoiding all three.
- **No automated coverage — manual QA only.** The repro depends on the
  App Router Cache restoring a history snapshot on browser Back; jsdom
  (the vitest test env) does not emulate Router Cache, bfcache, or
  history restore, so this cannot be reproduced in an automated test. A
  component test could only assert the *mechanism* (`router.refresh()`
  fires on success, not on failure), which was judged too brittle for
  the value and rejected — extracting a helper purely for testability
  was also rejected as needless abstraction. The invariant ("every
  client path that persists `inWatchList` on the `/nest`–`/wishlist`
  surface must `router.refresh()` after `res.ok`") is held by this doc
  + the audited call sites instead. Verify by hand after touching any
  watchlist-marker or move path:
  1. **Per-item toggle** (`media-details.tsx`): on `/nest`, open a title
     → toggle its watchlist marker so it lands in "Not In Watchlist" →
     apply that filter (row visible) → open the title → click through to
     an actor/person page → **browser Back** → row stays visible.
  2. **Bulk Edit-Watchlist save** (`dashboard.tsx`): enter Edit Watchlist
     mode → change several rows so they qualify for "Not In Watchlist" →
     Save → apply the filter → open a row → person page → **Back** → the
     saved rows stay correctly placed.
  3. **Random Pick** (`counters-bar.tsx`): Random Pick in watchlist mode
     (marks the picked title not-in-watchlist) → apply "Not In Watchlist"
     → open it → person page → **Back** → it stays visible.
  In all three, a stale snapshot would hide the row until a hard refresh;
  with the fix it must remain visible immediately after Back.

### People `attachLibraryStatus` definition of `inLibrary`

- `inLibrary = !!um && !um.inWishList`. So the People filmography
  treats Wishlist titles as **not** in library. Be consistent with
  this convention (or invent a new field) when building any new
  surface that reuses the projection.

### `MovieFromSearch` shape — projection sources

Two formatters cover the `UserMedia + MediaItem → MovieFromSearch`
projection (centralized in `lib/format-user-media.ts`):

- `formatUserMedia(um, people?)` — full payload, used by every
  `/api/movies*` route (POST/GET/PATCH single, GET list).
- `formatUserMediaSlim(um)` — slim payload, used by `/nest` and
  `/wishlist` server components for the initial page load. Drops
  detail-only fields lazy-loaded later via `GET /api/movies/[id]`.

`lib/media-item-service.ts → formatMediaItem` is the read-only
catalog variant (no UserMedia layer) used by
`/api/media/[mediaType]/[tmdbId]`.

When `MediaItem` gains a field that the UI's filters / sort / search
need on the initial render, add it to the slim shape too — otherwise
add only to the full formatter.

## Failure-recovery bugs (shipped, fix needed — historical)

Caught during the stale-refresh feature design (2026-05-16) by reviewing
shipped code for the same class of bug a review flagged in the new plan.
Both bugs fixed; section retained as a pointer to the plan doc that drove
the work. See `AI_DEVELOPMENT_GUIDELINES.md § 15` for the failure-path
design rule that these violated.

- **Bug #1 — Region auto-detect** (`components/media-details.tsx`):
  ✅ fixed 2026-05-16 (commit `a59932a`). See
  `lib/region-detect-once.ts` + `__tests__/unit/region-detect-once.test.ts`.
- **Bug #2 — `refreshPersonCache` swallows TMDb 404**: ✅ fixed
  2026-05-16. See `Person.tmdbDeletedAt` in `prisma/schema.prisma` +
  `lib/person-cache.ts` 404-discrimination + read-side filters listed
  in `docs/agent-operations/CATALOG_MODEL.md → Soft-delete`.

Plan/history: `docs/plans/FAILURE_PATH_FIXES_REGION_AND_PERSON.md`.

### Library-id translation in bulk endpoints

- The client uses **synthetic library ids** (`tmdb-{type}-{id}`,
  built by `lib/library-id.ts → buildLibraryId`) to identify rows.
  These are NOT `UserMedia.id` (which is a cuid).
- Bulk endpoints (`/api/movies/watchlist/sync`,
  `/api/movies/move/bulk`) MUST translate library ids → `UserMedia.id`
  before calling `updateMany`. Forgetting the translation silently
  makes the endpoint a no-op (matches 0 rows, returns count=0). The
  single-row `PATCH /api/movies/[id]` does this via `parseLibraryId`
  already.
- **Translation shape (perf-critical)**: do NOT build a flat
  `OR: parsed.map(p => ({ mediaItem: { tmdbId, mediaType } }))`.
  Postgres plans this poorly past a few hundred ids and stalls for
  seconds. Instead split by `mediaType` and use `tmdbId IN (...)`
  per group, which uses the `(tmdbId, mediaType)` composite-unique
  index on `MediaItem`. Both bulk endpoints follow this shape; mirror
  it in any new bulk surface.
- Symptom of the no-op bug: bulk action UI shows "0 added, 0 removed"
  after Save even though changes were made client-side. Symptom of
  the slow-OR shape: Save spinner / pending bulk lock visible for
  multiple seconds on libraries with thousands of rows.

### Move preserves `inWatchList` — *resolved* (was: move flipped it to `true`)

- **Current behaviour** (since `c08a983`): a bucket move changes only the
  `inWishList` membership and leaves `inWatchList` untouched. Single move
  (`dashboard.tsx handleMove` → `PATCH /api/movies/[id]` with `inWishList`
  only) and bulk move (`POST /api/movies/move/bulk` `updateMany` writing
  only `inWishList` + `bucketEnteredAt`) both preserve the row's existing
  watch marker. Genuine first-add still defaults `inWatchList: true` at
  `POST /api/movies` insert (see entry above).
- **Was**: both move paths force-set `inWatchList: true` on every moved
  row, so moving items between Nest and Wishlist marked them all
  "to-watch" — even ones the user had marked watched (worst case: a bulk
  move of mixed rows reset them all). Decided a product bug, not intended;
  fixed in `c08a983`.
- `bucketEnteredAt` IS still stamped on move (single + bulk), so moved
  items correctly surface in the `Recent` filter windows — that part was
  always correct and is unchanged.

### Edit-mode state is intentionally ephemeral

- `editMode` (`'watchlist' \| 'move' \| null`), `ticks`, and
  `kbFocusId` are NOT persisted to sessionStorage. Reload, route
  change, or Esc drops them by design — short-lived ops shouldn't
  survive navigation.
- If the user enters edit mode and then `router.refresh()` fires from
  some other surface (e.g., Top-by-year modal mutation), the
  `setLocalMedia(media)` sync effect prunes orphan ids out of
  `ticks` (not those of a title on its way back by Undo). Don't add
  behaviour that relies on selection surviving an external `media`
  prop change.

---

## Performance / scaling

### Local-only filter & search on `Dashboard`

- The whole `userMedia` list is sent to the client and filtered in
  memory. Fine for a few hundred items; inputs in the 10k+ range
  will need server-side pagination + filter.
- Filter UI also computes `availablePersons/Stars/Genres/Years`
  via `useMemo` over the full set — degrades quadratically as
  filters compose.
- Director / Stars dropdowns mitigate this client-side: when their
  cross-filtered set has > 200 unique names, the popup renders
  nothing on open and waits for the user to type (with a `(?)`
  tooltip explaining). The `availablePersons`/`availableStars`
  arrays are still computed though; if those `useMemo`s become a
  hot path they need lazy/pre-tokenized rebuilds, not just gated
  rendering.

### Dashboard query slimming — *completed* (commit `adc4d27`)

- `/nest` + `/wishlist` server query replaced `include: { mediaItem: true }`
  (all ~37 MediaItem columns incl. heavy JSON blobs) with
  `userMediaSlimSelect` in `lib/format-user-media.ts` — only the 12
  columns `formatUserMediaSlim` actually reads.
- **Measured**: userMedia query **3.4s → 0.44s** (~7.8×) on the
  16,131-row stress account. No architecture change, no payload-shape
  change, no client behaviour change; detail-only fields stay
  lazy-loaded via `GET /api/movies/[id]`.
- Does NOT remove the "load everything once" concern above —
  server-side pagination is still the lever if real libraries grow.

### List virtualization — *investigated, not required*

- **Decision**: not needed at present.
- **Reason**: `MediaList` already paginates and renders only the rows
  that fit the window (about 11 to 45; originally 23, then 19 or 24 by
  a breakpoint). Profiling showed
  the /nest bottleneck was DB materialization of full `MediaItem` rows
  (fixed by query slimming above), **not** DOM render cost.
- **Revisit only if**: the mounted item count becomes large, pagination
  is removed, or future profiling identifies render cost as the
  bottleneck. See also `media-status-architecture.md` §7 (per-card
  subscriptions + virtualization as the >1000-mounted-item lever).

### People search loads every `Person` for diacritics filter

- `app/api/people/search/route.ts` fetches the whole `Person` table
  ordered by popularity, then filters in JS. Comment explicitly
  notes the Postgres `unaccent` extension as the right answer at
  scale ("tens of thousands of Person rows"). Currently fine.

### TMDB rate limits — handled at the fetch layer (closed)

- **Resolved** as Step 1 of `docs/plans/PERFORMANCE_TMDB_SCALING.md`.
  `lib/tmdb.ts:tmdbFetch` now: (1) honours `Retry-After` on 429,
  (2) retries 5xx + network errors with exponential backoff +
  random jitter (0-500 ms) to break thundering-herd at the retry
  layer, (3) fast-fails 4xx (non-429), (4) wraps every call in a
  process-wide `p-limit` semaphore capped at `TMDB_MAX_CONCURRENCY`
  (env-overridable, default 4) so a multi-user burst can never
  generate its own 429 storm. Retry/backoff parameters are
  hardcoded constants at the top of `lib/tmdb.ts`. Coverage in
  `__tests__/unit/tmdb-fetch-retry.test.ts` (14 cases) and
  `__tests__/unit/tmdb-fetch-concurrency.test.ts` (3 cases).
- **Not yet addressed:** measurement / telemetry of how often
  retries fire in production. v1 logs each retry as
  `console.warn` — sufficient until an observability stack lands.

### Top-by-year revenue tab depends on cached `MediaItem.revenue`

- `revenue` numbers only show for titles already in `MediaItem` with
  populated `revenue`. The maintenance script
  `scripts/backfill-top-revenue-movies-by-year.ts` exists to seed
  these. Without recent runs, recent years will look empty for revenue.

---

## Testing gaps

- Covered (2026-11-24: 1024 tests in 56 files): sign-in by emailed code,
  the NextAuth options (providers, Google `signIn`, `jwt`), account
  deletion; authorization of every API route
  (`api-auth-guard.test.ts`) and access to another user's rows
  (`cross-user-access.test.ts`); `POST /api/movies` including the
  concurrent-add race (`movies-post-race.test.ts`,
  `bucket-entered-at.test.ts`); five `media-item-service.*` helpers;
  search, rankings, people cache staleness and soft-delete, bulk
  import, TMDb fetch retry and concurrency.
- **Not covered as far as the test file names show** (check
  `__tests__/` before relying on it): the `/api/movies/top-by-year`
  route itself (the ranking service has unit tests) and the people
  search routes.
- **What a Google sign-in writes is not tested on a real PostgreSQL.**
  The link to a new and to an existing account, the absence of stored
  Google tokens and of a second account are tested with the database
  replaced (`auth-options.test.ts`, `google-pending.test.ts`). On real
  rows they are shown only by two scripts run by hand,
  `scripts/verify-google-link.ts` and the Google part of
  `scripts/verify-email-signin.ts`, which no check includes.
- No committed end-to-end suite. UI changes rely on manual
  verification; the browser checks of 2026-11-22/23 were run from
  throwaway scripts. Rules for such checks:
  `docs/agent-operations/TESTING_STRATEGY.md → Browser checks`.

---

## Things to verify (sweeping)

1. The remaining `verify-*.ts` scripts — are any obsolete?
2. Whether all production users have a populated `emailNormalized`
   (so the legacy fallback can be removed).
3. Whether `POST /api/people/import` ever needs to persist credits
   itself, or whether the read-path refresh is sufficient.
4. Behaviour of `inWatchList` flag — is the on-insert hardcode
   intentional long-term, or should it follow the destination?
5. Cache hit rate / TMDB request volume in production — informs
   the worth of upstream backoff.
6. Whether the Privacy/Terms language matches today's deletion
   reality (Terms § 5 does not - it still says deletion is requested by
   email) and update once soft-delete ships.
