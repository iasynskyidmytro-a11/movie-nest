# Shared catalog model & safe-change protocol

> Mental model + safety checklist for any code that touches
> `MediaItem`, `Person`, or `PersonCredit`. Internalize this before
> changing anything in `lib/media-item-service.ts`,
> `lib/person-cache.ts`, or any route that reads/writes them.

---

## Entities

- **`MediaItem`** — global catalog row. One per `(tmdbId, mediaType)`
  pair. Shared across all users.
- **`UserMedia`** — per-user edge. One per `(userId, mediaItemId)`.
- **`Person`** — shared person cache. One per `tmdbPersonId`.
- **`PersonCredit`** — cached filmography. One per `tmdbCreditId`,
  joined to `Person`, and (logically) to `MediaItem` via
  `(tmdbId, mediaType)`.

## Why this matters

Two users adding the same film share a single `MediaItem` row — TMDB
fetches happen once, enrichment is amortized, read paths don't
round-trip the network. Per-user state (Nest, Wishlist, Watchlist
flag) is the only thing that varies between users.

Any code that "personalizes" `MediaItem` is a regression of this
model. Per-user state belongs on `UserMedia`.

---

## Mutation rules

- Routes must **never** construct `MediaItem` directly. Go through
  `getOrCreateMediaItem` in `lib/media-item-service.ts`.
- Routes must **never** delete `MediaItem`. Maintenance is a
  deliberate offline action.
- Deleting a user removes only that user's own rows (`UserMedia`,
  `UserMovieCollection`, `Account`, `UserSession`; cascade). Shared
  metadata (`MediaItem`, `MovieCollection`, `Person`, `PersonCredit`)
  persists for other users.
- `Person` / `PersonCredit` are mutable **only** via cache
  synchronization (`refreshPersonCache`,
  `syncPeopleCreditsForMediaItem`).

### Hard rule

Shared catalog must **never** be modified directly from API routes.
All mutations to `MediaItem`, `Person`, `PersonCredit` go through
service-layer helpers:

- `getOrCreateMediaItem`
- `enrichExistingMediaItem`
- `refreshMediaItem` — full re-fetch + soft-delete on TMDb 404 + symmetric undelete on 200
- `syncPeopleCreditsForMediaItem`
- `refreshPersonCache`

Routes call helpers; routes never run `prisma.mediaItem.update(...)`
themselves.

### Soft-delete (`MediaItem.tmdbDeletedAt`)

Shipped 2026-05-16 as part of the stale-refresh feature
(`docs/plans/STALE_REFRESH_VIA_TMDB_CHANGES.md`). When TMDb removes a
title (404 from `getMovieDetails` / `getTVDetails`), `refreshMediaItem`
sets `tmdbDeletedAt = now()` instead of deleting the row. Hard-delete
would CASCADE through `UserMedia` and silently strip titles from user
libraries.

Read-side rules:

- **Discovery surfaces** (search, top rankings, people filmography,
  trending feed) MUST filter `WHERE "tmdbDeletedAt" IS NULL` — these
  are read paths where a soft-deleted row would surface a dead-end
  click.
- **User-library surfaces** (/nest, /wishlist, MediaDetails for an
  owned row) MUST NOT filter — the row stays visible to its owners.
  No badge or banner is rendered (V2 product decision: soft-delete is
  internal-only).
- **Bulk-import resolver** has its own rule per
  `STALE_REFRESH_OPEN_QUESTIONS_RESOLVED.md` #5: search WITHOUT the
  filter, then if a soft-deleted match is hit, probe TMDb. 200 →
  silently undelete the row and return it. 404 → fall through to
  fresh search.

Symmetric auto-undelete: any successful `refreshMediaItem` call
(200 from TMDb) clears `tmdbDeletedAt` back to `null`, regardless of
the prior state. This is a one-line invariant in the UPDATE payload —
never write a refresh that omits it.

### Soft-delete (`Person.tmdbDeletedAt`)

Shipped 2026-05-16 as Bug #2 of
`docs/plans/FAILURE_PATH_FIXES_REGION_AND_PERSON.md`. Same model as
`MediaItem.tmdbDeletedAt` — `refreshPersonCache` sets
`tmdbDeletedAt = now()` when TMDb returns 404 for the person
(deleted, merged, takedown) instead of letting the row drift stale
forever on every TTL retry. Hard-delete would CASCADE through
`PersonCredit` and silently lose filmography rows.

Read-side rules:

- **Discovery surfaces** (`/people/search`, `/people/top`) MUST filter
  `WHERE "tmdbDeletedAt" IS NULL`.
- **Movie-page Cast/Crew** (`fetchPeopleForMedia[Batch]` in
  `lib/media-item-service.ts`) MUST filter via the relation predicate
  `person: { tmdbDeletedAt: null }` — clicking a soft-deleted credit
  would land on a 404 page. Existing `orderBy: createdAt asc` is
  preserved on the remaining rows.
- **`/people/[id]`** returns 404 for soft-deleted persons AND fires
  a best-effort `refreshPersonCache` so a TMDb-side restore can
  recover the row on the next request (the recovery path — analog to
  the bulk-import undelete probe for `MediaItem`).
- **`/people/import`** treats a soft-deleted existing row as a cache
  miss, falls through to a fresh TMDb fetch, and the `upsert`'s
  `update` branch clears `tmdbDeletedAt: null`. Direct API recovery
  path for callers with a known `tmdbPersonId`.

Symmetric auto-undelete: the success-path `prisma.person.update` in
`refreshPersonCache` writes `tmdbDeletedAt: null` in the same payload
as the fresh details. Never write a refresh that omits it.

What this does NOT do:

- No string-matching on the error message: the 404 detection checks
  `err instanceof TmdbHttpError && err.status === 404`
  (`lib/person-cache.ts`; the class is in `lib/tmdb.ts`), like
  `refreshMediaItem`. (Originally a string-match on
  "TMDb request failed: 404", with the typed-error refactor deferred;
  corrected 2026-05-16 by `REFACTORING_OPPORTUNITIES.md #9`.)
- No periodic catch-up script. `MediaItem` has `refresh-stale-rows.ts`
  + the TMDb `/changes` cron; for `Person` the recovery path is
  on-access only (read trigger → background refresh). Volume of
  Person 404s is low enough that this is acceptable for V1.

---

## Repo-aware capabilities

Every agent working in this repo is expected to:

- understand Prisma schema invariants — composite uniqueness, cascade
  chains, shared vs user-owned tables (see
  `docs/project-context/AI_DEVELOPMENT_GUIDELINES.md → Hard invariants`)
- use `lib/media-item-service.ts` as the catalog ingestion authority
- use `lib/person-cache.ts` for people synchronization
- never mutate the shared catalog directly from API routes, pages,
  or components
- respect the session architecture: a NextAuth JWT plus the
  `UserSession` registry that every session read is checked against
  (`AUTH_AND_SECURITY.md → Session architecture`). Learn who is signed
  in through `getServerSession` / `requireUserId()` only. (Originally
  "stateless JWT, no server-side revocation"; the registry came with
  stage 2 of the security work.)
- check routing protection (`proxy.ts` allowlists) before
  adding or modifying API routes
- respect the write authority matrix in
  `docs/project-context/PROJECT_OVERVIEW.md`

---

## Catalog as a search corpus

`MediaItem` is also the **read corpus** for `/api/search`. The route
queries it first via `lib/media-search.ts → searchWithFallback`
(pg_trgm/unaccent fuzzy matching, GIN-indexed) and only falls
through to TMDB `/search/multi` when local hits drop below
`SUFFICIENT_LOCAL_HITS`. Implications:

- Every row added to `MediaItem` (even via background scripts) is
  immediately searchable — there's no separate search-index sync
  to keep in step. The trigram GIN index is updated by Postgres
  on the same INSERT/UPDATE that touches `title` / `originalTitle`.
- `title` and `originalTitle` are the only searchable text columns
  today. If the search shape needs to grow (e.g., "search by
  cast"), prefer extending the indexed expression in a new
  migration over building a parallel search store.
- Diacritics-insensitive matching is done at the SQL layer via the
  `immutable_unaccent()` wrapper, NOT via the JS-side
  `lib/search-normalization.ts` helper. The JS helper is for
  small candidate sets (people search at ~2K rows); the SQL path
  is for large catalogs (16K+ MediaItems today, growing).
- See `docs/plans/PERFORMANCE_TMDB_SCALING.md → STEP 3` for the
  full rationale, tunables (`SUFFICIENT_LOCAL_HITS`,
  `WORD_SIMILARITY_THRESHOLD`, `CANDIDATE_POOL_SIZE`), and the
  trigram-vs-FTS decision history.

---

## Pre-flight checklist (before modifying shared catalog)

- [ ] check `MediaItem` uniqueness constraint — `(tmdbId, mediaType)`
- [ ] confirm only `lib/media-item-service.ts` may create `MediaItem`
- [ ] check cache TTL policy — see
      `docs/project-context/DATABASE.md → Cache TTL policy`
- [ ] check service-layer ownership — see
      `docs/project-context/DATABASE.md → Write authority`
- [ ] check routing protection — `proxy.ts`,
      `docs/project-context/ROUTING.md`

---

## Documentation integrity

Modifications affecting shared catalog logic require corresponding
documentation updates per
`docs/agent-operations/DOCUMENTATION_SYNC_POLICY.md`.
