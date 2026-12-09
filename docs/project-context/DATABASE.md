# Database

```
Source of truth: prisma/schema.prisma
```

> Migrations live in `prisma/migrations/` (PostgreSQL since `7845219`,
> April 2026).

## Provider

- **PostgreSQL** via Prisma 6 (`@prisma/client`)
- Two URLs: `DATABASE_URL` (runtime, possibly pooled) and `DIRECT_URL`
  (used by `prisma migrate` to bypass pgbouncer-style poolers)
- Local dev container: `docker-compose.yml` (`npm run db:start`) -
  reachable from this computer only, password in the git-ignored `.env`
- Schema previously SQLite — migration was a hard cutover, not a
  schema-compatibility shim. SQLite export/import scripts in `scripts/`
  (`audit-sqlite.ts`, `export-sqlite.ts`, `import-postgres.ts`) are
  one-shot tools, not part of the runtime path.

## Required Postgres extensions

Migration `20260509192903_local_search_index` enables two contrib
extensions used by the DB-first `/api/search` path
(`lib/media-search.ts`):

| Extension | Used for |
|---|---|
| `pg_trgm` | Trigram similarity matching + `<%` (word_similarity) operator + GIN-trigram index `media_item_title_search_idx` |
| `unaccent` | Diacritics-insensitive matching ("Léon" ↔ "Leon"), wrapped in `immutable_unaccent()` so it can appear in the index expression |

Both ship in standard Postgres `contrib`. **Pre-deploy check:** confirm
the chosen Postgres provider exposes them. Verified-compatible:

- ✅ Railway managed Postgres
- ✅ Supabase
- ✅ Neon
- ✅ Render Postgres
- ✅ Self-hosted via official `postgres:16` Docker image
- ⚠️ Some restricted managed offerings (e.g., AWS RDS without
  `rds_superuser`) may need a support ticket to enable extensions
  not on the default allow-list.

If a fresh prod migration fails on `CREATE EXTENSION`, the symptom is
"permission denied to create extension" or "extension not available".
Fix is provider-side (enable in dashboard or open ticket), not a
schema change.

## Models

### `User`

Per-person identity. Owns all per-user data via cascading FKs.

| Field | Notes |
|---|---|
| `id` | cuid PK |
| `email` | `@unique` raw form |
| `emailNormalized` | `@unique`, lowercase + Gmail dot/+ stripped (see `lib/utils.ts → normalizeEmail`) |
| `emailVerified` | when the address was proven to belong to the user. Set at creation: by the first sign-in with an emailed code / link, or by a first Google sign-in on an address Google hosts. A row where it is still empty (leftover of a never-confirmed password signup) gets it set the next time the address is proven. Rows that existed before the check were set by data-only migration `20261122200000_mark_existing_users_email_verified`. (Originally reserved for NextAuth's adapter and unused; later also set by `/api/verify-email` and by a password reset, both removed in stage 2 of the passwordless work, 2026-11-23.) |
| `image` | NextAuth field — not used in UI |
| `name` | populated by NextAuth from Google profile when present |
| `nickname` | optional display name chosen by the user (migration `20260518155456_add_user_nickname`). Written by `PATCH /api/account/nickname`: at most 30 characters - letters, digits, spaces, `.`, `_`, `-`; `null` or a blank value clears it. Read into the session token by the `jwt` callback in `lib/auth.ts` at sign-in; the settings form updates the token after a change |
| `region` | ISO-3166-1 alpha-2 country code, default `'UA'` (migration `20260515052951_add_watch_providers_cache_and_user_region`). Selects the region slice of `MediaItem.watchProvidersJson` in `GET /api/media/[mediaType]/[tmdbId]/watch-providers`. Set automatically: once per browser session the details pane (`components/media-details.tsx`) derives a country from the browser's time zone and sends it to `PATCH /api/account/region`, the only caller of that route |
| `createdAt` | when the account was created |

`emailNormalized` is the **primary auth lookup**; raw `email` is a legacy
fallback for rows backfilled before normalization existed.

Relations: `accounts: Account[]`, `sessions: UserSession[]`,
`userMedia: UserMedia[]`, `userMovieCollections: UserMovieCollection[]`.

There is no `password` column. (Originally `User.password` held the
bcrypt hash of the account password, `null` for Google-only accounts;
unused since stage 2 and dropped in stage 3 of the passwordless work,
2026-11-23 - see "Passwords removed from the database" below.)

### `Account`

OAuth-link rows. One row per linked provider per user, and only the
link itself: `id`, `userId`, `type`, `provider`, `providerAccountId`
(for Google, its permanent account id, `sub`).

No OAuth tokens are stored. The app only signs people in and never calls
a provider API on their behalf, so `linkAccount` in `lib/auth.ts`
replaces the stock adapter method and writes the link only. (Originally
the table had the full NextAuth adapter shape - `access_token`,
`id_token`, `refresh_token`, `expires_at`, `scope`, `token_type`,
`session_state`, `oauth_token`, `oauth_token_secret` - and a first
Google sign-in stored an access token and an ID token that nothing ever
read. Migration `20261123130000_drop_account_tokens` (2026-11-23)
dropped those nine columns.)

- `@@unique([provider, providerAccountId])` — Google sub can't link to
  two Movie Nest accounts.
- `onDelete: Cascade` from `User`.
- A user who has only ever signed in by emailed code has no `Account`
  row. A Google row is added the first time that Google account is used
  to sign in (`AUTH_AND_SECURITY.md → Account linking`). Nothing removes
  it except deleting the user. (Originally a password account linked
  and unlinked Google through `/api/account/link/google` and
  `/api/account/unlink/google`; removed in stage 2 of the passwordless
  work, 2026-11-23.)

### Passwords removed from the database

Migration `20261123120000_drop_passwords` (stage 3 of the passwordless
work, 2026-11-23) drops the `User.password` column and the
`PasswordReset` table. It is destructive and one-way: the stored bcrypt
hashes are gone. It touches nothing else - no user row, no library row,
no sign-in link - and uses no `CASCADE`, so it would have failed rather
than take a dependent object along.

Originally `PasswordReset` stored `sha256(rawToken)` against a `userId`
for a 24-hour password-reset link, written by `/api/forgot-password` and
read by `/api/reset-password`; both routes went in stage 2, after which
the table and the column sat unused until this migration.

The same stage removed the `bcrypt` package and adjusted the one-shot
SQLite scripts (`scripts/export-sqlite.ts`,
`scripts/export-sqlite-direct.ts`, `scripts/import-postgres.ts`,
`scripts/audit-sqlite.ts`): they no longer export or import password
resets, and the import drops a `password` field found in an old export.

A destructive migration like this one is first run on a restored copy
of a backup, and the copy is compared row by row before and after.

### `EmailSignIn`

One pending passwordless sign-in per mailbox (migration
`20261122210000_add_email_sign_in`). Logic: `lib/auth/email-signin.ts`;
flow: `AUTH_AND_SECURITY.md → Passwordless sign-in by email`.

| Field | Notes |
|---|---|
| `emailNormalized` | `@unique` — one live attempt per mailbox; a new email replaces the previous code and link in place |
| `email` | address the email was sent to (the account's stored address if the mailbox has one, else as typed) |
| `codeHash` | HMAC of the 6-digit code under a key derived from `NEXTAUTH_SECRET` — a plain hash of six digits would be reversible |
| `tokenHash` | `@unique`, SHA-256 of the 256-bit link token |
| `attempts` | tries charged against the current code (max 5) |
| `windowAttempts`, `windowStartedAt` | tries across re-sent codes within one hour (max 15) — re-sending does not buy new guesses |
| `expiresAt` | 10 minutes after issue; indexed for the stale-row sweep |

- **No relation to `User`** on purpose: the address may not have an
  account yet. The account is created on the first successful sign-in.
- The code and the link redeem the **same row**; redeeming deletes it.
- Rows are removed by a successful sign-in, replaced by a newer request,
  or swept 24 h after expiry when another code is issued. No cron.

### `UserSession` - registry of browser sessions

One row per sign-in (migration `20261126190000_add_user_sessions`).
Logic: `lib/auth/sessions.ts`; the two device words:
`lib/auth/device-label.ts`.

> **In use since part 2 of stage 2 (2026-11-26).** NextAuth's callbacks
> create a row at every sign-in and ask this table on every server-side
> read of the session (`AUTH_AND_SECURITY.md → Session architecture`).
> So the migration must be in the database BEFORE that code runs:
> without the table nobody gets in and nobody can sign in.

| Field | Notes |
|---|---|
| `id` | cuid. It only has a meaning inside the encrypted session token; nothing in this table can sign anyone in |
| `userId` | the owner; `onDelete: Cascade` - deleting the account deletes its sessions |
| `os`, `browser` | two short words from fixed lists (`Windows`, `Chrome`, ...). The User-Agent string is not stored; neither is an IP address or a location |
| `createdAt` | the sign-in |
| `expiresAt` | `createdAt` + 30 days. Written once; activity never moves it |
| `lastActiveAt` | last recorded activity; written at most once per 5 minutes per session |

- **No row = no access.** Ending a session deletes its row. There is no
  "revoked" flag and no history.
- A session is good while `expiresAt > now` and `lastActiveAt >= now -
  14 days`. A row past either limit is refused and left out of lists
  whether or not it has been cleaned up yet.
- The three timestamps have no database defaults: the app writes all of
  them from one clock.
- Indexes: `userId` (a person's list), `expiresAt` (cleanup).
- Not named `Session`: that is the model name the NextAuth Prisma
  adapter expects for its own database sessions, which this is not.

### `RateLimitCounter` - counters of the request limits

One row per key of the request limiter (`lib/rate-limit.ts`,
`lib/rate-limit-postgres.ts`), used when `RATE_LIMIT_STORE=postgres` -
which production requires. Shared by all instances, kept across
restarts. Behaviour: `AUTH_AND_SECURITY.md → Rate limiting`.

| Field | Meaning |
|---|---|
| `keyHash` | Primary key, 32 bytes: HMAC-SHA-256 of the limit's name and the caller's identifier, under `RATE_LIMIT_KEY_SECRET`. **No IP address, email address or user id is stored as it is**, and none can be recovered from it without the secret |
| `scope` | The name of the limit (`email-signin:request:ip`, ...) - a constant of the code, nothing personal. For diagnostics |
| `count` | Requests counted in the current window. Never above the limit |
| `windowEndsAt` | When the fixed window ends. `timestamptz(3)` - unlike every other table, which uses `timestamp`: here the DATABASE's clock does all the arithmetic, and a time without a zone would depend on the session's time zone setting |

- **Read and written with raw SQL only**, never through the Prisma
  model: every decision is one atomic statement that takes its time
  from the database. The model is in the schema so that the table is
  part of the migrations and no drift is reported.
- Not tied to a `User` row: most keys belong to callers without an
  account. Deleting an account does not touch it (the counters made
  from that account's id simply expire).
- Indexes: the primary key (every decision is one lookup by it) and
  `windowEndsAt` (the cleanup).
- **Rows are deleted by the limiter's own timer** once their window
  has ended: a minute after a server starts, then every ten minutes,
  in batches of 1000. While no instance runs nothing is deleted; an
  ended row is never used, whether or not it is still there.
- Size (measured on PostgreSQL 16): about 190 bytes per row with both
  indexes. A handful of rows in ordinary use.
- The counters are not worth a backup: a restored database brings back
  counters that have long ended, which is harmless - an ended counter is
  never used and the cleanup removes it.

### `MediaItem` — shared catalog

> One row per unique TMDB title, **across all users**.

Identity: `@@unique([tmdbId, mediaType])` (composite, since migration
`20260427175521_media_item_tmdbid_mediatype_unique`). Before that
migration `tmdbId` was globally unique; the composite key fixes the case
where a movie and TV show share an integer id.

Indexes: `@@index([title])`, `@@index([mediaType])`. Two more exist only
in migrations - raw SQL that `schema.prisma` cannot express:

- `media_item_title_search_idx` - GIN trigram index over
  `lower(immutable_unaccent("title")) || ' ' ||
  lower(coalesce(immutable_unaccent("originalTitle"), ''))`, for the
  DB-first search (migration `20260509192903_local_search_index`; see
  "Required Postgres extensions").
- `MediaItem_collectionJson_id_idx` - expression index on
  `("collectionJson"->>'id')` (migration
  `20260523222636_add_franchises_perf_baseline`). The migration made it
  for a join from `MovieCollection` to `MediaItem` on that id; the
  current `/franchises` query (`lib/franchises-service.ts`) joins on the
  parts' `tmdbId` instead, and the collection backfill script reads the
  distinct ids through that expression.

Field groups:

- **TMDB identifiers**: `tmdbId`, `imdbId`, `mediaType` (`'movie' | 'tv'`)
- **Display fields** (mirror of TMDB detail response, normalized): `title`,
  `originalTitle`, `overview`, `releaseDate`, `posterPath`, `backdropPath`,
  `tmdbRating`, `tmdbVoteCount`, `runtime` (string `"120 min"`), `genre`,
  `director`, `writer`, `actors`, `country`, `originalLanguage`, `year`
- **Trailer block** (atomic — set together or not at all): `trailerSite`,
  `trailerKey`, `trailerType`, `trailerName`, `trailerOfficial`,
  `trailerPublishedAt`
- **Enrichment**: `tagline`, `productionCompanies`, `budget` (BigInt),
  `revenue` (BigInt)
- **TV-only**: `numberOfSeasons`, `numberOfEpisodes`, `episodeRunTime`
- **Cache discipline**: `tmdbSyncedAt` (last full refresh), `postersSyncedAt`, `backdropsSyncedAt`, `recommendationsSyncedAt`, `watchProvidersSyncedAt`
- **JSON caches** (`Json?`, one per TMDb sub-resource, each with its
  `...SyncedAt` above; TTLs in "Cache TTL policy"): `postersJson` (the
  poster picker), `backdropsJson` (the frames behind the details pane),
  `recommendationsJson` (see "Recommendations cache" below),
  `watchProvidersJson` (every region; the route cuts out `User.region`)
- **Collection link** (movies only): `collectionJson` - TMDb's
  `belongs_to_collection` as `{ id, name, posterPath, backdropPath }`,
  built by `mediaItemFromMovieDetails` and written on every insert
  (`getOrCreateMediaItem`) and every `refreshMediaItem`. `NULL` for TV
  rows and for films in no collection. Its `id` is a soft reference to
  `MovieCollection.id` (no foreign key)
- **Soft-delete marker**: `tmdbDeletedAt` (`DateTime?`) — set when TMDb
  returns 404 for the title (detected by `refreshMediaItem`). Never
  hard-delete: would CASCADE through `UserMedia` and strip titles from
  user libraries. See "Soft-delete behaviour" below and
  `docs/agent-operations/CATALOG_MODEL.md → Soft-delete`.

> `director`, `writer`, `actors` are denormalized name lists stored as one
> string joined with ` * ` (`PEOPLE_NAME_SEPARATOR` in `lib/people-names.ts`;
> `joinPeopleNames` / `splitPeopleNames` are the only sanctioned writer /
> reader — never split these fields on a comma). Originally comma-joined;
> switched on 2026-10-24 (migration
> `20261024215348_people_name_separator_asterisk`) because TMDb person names
> legitimately contain commas (`"Meghan, Duchess of Sussex"`,
> `"Ray Parker, Jr."`), which made the comma-split UI render them as two
> unlinked tokens. No TMDb name in the catalogue contains `*`.
> The clickable-people projection (`/api/movies/[id]`, `/api/media/...`)
> instead uses `PersonCredit` joins. Both representations exist concurrently
> and are kept consistent at write time. See `lib/media-item-service.ts`.

> **Cap on cast** in `actors` and `PersonCredit`: top **10** by TMDB
> billing order (`MAX_CAST_PER_MEDIA` constant in `lib/media-item-service.ts`).
> Movies' `director` and `writer` carry every credit (no cap).
> TV's `director` field stores **all** TMDB `created_by` entries joined
> via `uniqueNamesInOrder` (e.g., `"Taylor Sheridan * John Linson"` for
> Yellowstone). Historical rows ingested before 2026-05-06 capped cast
> at 5 / TV creators at 1; backfilled in lockstep via
> `scripts/backfill-cast-and-creators.ts`. See
> `docs/plans/CAST10_AND_TV_CREATORS.md`.

**Recommendations cache** (`recommendationsJson`,
`recommendationsSyncedAt`; migration
`20260721173415_add_media_item_recommendations_cache`): page 1 of TMDb's
`/{movie|tv}/{id}/recommendations` for the "More like this" view, stored
as `{ tmdbId, mediaType, title, releaseDate, posterPath, voteAverage,
voteCount }[]` in TMDb's order (entries without an id or a title are
dropped; `mediaType` is TMDb's per-item `media_type`, else the source
title's type). Only `getRecommendationsForMediaItem`
(`lib/media-item-service.ts`) reads and writes it, for
`GET /api/media/[mediaType]/[tmdbId]/recommendations`:

- filled on the first open, not at ingest - only a small part of the
  catalog is ever opened;
- a read past `RECOMMENDATIONS_TTL_MS` (30 days) fetches again and
  overwrites;
- a TMDb 404 is stored as an empty list; any other TMDb error is thrown
  (the route answers 502) and `recommendationsSyncedAt` does not move;
- written only when the `MediaItem` row exists - for a title not in the
  catalog the list is fetched and returned, not stored;
- `refreshMediaItem` does not touch it;
- no per-user data: the route adds the caller's library status per
  request and drops items whose `MediaItem` is soft-deleted.

### `UserMedia` — per-user state

Per-user edge to a `MediaItem`. One row per (user, mediaItem).

| Field | Meaning |
|---|---|
| `inWishList` | `true` ⇒ Wishlist; `false` ⇒ Nest |
| `inWatchList` | "queued for (re)watch" flag — orthogonal to Nest/Wishlist |
| `filePath` | reserved for local-file linking; not used in UI |
| `posterPathOverride` | per-user TMDB poster pick; `null` = use catalog default |
| `backdropPathOverride` | per-user frame behind the details pane (a TMDB backdrop file_path); `null` = the title's own backdrop |
| `backdropHidden` | the user turned the details pane's background off for this title (no frame at all); default `false`. Kept apart from `backdropPathOverride`, so turning it back on shows the frame chosen before; choosing a frame clears it |
| `bucketEnteredAt` | timestamp of last entry into the current bucket (Nest or Wishlist). Set on insert and on every actual `inWishList` flip. Read by the Recent 24h/7d/30d filter as `bucketEnteredAt ?? createdAt`. Nullable for legacy rows; backfilled to `createdAt` by migration `20260505174600_backfill_usermedia_bucket_entered_at`. |
| `createdAt` | first time this row appeared in the user's library. Immutable after insert — does NOT advance on bucket move. |

Constraints: `@@unique([userId, mediaItemId])`, `@@index([userId])`,
`@@index([userId, inWishList])`. Cascades from both `User` and `MediaItem`.

> Page-level filtering (Nest vs Wishlist) is `inWishList: false` vs
> `inWishList: true` — see `app/(app)/nest/page.tsx`, `app/(app)/wishlist/page.tsx`.

> `bucketEnteredAt` write authority: `POST /api/movies` and
> `POST /api/movies/bulk-import` set it on insert; `PATCH /api/movies/[id]`
> sets it only when `inWishList` actually flips (idempotent re-sends and
> poster/watchlist-only edits do NOT advance it) - to "now", or, when the
> flip is the undo of a move and carries the previous date, back to that
> date (`API_FLOW.md → PATCH /api/movies/[id]`); `POST /api/movies/move/bulk`
> sets it unconditionally per row (its `where` clause guarantees a flip).
> Watchlist routes (`/api/movies/watchlist`, `/api/movies/watchlist/sync`)
> deliberately leave it untouched — re-watch toggles are not bucket-entry events.

### `Person` — shared people catalog

One row per unique TMDB person. Lazily populated when a user opens a
person page or imports via `/people` flow.

Identity: `tmdbPersonId` `@unique`.

Cache TTLs (enforced in `lib/person-cache.ts`):

- `detailsSyncedAt` — refresh after **90 days**
- `creditsSyncedAt` — refresh after **30 days** for popular people
  (TMDb popularity >= 5), **90 days** for the rest
  (`CREDITS_TTL_HOT_MS` / `CREDITS_TTL_COLD_MS` in `lib/person-cache.ts`)

`alsoKnownAs` is `Json?` (array of strings).

**Soft-delete marker**: `tmdbDeletedAt` (`DateTime?`) — set when TMDb
returns 404 for the person from `refreshPersonCache` (deleted, merged,
or takedown). Never hard-delete: would CASCADE through `PersonCredit`
and silently strip filmography rows other users may still read.
Discovery surfaces (`/people/search`, `/people/top`, movie-page
Cast/Crew via `fetchPeopleForMedia[Batch]`) filter `IS NULL`;
`/people/[id]` returns 404 + fires a best-effort background refresh
so a TMDb-side restore recovers the row on the next access. Symmetric
auto-undelete in `refreshPersonCache` clears the flag on any
successful 200. See `docs/agent-operations/CATALOG_MODEL.md → Soft-delete`.

### `PersonCredit` — cached filmography

Cached TMDB `combined_credits` rows. Identity: `tmdbCreditId` `@unique`
(globally unique in TMDB).

Cast vs crew is **implicit**: cast rows have `job = null` and
`department = 'Acting'`; crew rows have `job` and/or `department`
set (e.g. `'Director'` / `'Directing'`). The relevance filter in
`lib/person-cache.ts → isRelevantCredit` keeps only
Director/Creator/Writer/Screenplay/Story for crew, and drops Self
appearances + talk-show noise from cast.

Both writers — `lib/media-item-service.ts → pickPeopleFromMovie/TV`
and `lib/person-cache.ts → buildCastRow` — agree on
`department: 'Acting'` for cast (since 2026-05-06; legacy NULL rows
backfilled via `scripts/maintenance/backfill-cast-department.ts`).
The UI projection in `projectPeopleFromCredits` uses an OR-fallback
(`department === 'Acting' || character != null`) for defense in
depth.

Indexes: `personId`, `mediaId`, `department`, `releaseDate`.
Cascade from `Person`.

**Ranking-input fields** (`voteCount Int?`, `episodeCount Int?`): cached
TMDB `combined_credits` per-credit numbers consumed by the Known For
ranking (`components/people/known-for.ts → knownForScore`). Source:
TMDB `vote_count` and `episode_count`. Populated by `refreshPersonCache`
on every re-sync. Nullable by design — legacy rows / not-yet-warmed
people stay NULL until first refresh; the ranking degrades gracefully
(NULL → neutral factor in each term, never NaN). `episodeCount` is set
only on TV credits — TMDB doesn't expose it for movies, which
intentionally remain NULL → factor 1. One-time historical backfill
(covers both fields in a single re-sync, since the mapper writes both):
`scripts/maintenance/backfill-person-credit-vote-count.ts` (fail-closed
CLI; see script header).

> `mediaId` is a TMDB id, **not** a `MediaItem` foreign key — `PersonCredit`
> can reference titles that aren't in `MediaItem` yet. The library-status
> projection in `app/api/people/[id]/route.ts → attachLibraryStatus` joins
> `PersonCredit.mediaId` to `MediaItem.tmdbId` at read time.

### `TopMovieRanking` — materialized ranking snapshots

Top-N rankings per (year, sort, mediaType) tuple. One row per
(year, sort, rank, mediaType). Rebuilt offline by the ranking backfill
pipeline; runtime endpoints read this table only.

**The historical table name is retained** — the schema was originally
movie-only, with `mediaType='movie'` hardcoded. After the TV-rankings
extension it now stores both movies and TV rows. Renaming was
deliberately deferred to keep migration history simple.

| Field | Notes |
|---|---|
| `year` | Int — for `mediaType='movie'`: release year (e.g., 2019). For `mediaType='tv'`: decade-start year (e.g., 1980 ↦ "1980s"). |
| `sort` | `'rating' \| 'revenue'` for movies; `'rating'` only for TV |
| `rank` | Int — 1..N within (year, sort, mediaType) |
| `tmdbId` | Int — soft reference to `MediaItem.tmdbId` |
| `mediaType` | `'movie' \| 'tv'` |

**Identity**: `(year, sort, tmdbId, mediaType)` — one ranking entry per
title per (year, sort, mediaType) snapshot.

**Per-mediaType `year` semantics**: the same numeric value can mean
different things — 1990 is both a valid movie release year AND the
start of the 1990s TV decade. Both rows can coexist; they're
disambiguated by `mediaType` in every read query.

**Indexes**:

- `@@unique([year, sort, rank, mediaType])` — prevents rank duplication
  within a snapshot AND allows the same `(year, sort, rank)` to appear
  for both movies and TV (e.g., the #1 movie of 1990 and the #1 TV
  series of the 1990s decade can both be rank 1). Doubles as the
  primary read index for `WHERE year=? AND sort=? AND mediaType=? ORDER
  BY rank LIMIT N`. **The `mediaType` slot was added** by migration
  `20260430223915_widen_top_movie_ranking_unique_with_mediatype` —
  before that, the unique was `(year, sort, rank)` and rejected TV
  rows for already-populated movie years.
- `@@unique([year, sort, tmdbId, mediaType])` — prevents the same title
  appearing twice in a single snapshot
- `@@index([tmdbId, mediaType])` — reverse lookup ("in which snapshots
  does this title appear")

**Foreign keys**: none. `(tmdbId, mediaType)` is a soft reference,
mirroring the `PersonCredit.mediaId` pattern. Display fields (title,
poster, rating, revenue, etc.) are **not** duplicated here — readers
JOIN `MediaItem` on `(tmdbId, mediaType)` at query time.

**Lifecycle**: rebuilt only by the offline ranking backfill pipeline
(`lib/ranking-service.ts → buildYearSnapshot`). Per
(year, sort, mediaType) rebuild runs as `DELETE+INSERT` inside a
transaction (the deleteMany scope includes `mediaType` so a TV rebuild
never wipes a coexisting movie snapshot at the same numeric year);
runtime endpoints never write here.

**Refresh policy** (movies):

- **Historical years (1874 … currentYear-2)**: frozen. Rebuilt only on
  manual demand via `npx tsx scripts/backfill-top-movie-rankings.ts
  --start=YYYY --end=YYYY --rebuild` (the script has no `--year` flag).
  Old TMDB metadata is essentially static; weekly/monthly rebuilds add
  no value.
- **Current year**: refreshed monthly via
  `npm run refresh:rankings` (recommended cron `0 3 1 * *`). Captures
  new releases and shifting vote counts.
- **Previous year**: refreshed yearly on January 1 via
  `npm run refresh:rankings -- --include-previous-year`. Catches late
  December releases whose votes/revenue stabilize after the December
  monthly run.

**Refresh policy** (TV):

- One-shot manual backfill via `npm run backfill:tv-rankings` covers
  all 8 supported decades (1950s..2020s) — `npm run backfill:tv-rankings -- --decade=YYYY`
  for a single decade. Rerun is idempotent (uses `--rebuild`-style
  DELETE+INSERT) and cheap (warm-cache rebuild ~10 seconds; cold
  ~10–15 minutes for catalog ingestion).
- No automatic refresh schedule yet — TV rankings are static enough
  (vote counts grow monotonically, popularity ordering shifts slowly)
  that manual seasonal rebuilds are sufficient. A future cron mirror
  of the movie schedule is plausible.

Initial historical movie backfill produced **~17,800 rows across 143
years (1874-2026)** at ~100 rows per `(modern year, sort)`. Pre-1980
years have fewer rows for the rating sort due to TMDB's
`vote_count.gte=500` threshold — acceptable, the practical UI floor is
`MIN_YEAR=1920` (declared in both
`components/top-movies/top-movies-explorer.tsx` and
`app/api/movies/top-by-year/route.ts`).

Initial TV backfill produced **~533 rows across 8 decades**:
1950s=6, 1960s=22, 1970s=30, 1980s=75, 1990s=100, 2000s=100, 2010s=100,
2020s=100. The 1940s decade is intentionally excluded from
`SUPPORTED_DECADES` — TMDB has no TV from that period meeting the
`vote_count.gte=200` threshold, so offering it would surface a
guaranteed-empty bucket. The DecadePicker hides the option entirely.

**Join strategy**: soft join with `MediaItem` via
`(tmdbId, mediaType)`. Rows referencing a `MediaItem` not yet ingested
are unreachable through the read path — the backfill pipeline ensures
ingestion order (`getOrCreateMediaItem` → ranking insert).

### `TmdbSearchCache` - cached TMDb searches of the folder import

One row per (normalized title, year) that the folder bulk import
(`BULK_IMPORT.md`) had to search on TMDb (migration
`20260504174132_add_tmdb_search_cache`). Logic: `lib/media-item-service.ts`
(`findTmdbMovieMatch`, `getMovieSearchCache`, `setMovieSearchCache`).
Shared by every user.

Both import routes (`POST /api/movies/bulk-import/preview`,
`POST /api/movies/bulk-import`) first look the title up in `MediaItem`
(DB-first). Only when that resolves nothing does `findTmdbMovieMatch`
run, and it asks this table before TMDb: a hit skips TMDb, a miss runs
the search and stores the outcome fire-and-forget (a failed write is
logged and does not hold up the import).

| Field | Notes |
|---|---|
| `id` | cuid PK |
| `cacheKey` | `@unique`, `movie:{normalizedTitle}:{year}` (`buildMovieSearchCacheKey`). Every read and write goes by it |
| `mediaType` | always `'movie'` - the import searches movies; a TV-fallback match is stored under the same movie key |
| `normalizedTitle` | the title lowercased, without diacritics and a leading "the" / "a" / "an", punctuation turned into spaces (`normalizeTitleForMatch`) |
| `year` | the year searched |
| `status` | `'matched'`, `'matched-tv'` (TV fallback), `'ambiguous'` or `'no-match'` |
| `resultJson` | the outcome as `findTmdbMovieMatch` returned it (the match, or the ambiguous candidates), or `{ status: 'no-match' }` for no match, so the column is never null |
| `createdAt` | set on insert; an upsert of an existing key leaves it |
| `expiresAt` | write time plus the TTL of the outcome; from then on the row counts as a miss |

TTL per outcome (`CACHE_TTL_*` in `lib/media-item-service.ts`): a match
90 days; a match under a different title ("title mismatch"), a TV
fallback and an ambiguous result 30 days; no match 14 days (TMDb may add
the film later).

- Indexes: `cacheKey` (unique), `(mediaType, normalizedTitle, year)`,
  `expiresAt`. Every read and write goes by `cacheKey`.
- **An expired row is a miss:** `getMovieSearchCache` deletes it
  (fire-and-forget) and the title is searched on TMDb again. A row can
  also be deleted by hand with
  `scripts/maintenance/inspect-tmdb-search-cache.ts --title ... --year ...
  --delete`.
- No relation to `User` or `MediaItem`.

### `MovieCollection` - cached TMDb collections (franchises)

One row per TMDb collection, shared by every user: the parts list is
public TMDb data (migration `20260523124554_add_movie_collections`).
Logic: `lib/movie-collection-service.ts`; design: `docs/plans/COLLECTIONS.md`,
`docs/plans/FRANCHISES_PAGE.md`.

| Field | Notes |
|---|---|
| `id` | `Int` primary key = the TMDb collection id (no cuid) |
| `name`, `overview`, `backdropPath` | from TMDb `/collection/{id}` |
| `posterPath` | default poster: the best-voted English or language-neutral image of the collection's `images.posters`, else TMDb's own `poster_path` |
| `partsJson` | `Json`, not null. Slim parts `{ tmdbId, title, releaseDate, posterPath, voteAverage }[]` sorted by release date, undated parts last. Adult parts are dropped when the row is built. Unreleased parts are kept; readers split released and upcoming ones (`isReleasedCollectionPart`) |
| `weightedRating` | vote-weighted average rating over all parts, released or not (`computeWeightedRating`); `NULL` when no part has usable votes |
| `totalVoteCount` | sum of `vote_count` over released parts only (`computeTotalVoteCount`); `NULL` when no part is released yet |
| `postersJson` | every poster of the collection in every language, in the slim shape of `MediaItem.postersJson`, for the franchise poster picker. `NULL` until the first refresh after the column was added (migration `20260524182034_add_franchise_poster_picker`) |
| `tmdbDeletedAt` | soft-delete marker, like `MediaItem.tmdbDeletedAt`: set when TMDb answers 404 for a cached collection, cleared by the next successful fetch |
| `hiddenReason` | `NULL` = shown. A value (`'compilation'`) keeps the collection off every franchise surface. Set by hand in SQL - no code writes it, and a refresh leaves it alone (migration `20261201160000_add_movie_collection_hidden_reason`) |
| `syncedAt` | last fetch from TMDb (default `now()`), moved by every write including the soft-delete. The one freshness marker for the metadata and `postersJson` |
| `updatedAt` | `@updatedAt` |

- **No foreign key to `MediaItem`.** A movie points at its collection
  through `MediaItem.collectionJson.id`; the collection points at its
  films through `partsJson[].tmdbId`. Both are soft references, like
  `PersonCredit.mediaId`.
- **Writes** go only through `getCollectionWithRefresh` →
  `persistMovieCollection`: an upsert of every field except
  `hiddenReason`, or, when TMDb answers 404 for a cached row, an update
  that sets `tmdbDeletedAt` and keeps the last body. A 404 for an id
  never cached writes nothing. Callers:
  - `GET /api/collections/[id]` - refreshes when `syncedAt` is older
    than 30 days (`COLLECTION_TTL_MS`);
  - `getOrCreateMediaItem` - a fire-and-forget fetch when a newly
    created movie belongs to a collection (same TTL check);
  - `GET /api/collections/[id]/posters` - a forced refresh while
    `postersJson` is still `NULL`;
  - the maintenance script
    `scripts/maintenance/backfill-movie-collection-weighted-rating-and-discovery.ts`:
    a forced refresh of every live row (written only when it changed)
    and creation of rows that `collectionJson` refers to but that do not
    exist yet.
- **Readers.** The `/franchises` sidebar
  (`lib/franchises-service.ts → listFranchisesForSidebar`, raw SQL, no
  TMDb call) shows a collection only with `tmdbDeletedAt` and
  `hiddenReason` both `NULL` and at least 2 released parts, and orders
  the Rating sort by `log10(totalVoteCount + 1)² × weightedRating`,
  `NULL` last. The Franchise filter on /nest and /wishlist
  (`lib/format-user-media.ts → attachFranchiseReleasedCounts`) counts
  released parts only of rows with `tmdbDeletedAt` and `hiddenReason`
  both `NULL`; any other collection counts 0. `GET /api/collections/[id]`
  answers 404 for soft-deleted and hidden collections.
- Indexes: the primary key only.
- No code deletes a row.

### `UserMovieCollection` - per-user franchise poster

One row per (user, collection) for which the user picked a poster of
their own on `/franchises` (migration
`20260524182034_add_franchise_poster_picker`). The franchise counterpart
of `UserMedia.posterPathOverride`.

| Field | Notes |
|---|---|
| `id` | cuid PK |
| `userId` | the user; `onDelete: Cascade` - deleting the account deletes the overrides |
| `collectionId` | `MovieCollection.id`; `onDelete: Cascade` |
| `posterPathOverride` | not null, a TMDb file path (`/abc.jpg`). The row's existence is the override: resetting it deletes the row |
| `createdAt`, `updatedAt` | |

- Constraints: `@@unique([userId, collectionId])`, `@@index([userId])`.
- **Written only by `PATCH /api/collections/[id]/poster-override`**:
  `{ posterPath: "<path>" }` upserts the row (the path must match
  `^/[A-Za-z0-9._-]+$`, so no URL is stored); `{ posterPath: null }`
  deletes it (`deleteMany`, idempotent). A missing or soft-deleted
  collection gets 404 before anything is written.
- **Read by** `GET /api/collections/[id]` and the `/franchises` sidebar
  query: the effective poster is
  `posterPathOverride ?? MovieCollection.posterPath`.
- The cascade from `MovieCollection` fires only on a manual delete: no
  code deletes `MovieCollection` rows (a collection gone from TMDb is
  soft-deleted, and its overrides stay but are not shown).

## User-owned vs shared/global data

| Type | Tables | Visible to |
|---|---|---|
| User-owned | `User`, `Account`, `UserSession`, `UserMedia`, `UserMovieCollection` | Only that user |
| Auth scratch | `EmailSignIn` | Nobody — short-lived, keyed by mailbox, holds only hashes |
| Request-limit counters | `RateLimitCounter` | Nobody - keyed by an HMAC; no IP address, email address or user id is stored as it is |
| Shared/global | `MediaItem`, `Person`, `PersonCredit`, `TopMovieRanking`, `MovieCollection`, `TmdbSearchCache` | Every user |

Implication: deleting a user removes their `Account`, `UserSession`,
`UserMedia` and `UserMovieCollection` rows (each has `onDelete: Cascade`
to `User`) but **not** the underlying
`MediaItem`/`Person`/`TopMovieRanking`/`MovieCollection`/`TmdbSearchCache`
cache — those persist for other users.

## Media item storage strategy

Write paths (single source of truth: `lib/media-item-service.ts`):

1. **`getOrCreateMediaItem(tmdbId, mediaType)`** — used on add-to-library
   (`POST /api/movies`) and on read-only preview (`GET /api/media/...`).
   - Cache hit: returns the row, no TMDB call.
   - Cache miss: fetches `/movie/{id}` (or `/tv/{id}` with `aggregate_credits`)
     + `/movie/{id}/videos`, normalizes via `mediaItemFromMovieDetails` /
     `mediaItemFromTVDetails`, atomic upsert, then best-effort
     `syncPeopleCreditsForMediaItem` to populate `Person`/`PersonCredit`.
2. **`enrichExistingMediaItem`** — backfill helper used by the
   `backfill-top-revenue-movies-by-year` script. Whitelisted top-up of
   `revenue`, `budget`, `runtime`, `tmdbRating`, `tmdbVoteCount`, and the
   atomic trailer block. Never overwrites populated fields. Never touches
   `UserMedia`. Never re-runs people sync.

Read paths:

- `formatMediaItem` / `formatUserMedia` — output shape used by every
  consumer (lib + Nest/Wishlist pages + `top-by-year`). Includes
  legacy-compatible aliases (`poster`, `imdbRating`, `type`, `plot`)
  alongside TMDB-named fields.

## Cache TTL policy

> ⚠️ **TMDb API ToU §1.C — hard 6-month cap.** TMDb forbids caching any
> of their data for longer than 6 months. Every cached TMDb-derived field
> must have an upper-bound refresh path within 180 days. TTLs below stay
> well under this limit.

| Entity / field | Refresh trigger | TTL |
|---|---|---|
| `MediaItem` (core fields) | Daily TMDb `/changes` polling via `scripts/refresh-from-changes.ts` (Railway cron 03:00 UTC, calls `refreshMediaItem` for each modified id intersected with our catalog). Bulk catch-up via `scripts/refresh-stale-rows.ts` after first deploy + occasional ~quarterly deep-clean (`--older-than=90`). See `docs/plans/STALE_REFRESH_VIA_TMDB_CHANGES.md`. | **daily** (delta) / **on-demand** (bulk) |
| `MediaItem.tmdbDeletedAt` | Set by `refreshMediaItem` on TMDb 404 (title removed/merged upstream). Cleared (set back to `null`) by the same helper on any successful 200 — symmetric auto-undelete handles TMDb restores. Discovery surfaces filter `IS NULL`; user libraries preserve the row. | n/a (event-driven, not TTL) |
| `MediaItem.postersJson` | Lazy refresh on read in `lib/media-item-service.ts → getPostersForMediaItem` (`POSTERS_TTL_MS`) | **150 days** |
| `MediaItem.backdropsJson` | Lazy refresh on read in `lib/media-item-service.ts → getBackdropsForMediaItem` (`BACKDROPS_TTL_MS`) | **150 days** |
| `MediaItem.watchProvidersJson` | Lazy refresh on read in `lib/media-item-service.ts → getWatchProvidersForMediaItem` (`WATCH_PROVIDERS_TTL_MS`). Short TTL because streaming licenses churn weekly. | **7 days** |
| `MediaItem.recommendationsJson` | Lazy refresh on read in `lib/media-item-service.ts → getRecommendationsForMediaItem` (`RECOMMENDATIONS_TTL_MS`). Filled on the first "More like this" open, never at ingest. | **30 days** |
| `MediaItem.collectionJson` | Rewritten from the `/movie/{id}` payload together with the core fields (`getOrCreateMediaItem` insert, `refreshMediaItem`). | n/a (follows the core fields) |
| `Person.detailsSyncedAt` | Lazy refresh on read in `app/api/people/[id]` via `lib/person-cache.ts → isDetailsStale` | **90 days** |
| `Person.creditsSyncedAt` | Lazy refresh on read in `app/api/people/[id]` via `lib/person-cache.ts → isCreditsStale`. Two-tier by popularity: hot (popularity ≥ 5) vs. cold. | **30 d hot / 90 d cold** |
| `Person.tmdbDeletedAt` | Set by `refreshPersonCache` on TMDb 404 (person removed / merged upstream). Cleared back to `null` by the same helper on any successful 200 — symmetric auto-undelete handles TMDb restores. Discovery surfaces filter `IS NULL`. | n/a (event-driven, not TTL) |
| `TopMovieRanking` | Manual rebuild via offline backfill pipeline (per `(year, sort)` `DELETE+INSERT` in transaction). Runtime endpoints never write. | n/a (manual rebuild) |
| `MovieCollection` | Lazy refresh on read via `lib/movie-collection-service.ts → getCollectionWithRefresh` (`COLLECTION_TTL_MS`); the callers are listed under `MovieCollection` above. TMDb 404 sets `tmdbDeletedAt`, a later 200 clears it. | **30 days** |
| `TmdbSearchCache` | `expiresAt` set per outcome at write time (`CACHE_TTL_*`); an expired row is a miss and is searched again. | **14 / 30 / 90 days** |

TTL constants live with their owners — don't hardcode durations elsewhere:
- `lib/person-cache.ts` — `DETAILS_TTL_MS`, `CREDITS_TTL_HOT_MS`, `CREDITS_TTL_COLD_MS`
- `lib/media-item-service.ts` — `POSTERS_TTL_MS`, `BACKDROPS_TTL_MS`, `RECOMMENDATIONS_TTL_MS`, `WATCH_PROVIDERS_TTL_MS`, `CACHE_TTL_*` (search cache)
- `lib/movie-collection-service.ts` - `COLLECTION_TTL_MS`

## Cache refresh philosophy

- `MediaItem` **core fields** (title, overview, credits, dates) refresh
  occurs via explicit enrichment scripts and `refreshMediaItem`. Read
  paths don't auto-refresh these — see #3 in `docs/FUTURE_IMPROVEMENTS.md`.
- `MediaItem.postersJson` is a **read-path-refreshed exception**: refreshes
  lazily once past `POSTERS_TTL_MS` (150 days) to stay under TMDb's
  6-month cap.
- `MediaItem.watchProvidersJson` is **also read-path-refreshed** with a
  much shorter `WATCH_PROVIDERS_TTL_MS` (7 days) because streaming
  availability churns weekly — backfilling is intentionally avoided
  since data would expire before being widely useful.
- `MediaItem.recommendationsJson` is **also read-path-refreshed**
  (`RECOMMENDATIONS_TTL_MS`, 30 days) and is filled only when someone
  first opens "More like this" for the title: only a small part of the
  catalog is ever opened, so it is not fetched at ingest.
- `Person.detailsSyncedAt` refresh window: **90 days**.
- `Person.creditsSyncedAt` refresh window: **30 days (hot)** /
  **90 days (cold)**, split by `Person.popularity ≥ 5`.
- Cache refresh is **pull-based** — read-triggered for `postersJson`,
  `backdropsJson`, `recommendationsJson`, `watchProvidersJson`,
  `MovieCollection` and `Person.*`; script-triggered for `MediaItem`
  core fields.

The aged-but-present pattern in `app/api/people/[id]` is a deliberate
exception: it serves cached data and triggers an out-of-band background
refresh — never a synchronous TMDB hit on an otherwise valid cache.

## MediaItem immutability rule

- `MediaItem` rows are **immutable after creation** except via:
  - `enrichExistingMediaItem` — only fills NULL fields from a fixed
    whitelist (script-driven core enrichment).
  - `refreshMediaItem` — full re-fetch from TMDb, overwrites everything
    except `title`. On TMDb 404 sets `tmdbDeletedAt = now()` instead
    of writing fresh fields (soft-delete). Every successful (200)
    write also sets `tmdbDeletedAt: null` in the UPDATE payload —
    symmetric auto-undelete (Amendment 2 in
    `docs/plans/STALE_REFRESH_OPEN_QUESTIONS_RESOLVED.md`).
  - `getPostersForMediaItem` — writes `postersJson` + `postersSyncedAt`
    on cache miss or past-TTL stale read; and `postersJson` alone when it
    adds the posters' fingerprints (`hash`, `rgb` -
    `lib/poster-fingerprint.ts`), on the first picker open of a title or
    for posters whose thumbnail could not be read before. The picker hides
    re-uploads of one poster by them (`lib/poster-dedupe.ts`).
  - `getBackdropsForMediaItem` — the same for `backdropsJson` +
    `backdropsSyncedAt`: the title's frames (backdrops without a language,
    fingerprinted from w300 thumbnails), on the first leaf through them
    behind the details pane.
  - `getRecommendationsForMediaItem` - writes `recommendationsJson` +
    `recommendationsSyncedAt` on cache miss or past-TTL stale read (see
    "Recommendations cache" under `MediaItem`).
  - `getWatchProvidersForMediaItem` — writes `watchProvidersJson` +
    `watchProvidersSyncedAt` on cache miss or past-TTL stale read.
- `Person` and `PersonCredit` rows are mutable **only** via cache
  synchronization logic (`refreshPersonCache`,
  `syncPeopleCreditsForMediaItem`). `refreshPersonCache` additionally
  owns `Person.tmdbDeletedAt`: sets it on TMDb 404 (soft-delete) and
  clears it on every successful 200 (symmetric undelete).

Do not introduce ad-hoc `prisma.mediaItem.update(...)` calls outside
these owners.

### Soft-delete behaviour

`MediaItem` rows are **never hard-deleted** — would CASCADE through
`UserMedia` and silently strip titles from user libraries. When TMDb
removes a title (cleanup, merge into canonical, takedown), our
pipeline marks `tmdbDeletedAt` instead. The row stays in the DB; FKs
stay intact; user-library reads continue to surface it; discovery
surfaces filter it out.

This preserves the **user-library immutability invariant**: once a
title is in a user's Nest or Wishlist, it stays there until the user
explicitly removes it — even if TMDb later removes the upstream
record. Read-side filter rules and the bulk-import undelete probe
live in `docs/agent-operations/CATALOG_MODEL.md → Soft-delete`.

## Write authority

Single canonical writer per entity. Routes and pages must not bypass
these owners:

| Entity | Owner |
|---|---|
| `MediaItem` | `lib/media-item-service.ts` (`getOrCreateMediaItem`, `enrichExistingMediaItem`, `refreshMediaItem` and the lazy cache loaders listed under "MediaItem immutability rule") |
| `Person` / `PersonCredit` | `lib/person-cache.ts` (`refreshPersonCache`) and `lib/media-item-service.ts → syncPeopleCreditsForMediaItem` |
| `TopMovieRanking` | `lib/ranking-service.ts → buildYearSnapshot` (offline backfill / refresh scripts only — runtime endpoints read but never write) |
| `MovieCollection` | `lib/movie-collection-service.ts → persistMovieCollection`, reached only through `getCollectionWithRefresh`. `hiddenReason` is set by hand in SQL; no code writes it |
| `TmdbSearchCache` | `lib/media-item-service.ts` (`setMovieSearchCache` upserts; `getMovieSearchCache` deletes an expired row it reads) |
| `UserMedia` | `app/api/movies/*` (POST creates; PATCH/DELETE on `[id]`) |
| `UserMovieCollection` | `PATCH /api/collections/[id]/poster-override` (upsert for a path, `deleteMany` for `null`) |
| `Account` (OAuth links) | NextAuth Prisma adapter, the Google `signIn` callback in `lib/auth.ts`, and `lib/auth/google-pending.ts → linkPendingGoogleAccount` |
| `User` | Sign-in: the adapter's `createUser` and the Google `signIn` callback in `lib/auth.ts`, and `lib/auth/email-signin.ts`. Settings: `PATCH /api/account/nickname`, `PATCH /api/account/region`. Deletion: `POST /api/account/delete` |
| `EmailSignIn` | `lib/auth/email-signin.ts` |
| `UserSession` | `lib/auth/sessions.ts` |
| `RateLimitCounter` | `lib/rate-limit-postgres.ts`, raw SQL only (never the Prisma model) |

Layering rule that drops out of this table:

- Service layer (`lib/*`) writes shared catalog
  (`MediaItem`/`Person`/`PersonCredit`/`MovieCollection`/`TmdbSearchCache`).
- API routes write user-owned edges (`UserMedia`, `UserMovieCollection`).
  `Account` rows are written by the auth layer (see the table above).
- Pages and client components are read-only with respect to Prisma
  — pages use `findMany`/`findUnique`; client components call APIs.

New write paths require an explicit decision to make this list grow.

## Important migrations

| Migration | What it does |
|---|---|
| `20260425202333_init` | PostgreSQL initial schema after the SQLite cutover |
| `20260426155650_add_person_model` | Adds `Person` |
| `20260426163049_add_person_credit_model` | Adds `PersonCredit` |
| `20260426235441_add_person_credit_vote_average` | Adds `voteAverage` to `PersonCredit` |
| `20260427175521_media_item_tmdbid_mediatype_unique` | **Breaking**: drops `tmdbId` global unique, adds composite `(tmdbId, mediaType)` unique. All write code uses `where: { tmdbId_mediaType: { ... } }` |
| `20260429120202_add_top_movie_ranking` | Adds `TopMovieRanking` table with composite unique on `(year, sort, rank)` and `(year, sort, tmdbId, mediaType)`, plus index on `(tmdbId, mediaType)`. Soft reference to `MediaItem` (no FK) |
| `20260430223915_widen_top_movie_ranking_unique_with_mediatype` | Widens `(year, sort, rank)` unique to `(year, sort, rank, mediaType)`. Required for TV rankings to coexist with movie rankings at the same numeric `year` (e.g., movie year 1990 + TV decade 1990s). Existing rows preserved — the new constraint is a strict superset |
| `20260504174132_add_tmdb_search_cache` | Adds `TmdbSearchCache`: unique `cacheKey`, indexes on `(mediaType, normalizedTitle, year)` and `expiresAt`. Additive |
| `20260509192903_local_search_index` | Raw SQL that `schema.prisma` does not show: enables `pg_trgm` and `unaccent`, creates `immutable_unaccent()` and the GIN index `media_item_title_search_idx` on `MediaItem` (see "Required Postgres extensions") |
| `20260523124554_add_movie_collections` | Adds `MovieCollection` (primary key = TMDb collection id, no other index) and `MediaItem.collectionJson`. Additive |
| `20260523222636_add_franchises_perf_baseline` | Adds `MovieCollection.weightedRating` and, in raw SQL not shown in `schema.prisma`, the expression index `MediaItem_collectionJson_id_idx` on `("collectionJson"->>'id')` |
| `20260524182034_add_franchise_poster_picker` | Adds `MovieCollection.postersJson` and `UserMovieCollection`: unique `(userId, collectionId)`, index on `userId`, foreign keys to `User` and `MovieCollection`, both `ON DELETE CASCADE`. Additive |
| `20260721173415_add_media_item_recommendations_cache` | Adds `MediaItem.recommendationsJson` and `recommendationsSyncedAt` (both nullable). Additive |
| `20261122200000_mark_existing_users_email_verified` | **Data only.** Sets `User.emailVerified` for every row that had none — accounts that existed before email confirmation are treated as confirmed |
| `20261122210000_add_email_sign_in` | Adds `EmailSignIn` (pending passwordless sign-in: hashed code + hashed link token + try counters). Additive; touches no existing table |
| `20261123120000_drop_passwords` | **Destructive, one-way.** Drops `User.password` and the `PasswordReset` table (see "Passwords removed from the database") |
| `20261123130000_drop_account_tokens` | **Destructive, one-way.** Drops the nine OAuth token columns of `Account`; the Google link itself (`provider`, `providerAccountId`) stays |
| `20261201160000_add_movie_collection_hidden_reason` | Adds `MovieCollection.hiddenReason` (nullable text): a franchise the owner keeps off every franchise surface - a compilation, not a series (see the schema comment). Additive. |
| `20261126190000_add_user_sessions` | Adds `UserSession` (registry of browser sessions): the table, its foreign key to `User` (cascade) and two indexes. Additive; touches no existing table. **Must be applied before the code that reads the table runs** (see `UserSession` above) |
| `20261205120000_add_rate_limit_counters` | Adds `RateLimitCounter` (counters of the request limits, `lib/rate-limit-postgres.ts`): the table, its primary key and one index. Additive; touches no existing table and no row. **Wherever `RATE_LIMIT_STORE=postgres` is set it must be applied before the code starts**: without the table every limited request is refused with 503 (and the log says so) |

## Operational notes

- `BigInt` columns (`budget`, `revenue`) are converted to `Number` in JSON
  responses — real-world values are well below `Number.MAX_SAFE_INTEGER`,
  so the cast is safe.
- `prisma generate` runs in `postinstall`.
- Migrations are applied by `npm run db:migrate` (`prisma migrate
  deploy`) and by nothing else - not by `npm run build`, not by
  `npm start`. (Until 2026-11-24 the build began with it.)
- `docker-compose.yml` provides a local Postgres instance for dev.

## Catalog safety reference

Shared catalog mutation rules are defined in:

`docs/agent-operations/CATALOG_MODEL.md`

Agents must consult this file before modifying `MediaItem` logic.
