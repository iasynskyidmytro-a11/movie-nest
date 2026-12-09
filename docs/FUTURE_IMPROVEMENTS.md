# Future improvements (ideas backlog)

> Loose registry of feature-level ideas that aren't on the active
> roadmap and aren't needed for the launch. Things that *could* make the
> product better, with enough context that future-us (or a fresh
> agent) can pick one up without re-discovering the problem space.
>
> **Not for:**
> - Code-duplication / centralization wins → `REFACTORING_OPPORTUNITIES.md`
> - Pre-prod blockers → `PRE_PRODUCTION_CHECKLIST.md`
> - Approved, scoped implementation plans → `docs/plans/*.md`
> - Tech-debt / fragile areas → `docs/project-context/KNOWN_ISSUES.md`
>
> Items here are **unscheduled** and **unvalidated**. When one gets
> picked up, promote it to `docs/plans/` and link from here.

Status legend: `[idea]` raw · `[shaping]` being scoped · `[planned]` moved to `docs/plans/` · `[done]` shipped · `[rejected]` decided against (with reason)

---

## 1. Internationalization (i18n) — `[idea]`

**Pitch.** Make the app usable in Ukrainian and English (and easily
extensible to more locales later). Two distinct sub-problems —
solve them in two phases, not one PR.

### Phase 1 — UI strings (low risk)

- Stack: `next-intl` (standard for Next.js App Router).
- Locale routing: either URL-prefixed (`/uk/nest`, `/en/nest`) or
  cookie-based — decide during shaping. URL-prefixed plays nicer
  with SEO but touches every route in `app/`.
- Mechanics: extract hardcoded strings into `messages/uk.json` /
  `messages/en.json`, replace inline JSX strings with
  `t("key")`. No schema changes, no API changes.
- Cost: mostly grunt work — pass over every component that renders
  user-facing text. Worth budgeting time, not complexity.

### Phase 2 — TMDB data localization (touches catalog, higher risk)

The hard part. TMDB returns localized data via `?language=uk-UA`,
but with caveats that force architectural decisions:

- **`title` / `name`** falls back to English when no UA translation
  exists — fine.
- **`overview`** returns an **empty string** (NOT an English
  fallback) when no UA translation exists. Documented gotcha.
  Practical fix: store *both* `overview_en` and `overview_uk` and
  fall back at render time, OR fetch both languages at enrich
  time and pick non-empty.
- **Posters** are language-tagged; UA posters are sparse. Use
  `include_image_language=uk,en,null` and fall back.
- **Coverage** is community-driven and uneven — mainstream
  Hollywood is well-translated, indie / older / niche / non-English
  content often isn't.

**Catalog implications (the real cost).** Today `MediaItem` stores a
single text version. To localize without breaking
`enrichExistingMediaItem` invariants (see
`docs/agent-operations/CATALOG_MODEL.md` and the "Fragile areas
index" in `docs/project-context/KNOWN_ISSUES.md`), pick one:

1. **Wide row** — add `title_uk`, `overview_uk` (and `_en` if we
   stop assuming the existing column is English). Simple to query,
   schema balloons if we add more locales later.
2. **Translations table** — `MediaItemTranslation(mediaItemId,
   locale, title, overview, …)`. Clean for N locales, adds a join
   to every read.
3. **JSON column** — `translations JSONB`. Flexible, weakest
   typing.

Recommendation when this is picked up: option 2 (translations
table), because it scales to >2 locales without further migrations
and keeps the base `MediaItem` row clean. But validate against
real query patterns before committing.

**Refresh interaction.** Whatever shape we pick must mesh with the
TMDB auto-refresh job from
`docs/PRE_PRODUCTION_CHECKLIST.md` § 1.1 — the refresh writer is
the same path that writes localized fields, and `enrichExistingMediaItem`
whitelist needs updating in lockstep.

**Open questions (decide during shaping).**
- Locale routing strategy (URL vs cookie vs `Accept-Language`).
- Do we pre-fetch both UA and EN at enrich time, or fetch UA on
  demand and lazily backfill?
- Do user-generated fields (notes, custom titles, tags) get
  localized, or stay in whatever language the user typed?
- How does locale interact with Personal Catalog overrides (per-user
  poster picker, etc.)?

**Before promoting to `docs/plans/`.** Confirm Phase 1 (UI) is
shipped first; Phase 2 has a real product motivation (not just
"because we can"); and the catalog-shape decision is signed off,
because changing it later is expensive.

---

## 2. Watch providers ("Watch via TMDB" entry in MediaDetails) — `[done]`

**Shipped:** commit `431d23a` (2026-05-15). "Watch via TMDB" button below
the Delete action on /nest and /wishlist, region-aware via `User.region`
(auto-detected from browser timezone on first MediaDetails open per
session, persisted via `PATCH /api/account/region`).

**Deviation from plan.** Original design called for a chip strip of
provider logos grouped by Stream / Rent / Buy. **Dropped during E2E
testing** — TMDb's `/watch/providers` API was observed to return phantom
provider entries (providers registered for a region but with no live offer
for the specific title). Verified across F1 2025, Predator: Badlands 2025,
Avatar: Fire and Ash 2025, and Pulp Fiction — all returned providers like
Apple TV+ / Netflix in UA where TMDb's own watch-page widget reports "no
offers". Shipping chips would have misled users. The button hands off to
TMDb's watch-page which does additional region-specific filtering and is
the authoritative source.

**Disclaimer line under the button** sets expectations: "Availability
shown on TMDB may not reflect current offers in your region."

**Open follow-up:** forum threads filed with TMDb staff (2026-05-15) for
(a) the phantom-providers behaviour and (b) recommended `/changes`-based
refresh strategy. If TMDb exposes a "verified" flag or similar confidence
signal in their API, chips can be reintroduced.

**Tier compliance:** TMDb staff confirmed Developer/personal API key is
fine for this non-commercial public project (forum reply, 2026-05-13).

**Files / artifacts:**
- `prisma/migrations/20260515052951_add_watch_providers_cache_and_user_region/`
- `lib/media-item-service.ts → getWatchProvidersForMediaItem`
- `lib/tmdb.ts → fetchWatchProviders`
- `lib/timezone-to-country.ts` (region auto-detect, ~80 IANA zones)
- `app/api/media/[mediaType]/[tmdbId]/watch-providers/route.ts`
- `app/api/account/region/route.ts`
- `components/media-details.tsx → WatchProvidersBlock`
- `__tests__/unit/media-item-service.getWatchProvidersForMediaItem.test.ts`
- Plan doc (historical reference): `docs/plans/WATCH_PROVIDERS_IMPLEMENTATION.md`

---

## 3. Stale MediaItem refresh (6-month TMDb ToU compliance) — `[done]`

**Shipped 2026-05-16.** Two-script `/changes`-based architecture per
`docs/plans/STALE_REFRESH_VIA_TMDB_CHANGES.md`.

**Approach taken.** TMDb-recommended `/changes` polling (confirmed by
TMDb staff forum reply 2026-05-15) + soft-delete via the same pipeline
to capture upstream removals. Two scripts:

- `scripts/refresh-from-changes.ts` — daily incremental, Railway cron
  03:00 UTC
- `scripts/refresh-stale-rows.ts` — one-time bulk catch-up + occasional
  ~quarterly deep clean (`--older-than=90`)

**Why two scripts, not the single year-based sweep originally
proposed.** TMDb's `/changes` endpoint only reports rows TMDb has
recently modified. Dormant rows — ones we have but TMDb hasn't touched
recently — would stay stale forever in a /changes-only design. The bulk
script closes that gap and runs rarely. See Amendment 3 in
`STALE_REFRESH_OPEN_QUESTIONS_RESOLVED.md`.

**Soft-delete semantics.** New `MediaItem.tmdbDeletedAt` column; 404
from TMDb sets it, successful 200 clears it (symmetric — Amendment 2).
Discovery surfaces (search, top rankings, people filmography) filter
`IS NULL`; user libraries preserve the row unchanged. No user-facing
badge or banner shipped — soft-delete is internal-only (V2 product
decision during Step 7 to keep UI uncluttered).

**Files / artifacts:**

- `prisma/migrations/20260515235911_add_media_item_tmdb_deleted_at/`
- `lib/tmdb.ts → fetchMovieChanges, fetchTvChanges`
- `lib/media-item-service.ts → refreshMediaItem` (extended:
  404 → soft-delete, 200 → auto-undelete)
- `scripts/refresh-from-changes.ts` (~318 lines, 26 unit tests)
- `scripts/refresh-stale-rows.ts` (~218 lines, 20 unit tests)
- `lib/media-search.ts`, `lib/ranking-service.ts`,
  `app/api/people/[id]/route.ts` — discovery filters
- `app/api/movies/bulk-import/route.ts` — silent undelete on TMDb 200
- Plan docs: `docs/plans/STALE_REFRESH_VIA_TMDB_CHANGES.md`,
  `docs/plans/STALE_REFRESH_OPEN_QUESTIONS_RESOLVED.md`

**First prod-equivalent run baseline** (2026-05-16, dev DB, 16141 active
MediaItems):

| Run | Refreshed | Soft-deleted | Failed | Wall time |
|---|---|---|---|---|
| `refresh-stale-rows` (bulk) | 16116 | 25 | 0 | 28.86 min |
| `refresh-from-changes` (24h delta) | 733 | 0 | 0 | 38.15s |

Baseline only — daily delta size varies with TMDb upstream activity.

---

## 4. Intent-aware dedup in `lib/library-actions.tsx` — `[idea]`

**Pitch.** The F3 client-side dedup map (shipped 2026-05-17 alongside the
server P2002 fix) keys by `libraryId` only — NOT by `(libraryId, toWishlist)`.
Trade-off: a genuine flip-flop ("Add to Wishlist" → immediately "Move to
Nest" within the ~hundreds-of-ms in-flight window) drops the second action
as if it were a duplicate double-click.

**Why current shape is acceptable.** Real users almost never fire two
different-intent actions within a single response window. The pattern is
overwhelmingly "double-click on the same button" → single-intent dedup is
the right semantics. The dropped flip-flop is invisible to typical usage.

**Why it could still be worth fixing.** Theoretically, two rapid different-
intent actions ≠ duplicate. A power-user keyboarding through filmography
("a" = add wishlist, then "m" = move nest) could hit this. Also, if we ever
add automated/batched UI actions (e.g., a "Move all to Nest" command
issued while individual rows are mid-add), the dedup could silently swallow
the batch operation on overlapping rows.

**Proposed shape.** Two options:
1. **Key dedup by `(libraryId, action-shape)`** where action-shape is e.g.
   `"add-nest" | "add-wishlist" | "move-nest" | "move-wishlist"`. Same-action
   double-click still dedups; cross-action rapid sequence proceeds in order.
   Risk: second action races with first on the server (PATCH targeting a row
   the POST is still creating). The server-side P2002 fix handles the POST
   race; PATCH-on-not-yet-existing-row would 404. Need to think through
   whether to queue or fail-explicitly.
2. **Queue per-libraryId.** Second action waits for the first to settle, then
   fires. Cleanest semantics, slightly more code (small async queue).

**Risk.** Low — touches one wrapper, all 6 add/move surfaces inherit the
change. Test coverage already exists in `__tests__/unit/library-actions.test.ts`
for the dedup behavior; add cases for cross-action sequencing.

**Value.** Low for current audience (solo personal-library use). Pull up if
keyboard-driven UI shipping or batch actions land — or if a real user
report ever describes the symptom.

**When to start.** Opportunistically. Triggered by either: a UX report of
"my second action didn't take", a new caller of `performLibraryAction` that
issues paired actions, or a broader keyboard-shortcut layer in /people or
/discover.

**Related:** `lib/library-actions.tsx` doc-comment block above the
`inFlight` declaration — the trade-off is documented inline but a casual
reader of the call sites won't see it. This entry exists so the constraint
survives staleness.

---

## 5. URL-sync for selected person + active tab on `/people` — `[idea]`

**Pitch.** Today `/people` keeps its address bar at plain `/people` no
matter which person you click or which tab (Information / Filmography)
is active. Continuity across refresh / nav-away-back already works via
sessionStorage (`people-explorer:state` key, ~L188-245 of
`components/people-explorer.tsx`); this idea adds **URL** as a second
state layer so:

- The address bar reflects what you're currently looking at (`?personId=
  153939&tab=info`).
- Deep-links are **bookmarkable from inside the page**, not only from
  external MediaDetails cast links.
- Browser **Back / Forward** navigates between people / tabs.

**Why this was raised.** The owner noticed the URL doesn't change when
clicking through people on /people ("when we move between people the link
never changes") — it's a real perceptible friction, even though the
state IS preserved (via sessionStorage). The URL just doesn't tell the
truth about what's on screen.

**Why deferred.** Marginal value for a **single-user-per-browser** app — sharing
deeplinks is not a primary use case. Refresh continuity is already
covered by sessionStorage. The remaining real gains: address-bar
transparency + bookmarkable specific tabs + natural Back. Worth doing
opportunistically but **not blocker** for anything.

**Proposed shape (analysis already done).** Single-file change in
`components/people-explorer.tsx`, ~30 lines. Recommended approach:

- Use **`router.replace` for both person-click and tab-switch** (NOT
  `push`). Rationale: avoids polluting browser history with every click
  on the leaderboard (otherwise leaving /people after browsing 20 people
  takes 20 Back-presses). Replace gives URL-as-current-state-mirror
  without history noise, which fits the single-user app model.
- **DON'T write URL on internal initializers** — auto-select top-1
  leaderboard (L467), sessionStorage hydration (L211). URL = "user's
  explicit intent", not "every state transition".
- **DO read URL on Back/Forward** — currently the URL-effect (~L132-141)
  reads `personIdParam` but not `tabParam` after first mount, so Back
  through a `?tab=filmography` URL doesn't switch the tab. **Mini-bug
  worth fixing in isolation** even if the full URL-sync is deferred —
  ~5 lines.

**Risks.** Low — existing URL-deeplink-IN (from MediaDetails cast
clicks) already works; this only adds URL-write-OUT. React's setState
identity check + replace-only (no push) means no duplicate fetches and
no Back-loop. Three known edge cases handled in plan:
1. Back to plain `/people` must clear `selectedId` so auto-select
   re-picks top-1 (otherwise selection gets stuck).
2. `filmoTab` must reset to `'info'` when URL drops the tab param
   (otherwise next auto-selected person opens unexpectedly on
   Filmography).
3. `restoredSelectionRef` may go stale on Back — verify during impl.

**Even-smaller alternative (if not doing the full thing).** Just fix
the tab-desync bug (#3 above): extend the URL-effect to also read
`tabParam` on every URL change so deeplink-Back through
`?tab=filmography` actually switches the tab. ~5 lines, 0 URL writes,
no design decisions. Closes a real bug without committing to bigger
behavior.

**When to start.** Opportunistically. Triggered by: a doc/issue about
sharing People page state externally, a redesign of /people that warrants
revisiting state model, or noticing the tab-desync bug in real use.

**Related:** `components/people-explorer.tsx` — `useSearchParams`
already imported (L4); `useRouter` / `usePathname` need to be added
when the work happens.

---

> Add new ideas as numbered sections. Keep entries scoped enough
> that the *why* survives staleness — a one-liner six months from
> now is harder to act on than a paragraph of context.

## 6. `MediaItem` people fields as `String[]` columns — `[idea]`

**Pitch.** `director` / `writer` / `actors` are name lists stored as a
single delimited string (` * `-joined since 2026-10-24, comma-joined
before). Any delimiter is a convention TMDb data can violate: the comma
already did (`"Meghan, Duchess of Sussex"`), the asterisk is simply the
one no current name uses. Postgres `text[]` via Prisma `String[]`
removes the delimiter entirely — the ambiguity disappears by
construction.

**Scope.** Schema migration (3 columns, ~17k rows), the three mappers
in `lib/media-item-service.ts`, `formatMediaItem` + both
`formatUserMedia` projections, `MovieFromSearch` type (`string` →
`string[]`), `PeopleInfoRow`, Dashboard filters, five maintenance
scripts, docs. `lib/people-names.ts` is the single seam to remove.

**Why not now.** Touches the API contract and every client consumer
for 24 affected titles; the ` * ` switch delivered the same user-facing
fix without a contract change. Revisit if a `*` ever shows up in a TMDb
name or if the strings grow a third consumer.
