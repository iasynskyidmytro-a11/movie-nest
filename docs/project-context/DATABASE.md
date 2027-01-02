# Database

> **Source of truth: `prisma/schema.prisma`** - fields, types, indexes,
> relations, and a comment on every model and every field that is not
> obvious. This document holds what the schema cannot say: what the data
> means, who owns it and who may write it, what is deleted and what comes
> back, how long a cached value may live, and how the schema is changed
> safely.

## Provider and migrations

- **PostgreSQL** through Prisma 6. Two URLs: `DATABASE_URL` (runtime,
  possibly pooled) and `DIRECT_URL` (used by `prisma migrate` to bypass
  pgbouncer-style poolers; the schema requires it for every Prisma CLI
  command).
- Migrations are applied by `npm run db:migrate` (`prisma migrate
  deploy`) and by nothing else - not by `npm run build`, not by
  `npm start`. `prisma generate` runs in `postinstall`.
- A statement of the web app has 8 seconds, then PostgreSQL cancels it;
  migrations and scripts have no limit. A new query or bulk change of the app
  has to stay well below that on a large library. Why, and what it does not
  cover: `docs/ARCHITECTURE_DECISIONS.md`, "Statements of the web app have a
  time limit".

### Local database

`docker-compose.yml` (`npm run db:start`) starts a PostgreSQL that is
reachable from this computer only; its password is in the git-ignored
`.env`. Password, network exposure, backup and restore:
`internal/docs/project-context/DATABASE_LOCAL.md`.

## Required Postgres extensions

Migration `20260509192903_local_search_index` enables two contrib
extensions. The DB-first `/api/search` path (`lib/media-search.ts`) uses
both, the people search (`lib/people-search.ts`) the second:

| Extension | Used for |
|---|---|
| `pg_trgm` | Trigram similarity matching + `<%` (word_similarity) operator + GIN-trigram index `media_item_title_search_idx` |
| `unaccent` | Diacritics-insensitive matching ("Léon" ↔ "Leon"), wrapped in `immutable_unaccent()` so it can appear in the index expression and, through `person_search_key()`, in that of the column `Person.searchName` |

Both ship in standard Postgres `contrib`. **Pre-deploy check:** confirm
the chosen Postgres provider exposes them. Verified-compatible: Railway
managed Postgres, Supabase, Neon, Render Postgres, the official
`postgres:16` Docker image. A restricted managed offering (e.g. AWS RDS
without `rds_superuser`) may need a support ticket. If a fresh migration
fails on `CREATE EXTENSION` ("permission denied to create extension",
"extension not available"), the fix is on the provider's side, not a
schema change.

### Objects that `schema.prisma` does not show

Created by raw SQL in migrations; a schema diff does not list them:

- the extensions `pg_trgm` and `unaccent`, and the function
  `immutable_unaccent()`. **A function that an index expression uses names
  the schema of everything it calls** (`public.unaccent`): PostgreSQL
  evaluates the expression with an empty `search_path` in the automatic
  ANALYZE and in `pg_restore`, and from version 17 on with a restricted one
  in a manual ANALYZE, REINDEX and CREATE INDEX too. Without the schema the
  table gets no statistics and a restore loses the index
  (`__tests__/postgres/search-postgres.test.ts`);
- the function `person_search_key()` and the expression of
  `Person.searchName`, which PostgreSQL computes with it
  (`GENERATED ALWAYS AS ... STORED`; migration
  `20261225120000_person_search_name`). The schema shows the column alone,
  with `@default(dbgenerated())`;
- `media_item_title_search_idx` - GIN trigram index over
  `lower(immutable_unaccent("title")) || ' ' ||
  lower(coalesce(immutable_unaccent("originalTitle"), ''))`, for the
  DB-first search;
- `MediaItem_collectionJson_id_idx` - expression index on
  `("collectionJson"->>'id')` (migration
  `20260523222636_add_franchises_perf_baseline`). The current
  `/franchises` query (`lib/franchises-service.ts`) joins on the parts'
  `tmdbId` instead; the collection backfill script reads the distinct
  ids through that expression.

## User-owned vs shared/global data

| Type | Tables | Visible to |
|---|---|---|
| User-owned | `User`, `Account`, `UserSession`, `UserMedia`, `UserMovieCollection` | Only that user |
| Auth scratch | `EmailSignIn` | Nobody - short-lived, keyed by mailbox, holds only hashes |
| Request-limit counters | `RateLimitCounter` | Nobody - keyed by an HMAC; no IP address, email address or user id is stored as it is |
| Monitoring | `MonitoringCounter`, `Incident` | The operator, by `npm run monitoring` - no account, address or title is stored in them |
| Shared/global | `MediaItem`, `Person`, `PersonCredit`, `TopMovieRanking`, `MovieCollection`, `TmdbSearchCache` | Every user |

- **Shared catalog tables never store per-user state.** Two users adding
  the same film share one `MediaItem` row: TMDb is asked once and the
  metadata is the same for everybody. Code that "personalizes"
  `MediaItem` is a regression of this model.
- **User-owned tables never store catalog metadata.**
- **Deleting a user** removes their `Account`, `UserSession`, `UserMedia`
  and `UserMovieCollection` rows (each has `onDelete: Cascade` to
  `User`), and nothing of the shared tables. The deletion is a hard
  delete and final.

## Identity

- **A title is `(tmdbId, mediaType)`**, never `tmdbId` alone: a movie and
  a series can share an integer id. `MediaItem` has the composite unique
  key, and every write uses `where: { tmdbId_mediaType: { ... } }`.
  Outside the server a title is named `tmdb-{mediaType}-{tmdbId}`
  (`lib/library-id.ts`).
- **A library row is `(userId, mediaItemId)`** - one `UserMedia` per user
  and title.
- **A person is `tmdbPersonId`; a credit is `tmdbCreditId`** (unique
  across TMDb).
- **Soft references - a TMDb id, no foreign key**, joined at read time:
  `PersonCredit.mediaId` (it can name a title that is not in `MediaItem`
  yet; `attachLibraryStatus` in `app/api/people/[id]/route.ts` joins it
  to `MediaItem.tmdbId`), `TopMovieRanking.(tmdbId, mediaType)`,
  `MediaItem.collectionJson.id` → `MovieCollection.id`, and
  `MovieCollection.partsJson[].tmdbId` → `MediaItem`.

The uniqueness constraints are hard invariants:
`AI_DEVELOPMENT_GUIDELINES.md`, "Hard invariants".

## Write authority

Single canonical writer per entity. Routes and pages must not bypass
these owners:

| Entity | Owner |
|---|---|
| `MediaItem` | `lib/media-item-service.ts` (`getOrCreateMediaItem`, `enrichExistingMediaItem`, `refreshMediaItem`, `storeListedRating` and the lazy cache loaders listed under "Shared catalog mutation rules") |
| `Person` / `PersonCredit` | `lib/person-cache.ts` (`refreshPersonCache`) and `lib/media-item-service.ts → syncPeopleCreditsForMediaItem`. Beside them `getOrCreateMediaItem` sets the mark `adult` on stored works, and `POST /api/people/import` writes `Person` ("Shared catalog mutation rules") |
| `TopMovieRanking` | `lib/ranking-service.ts → buildYearSnapshot` (offline backfill / refresh scripts only - runtime endpoints read but never write) |
| `MovieCollection` | `lib/movie-collection-service.ts → persistMovieCollection`, reached only through `getCollectionWithRefresh`; `expireCollection` in the same file moves the date that the TTL counts from, and nothing else. `hiddenReason` is set by hand in SQL; no code writes it |
| `TmdbSearchCache` | `lib/media-item-service.ts` (`setMovieSearchCache` upserts; `getMovieSearchCache` deletes an expired row it reads) |
| `UserMedia` | `app/api/movies/*` (POST creates; PATCH/DELETE on `[id]`) |
| `UserMovieCollection` | `PATCH /api/collections/[id]/poster-override` (upsert for a path, `deleteMany` for `null`) |
| `Account` (OAuth links) | NextAuth Prisma adapter, the Google `signIn` callback in `lib/auth.ts`, and `lib/auth/google-pending.ts → linkPendingGoogleAccount` |
| `User` | Sign-in: the adapter's `createUser` and the Google `signIn` callback in `lib/auth.ts`, and `lib/auth/email-signin.ts`. Settings: `PATCH /api/account/nickname`, `PATCH /api/account/region`. Deletion: `POST /api/account/delete` |
| `EmailSignIn` | `lib/auth/email-signin.ts` |
| `UserSession` | `lib/auth/sessions.ts` |
| `RateLimitCounter` | `lib/rate-limit-postgres.ts`, raw SQL only (never the Prisma model) |
| `MonitoringCounter`, `Incident` | `lib/monitoring/store.ts`, raw SQL only |

Layering rule that drops out of this table:

- Service layer (`lib/*`) writes shared catalog
  (`MediaItem`/`Person`/`PersonCredit`/`MovieCollection`/`TmdbSearchCache`).
- API routes write user-owned edges (`UserMedia`, `UserMovieCollection`).
  `Account` rows are written by the auth layer (see the table above).
- Pages and client components are read-only with respect to Prisma:
  pages use `findMany`/`findUnique`; client components call APIs.

New write paths require an explicit decision to make this list grow.

### `UserMedia` mutation boundary

- A `UserMedia` row is created in exactly two places: `POST /api/movies`
  (one title) and `POST /api/movies/bulk-import` (many). Opening a title
  (`GET /api/media/...`) may create the `MediaItem`, never a `UserMedia`.
- `PATCH /api/movies/[id]` changes an existing row; it never creates one.
- `DELETE /api/movies/[id]` removes the `UserMedia` row only - a hard
  delete of that one row. It never deletes `MediaItem`, `Person` or
  `PersonCredit`.

### Shared catalog mutation rules

Routes never construct, update or delete a `MediaItem`, a `Person` or a
`PersonCredit` themselves; they call the service-layer helpers.

**Details are written only under the id they were asked for.** Before the
details of a title, a franchise or a person are written, their id and name
are checked (`lib/tmdb-answer.ts`; `isTVDetails` for a title, together
with its media type). Details of another id or without a name are not
written: the stored row and its dates stay as they are. The filmography of
a person is an answer of its own and is checked by its own id
(`assertFilmographyIsFor`), also before it is only shown: who is hidden
follows from it ("Adult content"). One about somebody else, or without an id,
is a failure of TMDb and no sign that the person was deleted. The list of a
title's videos is checked for its id and its entries (`readTrailer`), and a
person in the credits of a title who has no name there is left out. No other
answer is compared with what was asked for before it is written, except the
images (below).

**An answer that does not tell never takes the place of what is stored.**
It holds for the lists of images, the parts of a franchise, the main poster
and the backdrop of a title or a franchise, the rating with its number of
votes (`lib/tmdb-answer.ts`), the budget and the revenue of a film, the recommendations and "where to watch" of a
title, and the mark `adult` ("Adult content"):

- "None" is an answer and is stored: an empty list, "where to watch" without a
  region, `null` for one image, a rating of 0 with 0 votes, a budget or a revenue of 0,
  an empty date for a part of a franchise.
- A list that is missing, or in which a single entry cannot be read, does not
  tell - the other entries would pass for the whole list. An image needs its
  file; a part of a franchise its id, name, date (a day that exists, as
  `YYYY-MM-DD`, or empty), poster (or `null`), rating and votes. A date that
  is missing or `null` is not an empty one.
- Of the recommendations and "where to watch" only the whole is checked: that
  the list, or the object with the regions, is there. A recommendation that
  cannot be read is left out of the list.
- A field that is missing or malformed does not tell either. The rating, 0 to
  10, and the votes, a whole number from 0, are read together or not at all.
- What is stored then stays with its date and is served to the reader, also
  when the whole answer is about something else or is not JSON; TMDb is asked
  again at the next read, for a field of a title at its next refresh.
  An empty list that was read counts as stored; a list that was never read
  (`NULL`) is a failure, 502.

`MediaItem` rows are **immutable after creation** except via:

- `enrichExistingMediaItem` - only fills NULL fields from a fixed
  whitelist (`revenue`, `budget`, `runtime`, `tmdbRating`,
  `tmdbVoteCount`, the trailer block); the rating and the votes only
  together, when both are NULL and the answer tells both. The mark `adult`
  is no field to fill: it follows the answer in both directions. Never
  overwrites another populated field, never touches `UserMedia`, never re-runs the people
  sync, never moves `tmdbSyncedAt`.
- `refreshMediaItem` - full re-fetch from TMDb, overwrites everything
  except `title`. On a TMDb 404 it sets `tmdbDeletedAt` instead of
  writing fresh fields; every successful write sets `tmdbDeletedAt: null`.
  The videos, the posters, the two main images, the votes, the budget, the revenue and
  the mark `adult` may be unreadable without failing the refresh: what is stored of
  them stays, with the date that covers it ("Cache TTL policy").
- `storeListedRating` - overwrites `tmdbRating` and `tmdbVoteCount`, always
  both, with the numbers of a TMDb list; called by the ranking scripts alone
  ("`TopMovieRanking`", "The titles that the tops need"). Touches nothing else and never moves `tmdbSyncedAt`.
- `getPostersForMediaItem` / `getBackdropsForMediaItem` - write
  `postersJson` / `backdropsJson` and their `...SyncedAt` on a cache miss
  or a read past the TTL, and the list alone when they add fingerprints
  (`hash`, `rgb` - `lib/poster-fingerprint.ts`) by which the picker hides
  re-uploads of one image (`lib/poster-dedupe.ts`).
- `getRecommendationsForMediaItem`, `getWatchProvidersForMediaItem` -
  write their JSON cache and its `...SyncedAt` on a cache miss or a read
  past the TTL.

The app changes `Person` and `PersonCredit` rows **only** via cache
synchronization (`refreshPersonCache`, `syncPeopleCreditsForMediaItem`), with two
exceptions:

- `getOrCreateMediaItem` sets the mark `adult` on the stored works on a title
  that it refuses;
- `POST /api/people/import` creates a `Person`. On a soft-deleted row it clears
  `tmdbDeletedAt` and writes the mark `adult` when TMDb tells it; for a flagged
  person it also empties `creditsSyncedAt`.

`getOrCreateMediaItem` is the only way a `MediaItem` comes to exist: on a
miss it fetches the details and the videos from TMDb, normalizes them
(`mediaItemFromMovieDetails` / `mediaItemFromTVDetails`), inserts, and
then syncs `Person` / `PersonCredit` best-effort. For an adult title it
throws `AdultTitleError` and creates nothing. Requests for one new
title at the same moment all get the row that the first of them wrote:
the insert is `createManyAndReturn` with `skipDuplicates` (`ON CONFLICT DO
NOTHING`). A Prisma `upsert` with an empty `update` does not give that: it
is a SELECT and then an INSERT, and all but one of the requests can fail
with a unique violation.

## Soft-delete

`MediaItem`, `Person` and `MovieCollection` rows are **never
hard-deleted** by code. A hard delete of a `MediaItem` would CASCADE
through `UserMedia` and silently strip titles from user libraries; of a
`Person`, through `PersonCredit` and lose filmography rows. When TMDb
answers 404 for a row we hold (removed, merged into another, taken
down), the refresh helper sets `tmdbDeletedAt` and keeps the row.

- **Symmetric auto-undelete.** Every successful refresh (a 200 from
  TMDb) writes `tmdbDeletedAt: null` in the same update, whatever the
  state before. Never write a refresh that omits it.
- **The 404 is recognized by type**: `err instanceof TmdbHttpError &&
  err.status === 404` (`lib/tmdb.ts`), never by matching the message.
- **User-library immutability.** Once a title is in a user's Nest or
  Wishlist, its `UserMedia` row stays until the user removes it, also when
  TMDb removes the upstream record. The title stays on the page as well,
  except while it is hidden as adult content ("Adult content").

Read-side rules for `MediaItem.tmdbDeletedAt`:

- **Discovery surfaces** (search, top rankings, people filmography,
  trending, recommendations, franchise parts) MUST filter
  `"tmdbDeletedAt" IS NULL` - there a soft-deleted row would be a
  dead-end click.
- **User-library surfaces** (`/nest`, `/wishlist`, the details of an
  owned row) MUST NOT filter - the row stays visible to its owners. No
  badge or banner is shown: soft-delete is internal.
- **The bulk-import resolver** searches WITHOUT the filter; when it hits
  a soft-deleted match it asks TMDb: 200 → the row is undeleted and
  returned, 404 → it falls through to a fresh search.

Read-side rules for `Person.tmdbDeletedAt`:

- **Discovery surfaces** (`/people/search`, `/people/top`) MUST filter.
- **Cast and crew of a title** (`fetchPeopleForMedia`) filter via
  the relation predicate `person: { tmdbDeletedAt: null }` - a click on a
  soft-deleted credit would land on a 404 page.
- **`/people/[id]`** answers 404 for a soft-deleted person AND starts a
  best-effort `refreshPersonCache`, so a person TMDb restores comes back
  on the next request.
- **`/people/import`** treats a soft-deleted row as a cache miss: it
  fetches again, and the upsert clears the mark.
- There is no periodic catch-up for people: recovery is on access only.
  For `MediaItem` the refresh scripts under "Cache TTL policy" are the
  catch-up.

`MovieCollection.tmdbDeletedAt` follows the same model (set on a 404 for
a cached collection, cleared by the next successful fetch); its readers
are under "`MovieCollection`" below.

## Adult content

What TMDb marks with `adult` is not taken into the catalogue, and a row that
gets the mark later is hidden, not deleted. The filter is always on; there is
no setting for it. The rule is written in `lib/adult-content.ts`, and most reads of
titles, people or parts of a franchise take their condition from there. Some write
the same condition themselves, and a change of the rule has to reach them too: the
local search (`lib/media-search.ts`), the tops (`lib/ranking-service.ts`: the vote
levels of the years, the places for the people leaderboard, the year that opens by
itself, the tops without a snapshot), the top people (`lib/people-leaderboard.ts`, both queries), the filmography
on the page of a person (`app/api/people/[id]/route.ts`), the marks of a library and
its three bulk changes (`app/api/movies/route.ts`, `move/bulk`, `watchlist` and
`watchlist/sync` beside it) and the checks of a single title (`getOrCreateMediaItem`,
`isTitleHidden`).

| Column | Says |
|---|---|
| `MediaItem.adult` | TMDb's mark of the title. It is not an age rating, and TMDb's other mark, `softcore`, is not read |
| `Person.adult` | TMDb's flag of the person. Alone it hides nobody |
| `PersonCredit.adult` | The mark of the title of the work, as the filmography gives it. It counts only while that title has no `MediaItem` row; with one the row decides, and the two are not kept equal |

**The mark in an answer.** Only `true` and `false` are marks. An answer without
the field leaves what is stored; a new row then gets `false`, as an unknown mark
is no ground for hiding, and a title is logged and does not count as read in
full.

**What is hidden:**

- **A title** with the mark: on every surface, the library included - unlike a
  title that TMDb has deleted. The rows of users stay with their dates, marks and
  chosen pictures; they can be neither read nor changed through the API until the
  title is shown again.
- **A person** who is flagged and has no ordinary work: TMDb flags people who play
  in ordinary films too (`ARCHITECTURE_DECISIONS.md`, "A person is not hidden by
  TMDb's flag alone"). Every work on an adult title is left out of a filmography,
  whoever the person is.
- **A part of a franchise** whose title is adult or deleted on TMDb
  (`tmdbDeletedAt`). A part without a row is visible, and released and announced
  parts count alike. This one rule counts everywhere: the list and the page of a
  franchise, the counts of Nest and Wishlist, the rating and the number of votes.
  The stored mark counts there also when TMDb's answer about the franchise says
  otherwise.

**The ways in:**

- `getOrCreateMediaItem` refuses an adult title. It creates no row, no person and
  no franchise, and sets the mark on the stored works on it, which have no row
  that could hide them.
- A title without a row can still be asked for its posters, backdrops,
  recommendations and "where to watch": `isTitleHidden` asks TMDb for the mark
  first, and no row is written.
- A list of TMDb (search, trends, recommendations, `/discover`) loses its marked
  entries before it is stored or shown. In a search and in `/discover` the mark in
  the answer hides a title although its row is not marked yet. A title that the
  catalogue hides stays out of them until its row is refreshed, also when the answer
  has no mark or says `false`. The answer changes no row: the stored marks follow
  the refresh of the title or of the person.
- `syncPeopleCreditsForMediaItem` writes nobody for an adult title.
- `/people/import` needs an ordinary work of a flagged person. It leaves
  `creditsSyncedAt` empty for one, as it stores no works: with a fresh date the
  person would be hidden until it is stale.

**When a mark changes:**

- `refreshMediaItem` and `enrichExistingMediaItem` write it in both directions, and
  a title that becomes hidden is logged. When a title stops or starts being a
  visible part, by the mark or by `tmdbDeletedAt`, its franchise is asked from TMDb
  at once: the stored parts hold no number of votes for the rating, and a part that
  was hidden may be missing among them. If that fails, a part that is hidden now is
  left out on reading, and the rating follows with the next refresh of the franchise.
  For a part that is visible again the franchise is made stale before it is asked
  (`expireCollection`), so the next `GET /api/collections/[id]` asks TMDb again and
  not only after 30 days. Until TMDb has answered in full, the stored parts are
  returned, as for any stale franchise, and this one can be missing.
- `refreshPersonCache` replaces all works of a person, so it must write a stored work
  again when it is marked now; a marked work that was not stored is left out. For the
  same reason `isRelevantCredit` must not look at the mark: it would delete what
  has to be hidden.
- A hidden person whose filmography is stale is refreshed before the answer, as a
  new ordinary work makes them visible. With a fresh one they stay hidden without a
  request to TMDb.
- No code deletes a title, a person or a franchise by a mark, and the refresh scripts
  take hidden rows like any other: that is how a mark is taken back.

## The catalog as a search corpus

`MediaItem` is also the read corpus of `/api/search`
(`lib/media-search.ts → searchWithFallback`): `pg_trgm` / `unaccent`
fuzzy matching over the GIN index, with TMDb `/search/multi` only when
the local hits drop below `SUFFICIENT_LOCAL_HITS`.

- Every row added to `MediaItem` (also by a script) is searchable at
  once - there is no separate search index to keep in step.
- `title` and `originalTitle` are the only searchable text columns. If
  the search has to grow, prefer extending the indexed expression in a
  new migration over building a parallel search store.
- Diacritics-insensitive matching is done in SQL through
  `immutable_unaccent()`, NOT through the JS helper
  `lib/search-normalization.ts`: that one filters lists that are already
  in the browser.

`Person` is searched in SQL too (`lib/people-search.ts`), by other rules:
any part of the name, no fuzzy matching. Case, accents, the kind of hyphen
or apostrophe and extra spaces make no difference, as in the JS helper;
letters such as ø and ł are found as o and l besides.

- The rules are the SQL function `person_search_key()`. The column
  `Person.searchName` holds the key of every name, and a query gets its key
  from the same function.
- **PostgreSQL keeps the column up to date** when a person is added or
  renamed; a write that names it is refused. It is internal: an API answer
  that carries a whole `Person` row leaves it out (`omit`).
- **Replacing the function does not compute the stored keys again.** A
  migration that changes the rules, or `immutable_unaccent()`, drops the
  column and adds it anew.
- There is no index. Computing the key was what took the time, and reading
  the stored keys of 340,000 people takes tens of milliseconds. A trigram
  index would not help a query of two letters.

## Cache TTL policy

> **TMDb API ToU §1.C - hard 6-month cap.** TMDb forbids caching any of
> their data for longer than 6 months. Every cached TMDb-derived field
> must have an upper-bound refresh path within 180 days.

| Entity / field | Refresh trigger | TTL |
|---|---|---|
| `MediaItem` (core fields) | `scripts/refresh-from-changes.ts` asks TMDb `/changes` and calls `refreshMediaItem` for each changed id that is in our catalog; `scripts/refresh-stale-rows.ts` is the bulk catch-up (`--older-than=DAYS`). Read paths do not refresh these fields. **Neither script is scheduled - no scheduler is wired; both are run by hand** | per run |
| `MediaItem.tmdbDeletedAt` | Set by `refreshMediaItem` on a TMDb 404, cleared by the same helper on any 200 | event-driven |
| `MediaItem.adult` | Follows the details in `refreshMediaItem` and `enrichExistingMediaItem` | follows the core fields |
| `MediaItem.postersJson` | Lazy refresh on read - `getPostersForMediaItem` (`POSTERS_TTL_MS`) | **150 days** |
| `MediaItem.backdropsJson` | Lazy refresh on read - `getBackdropsForMediaItem` (`BACKDROPS_TTL_MS`) | **150 days** |
| `MediaItem.watchProvidersJson` | Lazy refresh on read - `getWatchProvidersForMediaItem` (`WATCH_PROVIDERS_TTL_MS`). Short because streaming licences change weekly; for the same reason it is never backfilled | **7 days** |
| `MediaItem.recommendationsJson` | Lazy refresh on read - `getRecommendationsForMediaItem` (`RECOMMENDATIONS_TTL_MS`). Filled on the first "More like this" open, never at ingest: only a small part of the catalog is ever opened | **30 days** |
| `MediaItem.collectionJson` | Rewritten from the `/movie/{id}` payload together with the core fields (`getOrCreateMediaItem` insert, `refreshMediaItem`) | follows the core fields |
| `Person.detailsSyncedAt` | Lazy refresh on read in `app/api/people/[id]` via `lib/person-cache.ts → isDetailsStale` | **90 days** |
| `Person.creditsSyncedAt`, with `Person.adult` and `PersonCredit.adult` | Lazy refresh on read in `app/api/people/[id]` via `isCreditsStale`, for a hidden person in `/api/people/import` too. Two tiers: hot (TMDb popularity ≥ 5) and cold | **30 d hot / 90 d cold** |
| `Person.tmdbDeletedAt` | Set by `refreshPersonCache` on a TMDb 404, cleared by the same helper on any 200 | event-driven |
| `TopMovieRanking` | Rebuilt by the ranking scripts only (see "`TopMovieRanking`") | manual rebuild |
| `MovieCollection` | Lazy refresh on read - `getCollectionWithRefresh` (`COLLECTION_TTL_MS`) - and at once when a part becomes hidden or visible ("Adult content") | **30 days** |
| `TmdbSearchCache` | `expiresAt` set per outcome at write time (`CACHE_TTL_*`); an expired row is a miss and is searched again | **14 / 30 / 90 days** |
| `LANDING_IMAGES`, a setting of the server and not a table: paths copied out of the catalogue | By hand, with `scripts/landing-images.ts`, which names the day (`FEATURES.md`, "The images of the home page and the sign-in page") | **180 days** after the oldest of them was read |
| `GUIDE_IMAGES`, a setting of the server as well: paths that TMDB itself was asked for | By hand, with `scripts/guide-images.ts`, which names the days (`FEATURES.md`, "The images of the User Guide") | **150 days**, at the latest 180 |

- **`MediaItem.tmdbSyncedAt` says that the core fields and the trailer
  were read in full.** It moves only when both were read and written; an
  error, a timeout, a refused answer and a write of a part leave it - also
  an answer that does not tell the main poster, the backdrop, the votes, the budget or
  the revenue of a film, or the mark `adult`.
  The list of posters does not count: it has a date of its own. It is
  `NULL` for a title created while its videos, or one of those fields,
  could not be read; `refresh-stale-rows.ts` takes such rows first.
- **`MovieCollection.syncedAt`** is the date of the last full answer: a
  404 moves `tmdbDeletedAt` alone, and a soft-deleted franchise is asked
  for again 30 days after that date. It is the one date of the parts, the
  images and the rating, so the row is written from an answer in which all
  of them can be read, or not at all: while TMDb's images of a franchise
  are malformed, a new part does not show either. One thing moves these dates
  back, by up to 30 days, so that the next read asks TMDb: `expireCollection`,
  for a part that may be shown again ("Adult content").
- Refresh is **pull-based**: a value refreshed on read is refreshed only
  when somebody reads it; the core fields of `MediaItem` only when a
  script is run.
- **A stored value can outlive its TTL, including the 180-day limit.** The
  posters, the backdrops, the recommendations and "where to watch" of a title,
  and a franchise as a whole, are served without advancing their
  synchronization date while TMDb gives no usable answer - none at all or one
  that cannot be read (`API_FLOW.md`, "Catalog reads"). The trailer and the
  rating with the votes stay as they are when an answer cannot be read. The
  backdrops, "where to watch" and a franchise are served so also when a request
  limit does not let TMDb be asked (`API_FLOW.md`, "Asking TMDb").
- An aged but present `Person` is served from the cache while a
  background refresh runs - never a synchronous TMDb call on an
  otherwise valid cache. Refreshed before the answer are only a row whose
  details were never fetched (`detailsSyncedAt` null) and a hidden person
  whose filmography is stale ("Adult content").
- A TTL constant lives with its owner; do not hardcode a duration
  elsewhere (`AI_DEVELOPMENT_GUIDELINES.md` § 6).

## What the schema does not say, per table

The comments in `schema.prisma` are the description of each model. Here
is only what they leave out.

### `User` and `Account`

- `emailNormalized` is the **primary auth lookup** (lowercase, the domain
  in its ASCII form, Gmail dots and `+tag` stripped -
  `lib/utils.ts → normalizeEmail`); raw `email` is a fallback for rows
  from before normalization.
- `emailVerified` - when the address was proven to belong to the user.
  Set at creation: by the first sign-in with an emailed code / link, or
  by a first Google sign-in on an address Google hosts. A row where it
  is still empty gets it set the next time the address is proven.
- `nickname` is read into the session token by the `jwt` callback at
  sign-in; the settings form updates the token after a change. `image`
  is not used in the UI.
- `region` is set automatically: once per browser session the details
  pane derives a country from the browser's time zone and sends it to
  `PATCH /api/account/region`, the only caller of that route.
- There is no password column and no table of password resets: sign-in
  is passwordless.
- A user who has only ever signed in by emailed code has no `Account`
  row. A Google row is added the first time that Google account is used
  to sign in, and nothing removes it except deleting the user.

### `EmailSignIn`, `UserSession`, `RateLimitCounter`

- `EmailSignIn`: a code lives 10 minutes and takes 5 tries; 15 tries
  across re-sent codes within one hour. A row is removed by a successful
  sign-in, replaced by a newer request, or swept 24 h after expiry when
  another code is issued. No cron.
- `UserSession`: a session is good while `expiresAt > now` and
  `lastActiveAt >= now - 14 days`. A row past either limit is refused
  and left out of lists whether or not it has been cleaned up yet. There
  is no "revoked" flag and no history.
- `RateLimitCounter`: ended rows are deleted by the limiter's own timer,
  so only while an instance runs; an ended row is never used, whether or
  not it is still there. The counters are not worth a backup.

`UserSession` and `RateLimitCounter` must exist before the code that reads them
runs - see "Important migrations".

### `MonitoringCounter` and `Incident`

- `MonitoringCounter`: `value` is a running total of one process (`series`) and not
  what the period brought. To add up hours, take each row less the one before it of the
  same `name` and `series` (`HOURLY_INCREMENTS` in `lib/monitoring/store.ts`). The rows
  of a day are the exception: they are what the day brought, or a state at its beginning
  (`state.*`), and their `series` is all zeros. `state.active_users` is the number of
  different people with activity in the 24 hours before it was written, by the rows of
  `UserSession` that are left then: ended sessions are deleted and do not count. The rows with the
  period `total` have the id of an incident as `name`; their sum is how often it came.
- An hour older than 90 days is not left over by mistake: it is where the next value of a
  counter that has not moved is counted from. Do not delete such rows by their age alone.
  Do not delete younger ones by hand either: the last 80 days are worked out from them once
  more every day.
- `Incident`: `openKey` is the subsystem, the operation and the kind while it is open, and
  null when it is closed, so that only one can be open for the same thing.
- `variants` of an `Incident` is joined by raw SQL and never replaced as a whole: a stack
  keeps the time and the version of its earliest error, and its places only get better.
- The app works without either of them.
- How they are filled and when their rows are deleted: `docs/MONITORING.md`.

### `MediaItem`

- **`director`, `writer`, `actors`** are denormalized name lists stored
  as one string joined with ` * ` (`PEOPLE_NAME_SEPARATOR` in
  `lib/people-names.ts`; `joinPeopleNames` / `splitPeopleNames` are the
  only sanctioned writer / reader - never split these fields on a
  comma). TMDb person names legitimately contain commas
  (`"Meghan, Duchess of Sussex"`, `"Ray Parker, Jr."`); no TMDb name in
  the catalogue contains `*`. The clickable people of a title come from
  `PersonCredit` joins instead; both representations are kept consistent
  at write time.
- **Cap on cast** in `actors` and `PersonCredit`: top **10** by TMDb
  billing order (`MAX_CAST_PER_MEDIA`). A movie's `director` and
  `writer` carry every credit. A series' `director` stores **all** TMDb
  `created_by` entries (e.g. `"Taylor Sheridan * John Linson"`).
- **The trailer block is atomic** - `trailerSite`, `trailerKey`,
  `trailerType`, `trailerName`, `trailerOfficial`, `trailerPublishedAt`
  are set together or not at all. `refreshMediaItem` empties all six only
  on TMDb's word that the title has no trailer: a correct answer with an
  empty list, or with no usable video in it. An error, an answer about
  another title, or a list with even one malformed entry leaves them
  (`readTrailer` in `lib/tmdb.ts`).
- `runtime` is a string (`"120 min"`).
- **`budget`, `revenue`** are `BigInt`, converted to `Number` in JSON
  answers; real values are far below `Number.MAX_SAFE_INTEGER`.
- **`recommendationsJson`**: the list is stored only when
  the `MediaItem` row exists - for a title not in the catalog it is
  fetched and returned - and `refreshMediaItem` does not touch it.

### `UserMedia`

- `inWishList`: `true` ⇒ Wishlist, `false` ⇒ Nest. `inWatchList` is the
  "queued for (re)watch" flag, orthogonal to the two. `filePath` is
  reserved for local-file linking and not used.
- **`bucketEnteredAt`** is set on insert (`POST /api/movies`, the bulk
  import) and on every actual flip of `inWishList` - re-sends and poster
  / watchlist-only edits do NOT advance it. The undo of a move puts the
  previous date back instead of "now". The watchlist routes deliberately
  leave it untouched: a re-watch toggle is not a bucket entry.

### `PersonCredit`

- Cast vs crew is **implicit**: cast rows have `job = null` and
  `department = 'Acting'`; crew rows have `job` and/or `department` set.
  Both writers (`lib/media-item-service.ts`, `lib/person-cache.ts →
  buildCastRow`) agree on `'Acting'`; readers still accept a cast row
  without a department (`department === 'Acting' || character != null`).
- `isRelevantCredit` (`lib/person-cache.ts`) keeps only Director /
  Creator / Writer / Screenplay / Story for crew and drops Self
  appearances and talk-show noise from cast.
- `voteCount`, `episodeCount` are inputs of the Known For ranking
  (`components/people/known-for.ts → knownForScore`), filled on every
  re-sync and nullable by design: NULL is a neutral factor, never NaN.
  `episodeCount` exists for TV credits only.

### `TopMovieRanking`

Two kinds are stored here, by rating and by revenue (`StoredSort`,
`lib/ranking-rules.ts`), each by year or by decade. **No other kind may be
written**: the people leaderboard counts every row. The other tops are read from
`MediaItem` ("The titles that the tops need").

The same `year` means different things per media type - 1990 is a movie
release year AND the 1990s TV decade - so every read query names
`mediaType`.

- **Lifecycle.** Rebuilt only offline (`buildYearSnapshot`): one
  `(year, sort, mediaType)` is replaced by `DELETE` + `INSERT` in a
  transaction. The delete names `mediaType`, so a TV rebuild never wipes
  a movie snapshot of the same number. The candidates come from TMDb
  `/discover`. Who enters a top: `FEATURES.md` § 7.
- **Every rebuild checks its candidates anew**, a member of the previous snapshot or
  not (`docs/ARCHITECTURE_DECISIONS.md`, "A list of TMDb names candidates for a
  top, not its members"). By rating the votes and the release period are those of
  TMDb's list. By revenue the list carries no revenue: a film that the catalog does not
  hold is stored only when its details show a revenue and a release in that year up to
  today, and one that it holds is refreshed first, unless it was synced within a day.
  So a rebuild by revenue costs up to three requests a film. The list is left after
  twenty films in a row of which none belongs in the top.
- **Only a whole top replaces the previous one**, by rating and by revenue
  alike. A page that failed or cannot be read, and a title that could not be
  loaded, stop the rebuild before it writes a row: a top without them would
  look complete. A title that TMDb marks as adult or no longer has is an
  answer, not a failure, and is left out. By rating the next of up to 100
  candidates takes its place, so the top has fewer than 30 only when fewer can
  be shown. By revenue there are 100 candidates for 100 places: each one left
  out makes the top one place shorter.
- **A top of which no candidate can be a member is stored empty.** An empty list of TMDb
  is another matter, as an outage can look like it. By rating it can be true, because the
  list is asked for with the vote floor: the top is emptied, unless the catalog holds a
  title of the period above the floor - then the rebuild ends with an error and the previous
  top stays. By revenue there is no floor, a year always has films, and an empty list
  changes nothing.
- **No revenue and no answer are two things.** A revenue of 0 keeps a film out of a top by
  revenue. Details without the field are a failure for a film that the catalog does not
  hold, and the previous top stays; a film that it holds keeps its stored revenue.
- **`rank` is the place of a revenue top only.** In a rating top the rows
  say which titles were chosen for it; their order is worked out at every read
  from `tmdbRating` and `tmdbVoteCount` of `MediaItem`, which a refresh of the
  catalogue changes after the snapshot was built. The stored `rank` is the order
  at the time of the build. `TOP_PLACES` (`lib/ranking-service.ts`) gives the
  places of every top in SQL.
- **A build of a rating top writes `MediaItem` too**: the rating and the
  votes of its members from TMDb's list, in the same transaction
  (`storeListedRating`). `tmdbSyncedAt` does not move, because the rest of
  the title was not read.
- **Rows without a `MediaItem`** are unreachable through the read path;
  the builder brings every member into the catalog before it inserts.
- **Supported range.** Movies: from `FIRST_MOVIE_YEAR`
  (`lib/ranking-rules.ts`) - 1950 by rating, 1920 by revenue. Series: the
  decades of `SUPPORTED_DECADES` (`lib/decade.ts`), 1960s to 2020s. The
  builder refuses a rating top outside this range. An earlier period has too
  few titles with enough votes for a top of its own.
- **Sizes.** `STORED_TOP_SIZE`: up to 30 rows by rating, up to 100 by revenue, of
  which the page shows 30 (`PERIOD_TOP_SIZE`) and the people leaderboard counts
  all.
- **Refresh policy, movies.** Historical years (up to the year before
  last) are frozen and rebuilt only on demand: `npx tsx
  scripts/backfill-top-movie-rankings.ts --sort=rating --start=YYYY
  --end=YYYY --rebuild`, with `--sort=revenue` for Top Grossing; without
  `--sort` both are rebuilt. The current year is meant to be refreshed monthly
  (`npm run refresh:rankings`, recommended cron `0 3 1 * *`), the
  previous year once on January 1 (`--include-previous-year`,
  recommended cron `0 4 1 1 *`).
- **Refresh policy, series.** `npm run backfill:tv-rankings` rebuilds
  every decade (`--decade=YYYY` for one). It can be repeated safely. There is
  no schedule for it.
- **None of this is scheduled yet**: the scripts are run by hand.

#### The titles that the tops need

Every all-time top, and Most Voted, Top Profit and Top ROI of any period, are
read from `MediaItem` at every request (`readCatalogTop`,
`getTopMoviesAllTime`). They need no rebuild, but a title that the catalog does
not hold is missing in them without a sign, and a snapshot brings only its own
members there. `npx tsx scripts/load-ranking-titles.ts` (`loadRankingTitles`)
loads what they need, for all time and for every year and decade, or for one
period (`--type`, `--period`):

- **By votes**, TMDb's list down to the floor that a top of the period asks for:
  1,000 votes of all time, the floor of Top Rated in a year of movies. A decade of
  series needs the most voted alone. This covers Top Rated of all time, Most Voted
  and Top ROI.
- **By revenue**, for Top Profit: a film's profit is never larger than its
  revenue, so the list is read until no film of a page earned more than the last
  place of the top has as its profit. Nothing below can have a place. That the
  first 100 films by revenue are in the catalog proves nothing of the kind. Only
  present numbers decide where the list ends: a film of it that was not synced
  within a day is refreshed first (`refreshMediaItem`), the last place is worked out
  among the films read so far, and a page without a film, or with one that could not
  be loaded, ends nothing.
- **Top Grossing** has no vote floor. Its films of a year come with the snapshot,
  those of all time with the same list by revenue, which for all time is read
  without a floor. So a film of that list that the catalog does not hold is stored only
  when its details show a revenue and a release up to today. The list for a year asks for
  the 100 votes of Top Profit.

Of every other list a title that the catalog does not hold is stored only with 100 votes
or more by the list itself: the filter of the request is not taken on trust. One that it
holds gets its rating and votes in any case, so it can leave a top by them.

A run that ends with "Added: 0" and no failure has shown that every title of
TMDb's lists has a row. **That alone does not prove a top whole**: a row that is
marked as deleted, or whose release date is missing or of another period, counts
as held, gets its rating and votes, and stands in no top of the period. Such rows
are looked for apart and take a refresh (`refresh-media-item.ts`); after it the
look is repeated.

Order matters: first the refresh of the catalog ("Cache TTL policy"),
because budgets and revenues of the films outside the list by revenue, such as most
of Top ROI, come from it alone; then this script; then the snapshots, whose vote
floors are worked out from the catalog.

### `TmdbSearchCache`

- `cacheKey` is `movie:{normalizedTitle}:{year}`
  (`buildMovieSearchCacheKey`); `mediaType` is always `'movie'` - a
  TV-fallback match is stored under the same movie key.
- TTL per outcome: a match 90 days; a match under a different title, a
  TV fallback and an ambiguous result 30 days; no match 14 days (TMDb
  may add the film later).
- A write is fire-and-forget: a failed one is logged and does not hold
  up the import. **An expired row is a miss:** `getMovieSearchCache`
  deletes it and the title is searched again. One row can be removed by
  hand with `scripts/maintenance/inspect-tmdb-search-cache.ts`.

### `MovieCollection` and `UserMovieCollection`

- `posterPath` is the best-voted English or language-neutral poster of
  the collection, else TMDb's own. Unreleased parts are kept in
  `partsJson`; readers split released from upcoming ones
  (`isReleasedCollectionPart`).
- **Writes** go only through `getCollectionWithRefresh` →
  `persistMovieCollection`: an upsert of every field except
  `hiddenReason`, or, on a TMDb 404 for a cached row, an update that
  sets `tmdbDeletedAt` and keeps the last body with its `syncedAt`. A
  404 for an id never cached writes nothing. No answer, or one that is about
  something else, is not JSON or cannot be read in full, writes nothing
  either: a live row is returned as it is (outcome `kept`), no new row is
  made, and a soft-deleted one stays so. With `forceRefresh` no answer is
  thrown also when a row is stored: such a caller has to know that the refresh
  failed. Beside it only `expireCollection`
  writes, and nothing but the date. Callers of the refresh: `GET
  /api/collections/[id]` (past the TTL); `getOrCreateMediaItem` - a
  fire-and-forget fetch when a NEWLY created movie belongs to a
  collection; `GET
  /api/collections/[id]/posters` while `postersJson` is `NULL`; a write of
  a title that stops or starts being a visible part ("Adult content");
  and the maintenance script
  `scripts/maintenance/backfill-movie-collection-weighted-rating-and-discovery.ts`,
  which refreshes every live row and creates the rows that
  `collectionJson` refers to but that do not exist yet.
- **Readers** show a collection only with `tmdbDeletedAt` and
  `hiddenReason` both `NULL` and at least 2 released visible parts (the
  `/franchises` sidebar - raw SQL in `lib/franchises-service.ts`, no
  TMDb call; the Franchise filter on `/nest` and `/wishlist`, where any
  other collection counts 0). `GET /api/collections/[id]` answers 404
  for soft-deleted and hidden collections and for one without a visible
  part, and so do its poster list and the choice of a poster, except that
  `hiddenReason` does not concern these two. No code deletes a row.
- `UserMovieCollection` is written only by `PATCH
  /api/collections/[id]/poster-override`; the path must match
  `^/[A-Za-z0-9._-]+$`, so no URL is stored. The cascade from
  `MovieCollection` fires only on a manual delete; the overrides of a
  collection that is soft-deleted or has no visible part stay and are not
  shown.

## Changing the schema

A schema migration is a risky change: it is described first and waits
for the owner's word (`AGENTS.md`, "How the work goes"); the rules of
the code are in `AI_DEVELOPMENT_GUIDELINES.md` § 7.

- **Before a risky migration: back up the database and test-restore the
  backup.** A destructive migration is first run on a restored copy,
  and the copy is compared row by row before and after.
- **Never `prisma migrate reset`.** `prisma migrate dev` may offer a
  reset when it sees drift - answer no.
- A plain `pg_restore` loses the search index of a dump older than the
  migration `20261220120000_schema_qualify_immutable_unaccent`:
  `DEBUGGING_GUIDE.md`.
- A table that running code depends on is migrated BEFORE that code is
  deployed.

Steps: create the migration (`npx prisma migrate dev --name
<descriptive>`); verify the hard invariants and the uniqueness
constraints; put what is not obvious into a schema comment, and into
this document what the schema cannot say; update `API_FLOW.md` if a
contract changed.

## Important migrations

Only the migrations that carry a constraint for whoever applies or
restores them; the others are additive and are in `prisma/migrations/`.

| Migration | What to know |
|---|---|
| `20260427175521_media_item_tmdbid_mediatype_unique` | The composite `(tmdbId, mediaType)` identity of `MediaItem` |
| `20260505174600_backfill_usermedia_bucket_entered_at`, `20261024215348_people_name_separator_asterisk`, `20261122200000_mark_existing_users_email_verified` | **Data migrations**: they rewrite existing rows (legacy `bucketEnteredAt`, the ` * ` separator of the people strings, `emailVerified` of the accounts that existed before email confirmation) |
| `20260509192903_local_search_index`, `20260523222636_add_franchises_perf_baseline` | Raw SQL that `schema.prisma` does not show (see "Required Postgres extensions") |
| `20261123120000_drop_passwords`, `20261123130000_drop_account_tokens` | **Destructive, one-way.** The password column, the password-reset table and the nine OAuth token columns of `Account` are gone |
| `20261126190000_add_user_sessions` | **Must be applied before the code that reads the table runs**: without `UserSession` nobody gets in and nobody can sign in (nothing is lost) |
| `20261205120000_add_rate_limit_counters` | **Wherever `RATE_LIMIT_STORE=postgres` is set it must be applied before the code starts**: without the table every limited request is refused with 503 |
| `20261225120000_person_search_name` | **Must be applied before the code starts**: without the column the people search and the page of a person fail, and a title added meanwhile is stored without its people - that failure is only logged. It rewrites `Person` and locks it meanwhile: about a second for 85,000 people |
| `20261230120000_add_adult_marks` | **Must be applied before the code starts**: every read of a title, a person or a credit asks for the new columns and fails without them. It only adds three columns, and every stored row gets `false`: the marks of what is stored come with the next refresh of each row |
| `20261231120000_add_monitoring` | Adds the two tables of the monitoring. **May come after the code**: without them the app serves as usual, keeps in memory what it collects and says so once in the log |
