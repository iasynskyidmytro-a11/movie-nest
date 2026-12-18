# Refactoring opportunities

> Living registry of code-duplication candidates and centralization wins.
> Each entry: where it lives now, why it's worth pulling up, proposed
> shape, risk vs value. Update as items get done (or as new ones surface).

Status legend:

- 🟢 **Low risk** — pure function or rendering, easy rollback
- 🟡 **Medium risk** — touches mutation paths or several layers
- 🔴 **High risk** — central infrastructure, needs tests first
- ✅ **Done** — moved to `## History` at the bottom

---

## 1. ~~`formatUserMedia` — duplicated formatter~~

**Status:** ✅ **Done** — see History.

---

## 2. ~~`TMDB_IMAGE_BASE` declared in 9 files~~

**Status:** ✅ **Done** — see History.

---

## 3. Bulk id-translation (split-by-mediaType + IN-lookup)

**Status:** 🟡 medium risk, medium value

**Where:**
- `app/api/movies/watchlist/sync/route.ts:99-114`
- `app/api/movies/move/bulk/route.ts:75-89`

Both run the same shape:

```ts
const movieTmdbIds = parsed.filter(p => p.mediaType === 'movie').map(p => p.tmdbId);
const tvTmdbIds    = parsed.filter(p => p.mediaType === 'tv'   ).map(p => p.tmdbId);
// build mediaItem OR with two IN-lists
// findMany with userId + inWishList scope
// → return id-list / id-map
```

**Why it matters:** this is a perf-critical pattern. `KNOWN_ISSUES.md:230-243`
explicitly warns against the pre-fix shape (flat OR-on-relation
predicates that stalled ~5s on 500 ids). The two routes are the only
callers today; if a third bulk endpoint ever lands, the chance of it
regressing back to the slow shape is uncomfortable.

**Proposed shape:**

```ts
// lib/library-id-resolver.ts
export async function resolveLibraryIds(args: {
  userId:        string;
  libraryIds:    string[];
  scope?:        { inWishList?: boolean };
}): Promise<Array<{ libId: string; userMediaId: string; tmdbId: number; mediaType: 'movie' | 'tv' }>>
```

Caller plugs the result into `updateMany`-style operations.

**Trade-offs:** the two existing callers have slightly different
post-processing (`/sync` builds add+remove disjoint sets; `/move/bulk`
just maps to a single id list). The helper returns the union; callers
do their own slice.

**Estimated savings:** ~30 lines removed; makes regression to flat-OR
shape effectively impossible.

---

## 4. Optimistic snapshot / rollback in Dashboard bulk handlers

**Status:** 🟡 medium risk, medium value (only 2 sites today)

**Where:**
- `components/dashboard.tsx → handleSaveWatchlistDraft` (~75 lines)
- `components/dashboard.tsx → handleBulkMove` (~75 lines)

Structurally identical:

1. Snapshot pre-mutation state (`Map<id, bool>` for watchlist;
   `Array<MovieFromSearch>` + detailsCache for move).
2. Optimistically mutate `localMedia` and `detailsCache`.
3. Increment `pendingBulkOps` counter.
4. `fetch(...)` the bulk endpoint.
5. On `!res.ok` — rollback to snapshot.
6. Decrement counter (in `finally`).

**Why it matters:** when adding a third bulk surface (e.g. "Bulk Add
to Watchlist via search filter"), the natural temptation is copy-paste
this third time — and copy-paste means drift on rollback semantics or
counter handling.

**Proposed shape:** a `useBulkMutation` hook (or `runBulkMutation` helper)
that accepts the snapshot/mutate/rollback callbacks and the request
function:

```ts
runBulkMutation({
  snapshot:  () => SnapshotShape,
  optimistic: (s: SnapshotShape) => void,
  rollback:   (s: SnapshotShape) => void,
  request:    () => Promise<Response>,
  toastOk:    () => ToastArgs,
  toastErr:   () => ToastArgs,
  pendingCounter: setPendingBulkOps,
});
```

**Trade-offs:** abstraction is slightly speculative — only 2 callers
exist. Per `AI_DEVELOPMENT_GUIDELINES.md` § 5 ("Don't introduce new
abstractions unless you have at least three concrete call sites"), this
is on the borderline.
Defer until a third bulk operation appears.

**Estimated savings:** ~120 lines if pulled up, but only marginal
without a third caller.

---

## 5. ~~"In Nest" / "In Wishlist" green badges~~

**Status:** ✅ **Done** — see History.

---

## 6. ~~Inline mappers on `/nest` and `/wishlist` page files~~

**Status:** ✅ **Done** together with #1 - both pages map rows with
`formatUserMediaSlim` from `lib/format-user-media.ts`; see History.
(Originally "low risk, bundle with #1".)

Folded into Item 1 above — the page-level inline mappers ARE one of the
formatter copies. Solving #1 covers this automatically.

---

## 7. Recent-window predicate duplicated across CountersBar and Dashboard

**Status:** 🟢 low risk, low-medium value

**Where:**
- `components/counters-bar.tsx` — `countRecent(window)` (badge count)
- `components/dashboard.tsx` — `case "recent":` arm in
  `typeFilteredMedia` (the actually-displayed list)

Both compute the same predicate: "items whose
`bucketEnteredAt || createdAt` falls within the last N ms".
They must stay in sync; if they drift, the badge says one
number while the list shows a different one (this exact
divergence surfaced during manual verification of the
`bucketEnteredAt` rollout — counter said `1`, list rendered
empty, because only the counter had been migrated).

**Proposed shape:**

```ts
// lib/recent-window.ts
export const RECENT_WINDOW_MS: Record<RecentWindow, number> = {
  '24h': 86_400_000,
  '7d':  604_800_000,
  '30d': 2_592_000_000,
};

export function isWithinRecent(
  m: Pick<MovieFromSearch, 'createdAt' | 'bucketEnteredAt'>,
  window: RecentWindow,
  now: number = Date.now(),
): boolean {
  const ts = m.bucketEnteredAt || m.createdAt;
  if (!ts) return false;
  return new Date(ts).getTime() >= now - RECENT_WINDOW_MS[window];
}
```

Both call sites collapse to one-liners. `RECENT_WINDOW_MS` is
already duplicated literally between the two files — pulling it
up gives the constant a single source too.

**Why deferred:** today there are exactly two callers and they
were just synchronized; the immediate risk is small. Promote to
"do now" if a third caller appears (e.g., a Stats page that
reads recency too) or after the next time the predicate
changes shape.

---

## 8. Adopt SWR for client-side data fetching

**Status:** 🟡 medium risk per call-site, low risk for the library
adoption itself, high cumulative value.

**Where:** ~10-15 client components do their own `useState` +
`useEffect` + `fetch` + manual loading/error handling. Sample
sites:

- `components/movie-search.tsx` — `/api/search` and
  `/api/movies?summary=1` (existingIds + wishlistIds)
- `components/discover-trending.tsx` — `/api/trending`
- `components/media-details.tsx` — detail fetch
- `components/deep-dive/deep-dive-modal.tsx` - title-detail fetch of
  a DeepDive movie entry (originally `components/movie-preview-dialog.tsx`,
  removed 2026-05-28 when its preview moved into the DeepDive modal)
- `components/people-explorer.tsx` — people search/detail
- `components/transfer-explorer.tsx` — bulk-import status
- A handful of others under `components/top-movies/`

Each site reimplements the same primitives: in-flight tracking,
abort on unmount/refetch, dedup of identical queries, error toast,
loading state. Recent commits (`6f50498 fix: dedup in-flight search
requests`, `0ed4e3a chore: cleanup search dead code`) walked the
search component through the build-then-rip-out cycle on this
pattern — a clear signal that the home-grown approach has a
maintenance cost.

**Why it matters:** every new fetch in the app today re-invents
the same plumbing or accidentally skips part of it (the search
component shipped without abort/dedup originally; we added it,
then realised the disabled-button guard made it dead code; we
ripped it out). A library that does this correctly out of the
box removes the entire class of decisions.

**Proposed shape:** **SWR** (by Vercel). 5 KB gzipped, smaller and
simpler than TanStack Query (which is also fine but ~50 KB and a
larger API surface than we need at our scale). Provides:

- Per-key request dedup (multiple components for the same data
  → one network call)
- Built-in cache + stale-while-revalidate semantics
- Auto-revalidate on focus / reconnect (configurable per call)
- Automatic abort on unmount or new query
- `mutate()` for explicit refresh (replaces ad-hoc refresh
  buttons calling `setData()` after a fetch)

```ts
// lib/fetcher.ts
export const swrJsonFetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

// component usage replaces ~30 lines of useState+useEffect
const { data, error, isLoading, mutate } = useSWR(
  query ? `/api/search?query=${query}` : null,
  swrJsonFetcher,
);
```

**Adoption strategy:** **per-feature, gradual.** Don't one-shot
migrate all sites — that's 1-2 days of code churn for no user-
visible change, with non-trivial regression risk. Instead:

1. `npm install swr` (5 KB, no other deps)
2. Add `lib/fetcher.ts` (~10 lines)
3. Document the pattern in
   `docs/agent-operations/CLIENT_DATA_FETCHING.md` (when to use
   SWR vs raw fetch — mutations and form submissions stay raw).
4. **All NEW client-side data-fetch goes via SWR** from then on.
5. Existing sites get migrated **only when touched for an
   unrelated reason** (avoid pure-refactor PRs).

**Risk per migration:** 🟡 each site change is small but each is
a behaviour change (cache means refresh semantics shift slightly
— cached responses may surprise users used to "always fresh
on mount"). Spot-test each migration manually.

**Trade-off:** library dependency vs ~80 lines of correct
manual-fetch boilerplate per site. Adoption cost is low (no
breaking changes in current code); pay-off compounds with every
new fetch site that doesn't have to re-litigate dedup/abort/cache.

**When to start:** opportunistically — first time a new
client-side data fetch is needed (likely during pre-launch UX
polish or a follow-up feature). No rush; existing manual code
keeps working.

---

## 9. ~~Typed `TmdbHttpError` instead of string-matching~~

**Status:** ✅ Done (2026-05-16). See History.

---

<details>
<summary>Original entry (kept for reference)</summary>

**Status:** 🟡 medium risk, medium value

**Where:**
- `lib/tmdb.ts` — `tmdbFetchInner` currently throws `new Error('TMDb request failed: ${status}')`
- 3 call sites string-match the message:
  - `lib/media-item-service.ts → getPostersForMediaItem` (`msg.includes('TMDb request failed: 404')`)
  - `lib/media-item-service.ts → getWatchProvidersForMediaItem` (same pattern)
  - `lib/media-item-service.ts → refreshMediaItem` (same pattern, shipped 2026-05-16 in stale-refresh feature)

**Why it's worth pulling up:**

String-matching on an error message is **fragile**:
- Changing the wording of the thrown message (e.g., capitalization, punctuation, format) silently breaks all 3 call sites
- TypeScript can't help — `msg.includes(...)` is `string.includes`, no type narrowing
- Logging/monitoring tools have to grep the same way
- Adding a new error type (e.g., distinguishing 4xx vs 5xx vs network) requires another `.includes()` per case

A typed error class with a `status: number` property fixes all of this in one stroke.

**Proposed shape:**

```ts
// In lib/tmdb.ts:
export class TmdbHttpError extends Error {
  readonly status: number;
  readonly endpoint: string;
  constructor(status: number, endpoint: string, message?: string) {
    super(message ?? `TMDb request failed: ${status} (${endpoint})`);
    this.name = 'TmdbHttpError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

// tmdbFetchInner:
if (!res.ok) {
  throw new TmdbHttpError(res.status, endpoint);
}

// Call sites:
} catch (err) {
  if (err instanceof TmdbHttpError && err.status === 404) {
    // soft-delete path
    return;
  }
  throw err;
}
```

**Risk:** medium — touches the central TMDb fetch path and 3 callers. Tests need updates (they currently mock the error message). Easy to roll back if needed (revert is one file).

**Value:** medium — eliminates a class of fragility but doesn't fix any current bug. Pure code-quality win. Becomes more valuable each time a new `/changes`-style 404-aware caller is added.

**When to start:** opportunistically, after the stale-refresh feature ships.
The third 404-handler call site (refreshMediaItem) was added in
2026-05-16; a fourth would be the trigger to do this refactor first.

</details>

---

## 10. Script auto-run guard via `process.env.VITEST` is brittle

**Status:** 🟢 low risk, low value

**Where:**
- `scripts/refresh-from-changes.ts` (bottom of file)
- `scripts/refresh-stale-rows.ts` (bottom of file)

Both scripts use this pattern to make `main()` only execute when invoked
directly (and skip on test imports):

```ts
if (!process.env.VITEST) {
  main()
    .catch(...)
    .finally(...);
}
```

**Why it's worth pulling up:**

The guard relies on Vitest setting `process.env.VITEST=true` automatically
during test runs. That's the standard Vitest convention and works today,
but it has two latent failure modes:

1. **Prod env leak** — if `VITEST=true` ever gets set in a Railway env-var
   (e.g., copy-pasted from a local `.env`, or a misconfigured CI step), the
   script silently no-ops. No errors, just nothing happens. Hard to debug.
2. **Local accident** — running `VITEST=true npx tsx scripts/...` from a
   shell would silently skip too.

These are unlikely but the failure mode is invisible. Better patterns:

- **Bootstrap split:** move `main()` into an `-impl.ts` file (with all the
  helpers), and keep the original `scripts/*.ts` as a thin bootstrap that
  imports the impl and calls `main()`. Tests import the impl file directly
  and never trigger main().
- **`import.meta.url` check:** ESM-native way to detect "am I the entry
  point". Verbose but explicit (`if (import.meta.url === pathToFileURL(process.argv[1]).href)`).

**Risk:** low — bootstrap-split is mechanical (move code, add a 1-line
caller). No behaviour change.

**Value:** low — current pattern works in practice; failure mode is rare.
Worth doing as part of broader script hardening if/when we add more
scripts that need testability.

**When to start:** opportunistically. If a third testable script lands,
do this refactor first as part of that PR. Otherwise no rush.

---

## 11. ~~`package.json` scripts use `npx tsx` — drops flags through `npm run -- …`~~

**Status:** ✅ **Done** — see History.

---

## Recommended order

1. ✅ ~~**#1 + #6 together**~~ — done.
2. ✅ ~~**#2** — `TMDB_IMAGE_BASE`~~ — done.
3. ✅ ~~**#5** — `<LibraryBadge>`~~ — done.
4. ✅ ~~**#11** — `package.json` script cleanup~~ — done.
5. **#3** — `resolveLibraryIds`. Two callers today; do when a third
   bulk endpoint lands or when reviewing perf invariants.
6. **#4** — `useBulkMutation`. Two callers; defer until three exist.
7. **#7** — `isWithinRecent`. Two callers, just synced; pull up
   when a third appears or on next predicate change.
8. **#8** — SWR adoption. Install + doc when next new fetch lands;
   migrate existing sites opportunistically (no pure-refactor PR).
9. ✅ ~~**#9** — `TmdbHttpError`~~ — done 2026-05-16. Fourth call site
   (refreshPersonCache from Bug #2) was the trigger.
10. **#10** — Script auto-run guard. Two callers today; pull up when a
    third testable script lands.

---

## History

(Resolved items get moved here so the live list stays focused.)

- **`TmdbHttpError` typed error class** (2026-05-16) — replaced
  string-matching on `Error.message` ("TMDb request failed: <status>")
  with `err instanceof TmdbHttpError && err.status === N` across all
  call sites. The typed class lives in `lib/tmdb.ts` and is thrown by
  `tmdbFetchInner` on every non-2xx after retry exhaustion; the
  message prefix is preserved for log compatibility. Migrated:
  `refreshMediaItem`, `getPostersForMediaItem`,
  `getWatchProvidersForMediaItem`, `refreshPersonCache`,
  `/api/media/[type]/[id]` route, `/api/movies/bulk-import →
  friendlyErrorMessage`, `lib/ranking-service.ts → isRetryable` (429).
  Test mocks that mocked `@/lib/tmdb` were updated to use
  `vi.mock(..., async (importOriginal) => ({ ...await importOriginal(),
  ... }))` so the real `TmdbHttpError` class survives the mock; 404
  test fixtures throw `new TmdbHttpError(404, '/endpoint')` so the
  call sites' `instanceof` check fires correctly. Refactor #9 closed.

- **`TMDB_IMAGE_BASE` declared in 9 files** — collapsed into a single
  source in `lib/tmdb.ts`. The orphaned `buildPosterUrl(path)` helper
  was extended with a `size: PosterSize` parameter (default `'w500'`,
  with `'w92'` used by the top-100 list-row thumbnails) and is now the
  canonical way to build TMDB image URLs. All 9 inline declarations of
  the base constant + their associated `${TMDB_IMAGE_BASE}${path}`
  string templates were replaced with `buildPosterUrl(path)` calls.
  Same applies for profile-photo URLs in `people-explorer.tsx` —
  TMDB serves posters and profiles from the same CDN, the helper
  works for both. Future size swaps (responsive `srcset`, retina,
  bigger backdrops) need only one change.

- **`formatUserMedia` — duplicated formatter** — centralized into
  `lib/format-user-media.ts`. Two exports: `formatUserMedia` (full
  payload, used by both `app/api/movies*/route.ts`) and
  `formatUserMediaSlim` (used by `/nest` and `/wishlist` server
  components). ~150 lines deduped; orphan `TMDB_IMAGE_BASE` constants
  in API routes removed; the `Mapper synchronization` checklist in
  `AI_DEVELOPMENT_GUIDELINES.md` shrank from 5 sites to 2 (catalog
  formatter + library formatter). The slim/full distinction is
  preserved — slim payload stays small for users with 10K+ libraries.

- **Add-to-library / Move client logic** — centralized into
  `lib/library-actions.tsx → performLibraryAction`. Six surfaces
  (movie-search, people-explorer FilmoCard + preview, top-movie-card,
  top-movies-list, top-movies-explorer modal, top-by-year-modal
  detail-view) now funnel through it. ~310 lines removed; toast wording
  unified; `inWatchList: true` on Move now consistent across all single-
  row paths and Bulk Move.

- **`<LibraryBadge>` for "In Nest" / "In Wishlist"** — created
  `components/ui/library-badge.tsx` with 6 named variants (`corner`,
  `overlay`, `inline`, `row`, `modal`, `card`) — one per visual
  context, not generic sizes. Real callsite count was 6, not 5: the
  proposal undercounted `movie-card.tsx` (it renders three distinct
  badge surfaces — top-right corner, hover overlay, list-view inline
  stack — each needing different padding/blur/shadow). 12 inline
  `<span>` blocks across 5 files (`movie-card`, `top-movies/top-movie-card`,
  `top-movies/top-movies-list`, `media-details`, `people-explorer`)
  collapsed into single-prop `<LibraryBadge state="..." variant="..." />`
  calls. Cleaned up minor drift along the way: `people-explorer`
  wishlist `dark:bg-emerald-950/60` aligned to `/70` (matching the
  other 5 sites); tooltip standardized to "In your Wishlist"
  (was "In your wishlist" in one site); `cursor-default` added on
  `modal` variant where it had been missing. Adding new badge
  surfaces now means picking a variant from the table — inline
  classnames for "the green badge" should not appear elsewhere.

- **`package.json` scripts use `npx tsx` → flags get dropped**
  (shipped 2026-05-16). Every script in the scripts block followed the
  pattern `"refresh:stale-rows": "npx tsx scripts/X.ts"`. When the
  operator ran `npm run X -- --flag`, `npx` consumed the `--` sentinel
  before forwarding to `tsx`, so `process.argv` never contained the
  flag — a `--dry-run` silently became a real mutation run (caught
  during Step 8 of the stale-refresh feature when 200/16141 rows were
  processed before the operator noticed). Fix: added `tsx` to
  `devDependencies` explicitly (it had been pulled implicitly via
  `npx` from the global cache, never recorded as a project dep), then
  replaced `npx tsx` → `tsx` across all 16 scripts (`db:export`,
  `db:import`, `people:*`, `backfill:*`, `refresh:*`, `smoke:*`,
  `audit:credits-ttl`). `npm v7+` now resolves `tsx` from
  `node_modules/.bin/` directly, no wrapper, and the `--` separator
  passes through cleanly. Smoke-verified with
  `npm run refresh:stale-rows -- --dry-run --limit=5` (printed
  `DRY RUN` + `limit: 5 rows`, 1 SELECT, 0 mutations) and
  `npm run refresh:from-changes -- --dry-run --type=tv` (printed
  `type filter: tv` + `0 movies, 1901 tv`, 0 mutations). The
  symmetric formality benefit: `tsx@^4.22.0` is now visible to
  `npm outdated` / dependabot, no more invisible runtime dep.

