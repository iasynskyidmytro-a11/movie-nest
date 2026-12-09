# Movie Nest — Project Overview

> Entry point for AI assistants. Read this first, then jump to topic-specific
> docs in the same folder.

## Documentation reading order

Strict hierarchy — every agent must read in this order before writing code:

```
CLAUDE.md
   ↓
PROJECT_OVERVIEW.md          (this file — architecture)
   ↓
AI_DEVELOPMENT_GUIDELINES.md (implementation constraints)
   ↓
topic docs (read on demand):
  DATABASE.md
  AUTH_AND_SECURITY.md
  ROUTING.md
  PAGES.md
  API_FLOW.md
  FEATURES.md
  BULK_IMPORT.md
  KNOWN_ISSUES.md
```

`CLAUDE.md` is the harness entry point. `PROJECT_OVERVIEW.md` defines the
architecture. `AI_DEVELOPMENT_GUIDELINES.md` defines what you may and may
not do while implementing. Topic docs are pulled in only when the task
touches that subsystem.

## What it is

**Movie Nest** is a personal movie & TV-series library app. A
logged-in user searches the TMDB catalogue, saves titles to their **Nest**
(owned/watched library) or **Wishlist** (planned-to-watch), filters and slices
their Nest, and explores actors/directors via a People page.

A personal "digital shelf" for films — TMDB is the source of metadata,
PostgreSQL stores only per-user state + the shared catalog cache.

## Problem it solves

Off-the-shelf trackers (Letterboxd, Trakt) are social-first and over-feature.
Movie Nest is single-user, ad-free, locally-hostable, optimized for "what's actually
in my Nest / what should I watch tonight."

## Main features

- **Library** — Nest (owned/watched), Wishlist (planned; labelled
  **Planned** in the UI, `wishlist` in code/routes/DB), Watchlist flag for re-watch
- **Discover** — search TMDB by title+year, add to Nest or Wishlist
- **Random Pick** — picks one title from the current filtered view
- **Filters** — type, director/writer, star, genre, year (faceted)
- **Title details** — tagline, credits, budget/revenue, trailer in-page
- **Bulk edit** — multi-select Edit Watchlist (draft membership →
  Save applies diff) and Bulk Move between Nest ↔ Wishlist
  (selection-as-action), both with keyboard navigation
- **Top** — All-Time and per-year (movies) / per-decade (TV) rankings,
  in Top 10 (poster grid) or Top 100 (vertical list) layouts. Page heading
  is a media-type toggle (Movies | Series). Movies sort by rating or
  revenue (1920→present on the page; the snapshots go back to 1874); TV sorts by rating only across decades
  (1950s→2020s). Per-year/decade mode is DB-first via the
  `TopMovieRanking` snapshot table; All-Time mode is derived directly
  from `MediaItem`. No runtime TMDB calls in the happy path.
- **People** — search/browse persons, see filmography with library status
- **Account** — passwordless sign-in (emailed code / link, or Google),
  deletion confirmed by an emailed link

See [FEATURES.md](FEATURES.md) for user/technical flows of each.

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router, server components, Turbopack in development and for `next build`), started through the app's own HTTP server `server.js` - `npm run dev`, `npm start`; never `next start` (`AUTH_AND_SECURITY.md → Client address`). React 19: `react` and `react-dom` 19.3.1 are installed (types, tests, tooling); the App Router itself runs on the React 19.3 canary built into Next.js. (Originally React 18.2, until 2026-12-06 - `KNOWN_ISSUES.md → React 19 is installed`) |
| Language | TypeScript 5.2 |
| Auth | NextAuth 4 (JWT strategy; emailed code / link + Google OAuth, no passwords) |
| Database | PostgreSQL via Prisma 6 |
| Styling | Tailwind 3, Radix UI primitives |
| External API | TMDB (`api.themoviedb.org/3`) |
| Mail | nodemailer (SMTP) |
| Rate limit | Memory (dev) or the application's own PostgreSQL (prod - required there) |
| Testing | Vitest + Testing Library |

Recently migrated from SQLite → PostgreSQL (commit `7845219`, April 2026). See
[DATABASE.md](DATABASE.md) for current schema.

## High-level architecture

```
 ┌─────────────────────────┐         ┌─────────────────┐
 │ Browser (React client)  │ ──────► │ Next.js routes  │
 └─────────────────────────┘         │ /app/* + /api/* │
                                     └────────┬────────┘
                                              │
                       ┌──────────────────────┼──────────────────────┐
                       ▼                      ▼                      ▼
                 ┌───────────┐         ┌────────────┐         ┌───────────┐
                 │ NextAuth  │         │ Prisma     │         │ TMDB API  │
                 │ (JWT)     │         │ (Postgres) │         │ (Bearer)  │
                 └───────────┘         └────────────┘         └───────────┘
                                              │
                                       ┌──────┴──────┐
                                       │ User        │ ← per-user identity
                                       │ Account     │ ← OAuth links
                                       │ MediaItem   │ ← shared catalog
                                       │ UserMedia   │ ← per-user Nest/Wishlist
                                       │ Person      │ ← shared people catalog
                                       │ PersonCredit│ ← cached filmography
                                       └─────────────┘
```

Key architectural choices:

- **Shared catalog, per-user state.** `MediaItem` is global (one row per
  TMDB title); `UserMedia` is the per-user join row that carries
  `inWatchList`/`inWishList`. Two users adding the same film share metadata.
- **JWT sessions with a server-side registry.** The cookie is a NextAuth
  JWT; every sign-in also has a row in `UserSession`, and every
  `getServerSession()` asks that registry - so a session can be ended on
  the server and expires there (`AUTH_AND_SECURITY.md → Session
  architecture`). The proxy only decodes the cookie (`getToken()`); it
  decides redirects, never access to data. (Originally "JWT sessions, no
  Session table"; the registry came with stage 2 of the security work.)
- **Lazy TMDB caching with TTL.** Person details refresh after 90 days;
  credits after 30 days for popular people (TMDb popularity >= 5) and
  90 days for the rest (originally 30 days for everyone; two tiers since
  2026-05-10). See `lib/person-cache.ts`.
- **Same-origin enforcement** for state-changing routes via
  `lib/request-security.ts` + `NEXT_PUBLIC_APP_URL`.
- **Resilient TMDB layer.** `lib/tmdb.ts` wraps every outbound call with
  429-aware retry, exponential backoff with jitter (kills thundering
  herd), and a process-wide `p-limit` semaphore at
  `TMDB_MAX_CONCURRENCY` (default 4). Transient TMDB issues never
  surface as user-facing errors. See
  `docs/plans/PERFORMANCE_TMDB_SCALING.md → STEP 1`.
- **DB-first search.** `/api/search` queries the local `MediaItem`
  catalog via a `pg_trgm`/`unaccent` GIN index
  (`lib/media-search.ts`) before falling back to TMDB. Most popular
  searches resolve in <10 ms with zero TMDB calls.
- **Layered error UI.** Three React error boundaries:
  `app/(app)/error.tsx` (authenticated routes — keeps nav usable),
  `app/(public)/error.tsx` (login flow — recovery sends to `/login`),
  `app/global-error.tsx` (catastrophic root-layout failure —
  inline-styled, theme-aware via `prefers-color-scheme`). All show
  Next.js's `error.digest` as a user-visible "Error code" for
  future support / Sentry correlation.

## Data ownership and write authority

| Table | Kind | Sole writer |
|---|---|---|
| `User` | user-owned | NextAuth adapter (first Google sign-in) / `lib/auth/email-signin.ts` (first sign-in by emailed code); `app/api/account/*` (nickname, region, deletion) |
| `Account` | user-owned | NextAuth adapter + `lib/auth.ts` (Google `signIn` callback) + `lib/auth/google-pending.ts` |
| `UserSession` | user-owned | `lib/auth/sessions.ts` |
| `UserMedia` | user-owned | `app/api/movies/*` |
| `UserMovieCollection` | user-owned | `app/api/collections/[id]/poster-override` |
| `MediaItem` | shared catalog | `lib/media-item-service.ts` |
| `MovieCollection` | shared catalog | `lib/movie-collection-service.ts` |
| `Person` | shared catalog | `lib/person-cache.ts` |
| `PersonCredit` | shared catalog | `lib/person-cache.ts` + `lib/media-item-service.ts → syncPeopleCreditsForMediaItem` |
| `TopMovieRanking` | shared catalog | `lib/ranking-service.ts` (run by the ranking scripts) |
| `TmdbSearchCache` | shared cache | `lib/media-item-service.ts` |

The sign-in and request-limit tables (`EmailSignIn`, `RateLimitCounter`)
are described in `DATABASE.md`.

Two rules drop out of this table:

- **Shared catalog tables never store per-user state.** Per-user
  data lives only in the user-owned tables (`UserMedia`,
  `UserMovieCollection`). (Originally only `UserMedia`; the per-user
  franchise poster added the second table.)
- **User-owned tables never store catalog metadata.**

Deleting a user removes their `UserMedia`, `UserMovieCollection`,
`Account` and `UserSession` rows (cascade); shared metadata persists
for everyone else.

Detailed write-path notes per entity live in
`DATABASE.md → Write authority`. Hard invariants are listed in
`AI_DEVELOPMENT_GUIDELINES.md`.

## Catalog ingestion pipeline

Single canonical write path:

```
TMDB
  ↓
lib/media-item-service.ts (getOrCreateMediaItem)
  ↓
MediaItem               (shared catalog row)
  ↓
UserMedia               (per-user edge — only on POST /api/movies)
  ↓
Dashboard / Discover / People  (read paths)
```

Routes never call TMDB directly and never construct `MediaItem`
manually. `Person` / `PersonCredit` follow the same shape through
`lib/person-cache.ts`.

## Ranking snapshot architecture

The Top Movies feature is backed by a materialized snapshot table —
not a runtime TMDB query. This is a deliberate choice with several
benefits:

- **No runtime TMDB dependency** for ranking lists. `/api/movies/top-by-year`
  reads `TopMovieRanking` (snapshot rows) and joins `MediaItem`
  (display fields) — both local Postgres queries.
- **Faster response time** — two indexed SELECTs versus one TMDB
  network round-trip (~200-500ms saved per request, more on TMDB cold
  cache).
- **Deterministic ordering** — same `(year, sort)` key returns the
  same rank list across requests until the next rebuild. TMDB discover
  results jitter day-over-day; the snapshot freezes them.
- **Scalable** — the same shape supports Top 100 per year (current),
  decade rankings (derived view, future), and all-time rankings
  (derived from `MediaItem`, future) without re-architecting.
- **Offline rebuild capability** — backfill and refresh run as
  scheduled scripts, isolating TMDB rate-limit pressure to predictable
  windows.

### Pipeline

```
Offline (scripts):
  TMDB /discover/movie  →  buildYearSnapshot(year, sort)
                           ↓
                           getOrCreateMediaItem / enrichExistingMediaItem
                           ↓
                           DELETE+INSERT TopMovieRanking (atomic per year/sort)

Runtime (request):
  /api/movies/top-by-year  →  getTopMoviesByYear(year, sort)
                              ↓
                              TopMovieRanking + MediaItem (batch JOIN)
                              ↓
                              + getLibraryStatusByTmdbIds
                              ↓
                              Response (TMDB never called)
```

### Maintenance scripts

- `scripts/backfill-top-movie-rankings.ts` — full historical sweep
  (1870→current × {rating, revenue}). One-shot, run on initial
  deployment or after major TMDB data shifts. Supports `--resume`,
  `--rebuild`, `--dry-run`.
- `scripts/update-current-year-snapshots.ts` — focused refresh for
  current year (and optionally previous year). Designed for monthly
  cron.

### Refresh schedule

- **Monthly** (current year): `npm run refresh:rankings` — keeps
  current-year rankings fresh as new releases enter and votes
  accumulate. Recommended cron: `0 3 1 * *`.
- **Yearly** (previous year boundary): `npm run refresh:rankings -- --include-previous-year`
  on January 1 — catches late-December releases that finished
  accumulating votes/revenue after the December monthly run.
  Recommended cron: `0 4 1 1 *`.
- **Historical years (older)**: frozen. No automatic refresh.

Architectural intent recorded in
`docs/ARCHITECTURE_DECISIONS.md` → "DB-first ranking pipeline".

## Agent documentation structure

Documentation is split across two directories:

- **Architecture docs** — `docs/project-context/*` (this file lives here)
- **Agent workflows** — `docs/agent-operations/*`

Agents must consult architecture docs before reading agent-operation docs.
Architecture defines the system; the agent-operation layer defines how to
work *within* it.

## Agent operations layer

Procedural documentation for agents lives in
`docs/agent-operations/` — see its `README.md` for the index.

Architectural decisions and intent live in
`docs/ARCHITECTURE_DECISIONS.md`. Consult it before proposing
structural refactors.

## How to navigate this documentation

| Topic | File |
|---|---|
| Architecture, stack, this overview | `PROJECT_OVERVIEW.md` (you are here) |
| Prisma models, relations, indexes, unique keys | `DATABASE.md` |
| Sign-in (emailed code, Google), sessions, account lifecycle | `AUTH_AND_SECURITY.md` |
| Public/protected routes, middleware, redirects | `ROUTING.md` |
| Every page, what it loads, what it does | `PAGES.md` |
| API endpoints, payloads, auth, errors | `API_FLOW.md` |
| Major features with user + technical flows | `FEATURES.md` |
| Bulk import from folder (Transfer page deep dive) | `BULK_IMPORT.md` |
| TODOs, fragile areas, things to verify | `KNOWN_ISSUES.md` |

## Which file to open for a given task

| Task | Start here |
|---|---|
| "Add a new page or route" | `ROUTING.md` → `PAGES.md` |
| "Touch the schema / a Prisma model" | `DATABASE.md` |
| "Modify auth / login / OAuth / session" | `AUTH_AND_SECURITY.md` |
| "Add or change an API endpoint" | `API_FLOW.md` |
| "Wire up a feature end-to-end" | `FEATURES.md` |
| "Investigate a bug / fragile area" | `KNOWN_ISSUES.md` |
| "Onboard a new contributor or AI" | this file |

## Repo entry points

- App routes: `app/`
- Reusable UI: `components/`
- Server-side helpers: `lib/`
- Prisma schema + migrations: `prisma/`
- Maintenance scripts: `scripts/`
- Tests: `__tests__/`
- Email templates: `emails/`

Top-level config: `next.config.js`, `proxy.ts`, `tsconfig.json`,
`tailwind.config.ts`, `vitest.config.ts`, `instrumentation.ts`,
`docker-compose.yml`. The HTTP server the app is started with:
`server.js`.
