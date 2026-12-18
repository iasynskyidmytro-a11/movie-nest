# Architecture decisions

This file records high-level architectural decisions and their rationale.

Agents must consult this document before proposing structural refactors.

---

## Shared catalog model

**Decision**

`MediaItem`, `Person`, and `PersonCredit` are shared global cache tables.

**Rationale**

- avoids metadata duplication across users
- reduces TMDB API usage
- enables enrichment reuse
- keeps the ingestion pipeline centralized

**Implication**

Per-user state must live only in user-owned tables: `UserMedia`, and
`UserMovieCollection` for a per-user franchise poster. (Originally only
`UserMedia`.)

---

## Stateless session architecture

**Decision**

Authentication uses the JWT strategy without a `Session` table.

**Rationale**

- simplifies infrastructure
- removes server-side session storage
- matches NextAuth stateless best practices

**Implication**

- on its own a JWT stays valid until it expires. (Added on 2026-11-26: every
  session also has a row in a registry, `UserSession`, which the
  `session` callback asks on every read - so a session can be ended on
  the server, expires 30 days after the sign-in and after 14 days idle.
  The strategy is still JWT; NextAuth's database sessions do not work
  with the Credentials provider behind the emailed code. See
  `AUTH_AND_SECURITY.md → Session architecture`.)
- middleware enforces access boundaries

---

## Service-layer ingestion authority

**Decision**

- `MediaItem` rows may only be created via `lib/media-item-service.ts`.
- `Person` and `PersonCredit` rows may only be created via
  `lib/person-cache.ts`.

**Rationale**

- ensures cache consistency
- prevents duplicate catalog rows
- centralizes enrichment logic

**Implication**

API routes must never construct catalog rows directly.

---

## Composite identity for MediaItem

**Decision**

`MediaItem` identity = `(tmdbId, mediaType)`.

**Rationale**

TMDB allows identical numeric ids across movies and TV.

**Implication**

Queries must always include `mediaType`.

---

## Synthetic library ids on the wire

**Decision**

The client sees and sends **synthetic library ids** of the form
`tmdb-{mediaType}-{tmdbId}` (`lib/library-id.ts → buildLibraryId`),
NOT raw `UserMedia.id` (a cuid).

**Rationale**

- Stable and human-debuggable in DevTools.
- Composite (tmdbId, mediaType) collisions impossible (one of a kind).
- Survives `UserMedia` row deletion + recreation (e.g. delete-and-readd
  flow): the client-side identity stays the same.

**Implication**

- Server endpoints that accept ids from the client (single-row PATCH
  / DELETE / GET, plus bulk endpoints) MUST translate library id →
  `UserMedia.id` before any DB-level filter.
  - Single-row uses `parseLibraryId` + `findFirst` on the
    `mediaItem` relation.
  - Bulk endpoints (`/api/movies/watchlist/sync`,
    `/api/movies/move/bulk`) split the parsed ids by `mediaType` and use
    `findMany` with at most two `mediaItem: { mediaType, tmdbId: { in } }`
    branches, then `updateMany` keyed by the resolved `UserMedia.id`s.
    (Originally a flat `OR` with one predicate per id; corrected
    2026-05-02 because Postgres planned it poorly - a 500-id sync took
    ~5 s.)
- Forgetting the translation makes endpoints silent no-ops
  (matches 0 rows). This is a recurring gotcha — see `KNOWN_ISSUES.md
  → "Library-id translation in bulk endpoints"`.

---

## Documentation-driven architecture

**Decision**

Architecture and behavior are defined by the documentation layers:

- `docs/project-context/`
- `docs/agent-operations/`

`schema.prisma` remains the source of truth if conflicts arise.

**Rationale**

- ensures agents operate safely
- prevents architectural drift

---

## TMDB cache lifecycle policy

**Decision**

`MediaItem` metadata is cached persistently and not refreshed
automatically during normal read paths.

**Rationale**

- prevents unnecessary TMDB API usage
- ensures deterministic read performance
- keeps the enrichment pipeline centralized

**Implication**

- metadata refresh must occur only through enrichment helpers or
  explicit maintenance scripts
- API routes must not re-fetch TMDB data if `MediaItem` already exists

---

## Preview-mode vs library-mode mutation boundary

**Decision**

Preview endpoints may create `MediaItem` rows but must never create
`UserMedia` edges.

Library endpoints create `UserMedia` edges.

**Rationale**

- separates catalog discovery from user personalization
- prevents accidental library mutations during browsing
- keeps the ingestion pipeline predictable

**Implication**

- `GET /api/media/[mediaType]/[tmdbId]` may create `MediaItem`
- `POST /api/movies` creates `UserMedia`
- preview flows must remain read-only with respect to user ownership state

---

## DB-first ranking pipeline

**Decision**

Ranking lists are materialized in `TopMovieRanking` (a snapshot table
keyed by `(year, sort, rank, tmdbId, mediaType)`) and rebuilt only by
an offline backfill pipeline. Runtime endpoints read this table; they
never call TMDB to derive a ranking list.

**Rationale**

- deterministic latency for ranking endpoints (no upstream dependency)
- offline-tolerant runtime (TMDB outage does not affect `/top-movies`)
- preparation for decade rankings (derived from year snapshots)
- foundation for all-time rankings (now implemented — see below)
- isolates TMDB rate-limit pressure to scheduled backfill windows

**Implications**

- ranking snapshots are rebuilt via backfill scripts only — runtime
  routes must not write to `TopMovieRanking`
- runtime endpoints (`/api/movies/top-by-year`, `/api/movies/top-all-time`,
  and future decade endpoints) must not call TMDB discover at runtime
- `TopMovieRanking` stores ranking metadata only — display fields
  (title, poster, rating, revenue) come from a JOIN with `MediaItem`
  on `(tmdbId, mediaType)` at read time
- soft reference (no FK) mirrors the `PersonCredit.mediaId` pattern;
  ingestion ordering in the backfill pipeline guarantees that
  referenced `MediaItem` rows exist before ranking rows are inserted
- **All-time rankings** intentionally bypass `TopMovieRanking` and
  derive directly from `MediaItem` via
  `lib/ranking-service.ts → getTopMoviesAllTime`. Reasoning: an
  all-time list is naturally a single global ordering with no `(year,
  sort, rank)` snapshot key — materializing it would duplicate
  `MediaItem` data without adding determinism (deterministic SQL sort
  with explicit tiebreakers already produces stable output)

---

## TV rankings reuse `TopMovieRanking` with decade buckets

**Decision**

TV ranking snapshots reuse the existing `TopMovieRanking` table
(keyed via the existing `mediaType` column = `'tv'`) rather than a
separate `TopTVRanking` table. Time-bucket navigation for TV uses
**decades** (1950s..2020s) instead of per-year, stored in the existing
`year` column with mixed semantics: `year` = release year for movies,
`year` = decade-start year for TV (e.g., `1980` = the 1980s).

**Rationale**

- Schema already had `mediaType` as a column with the comment
  "future-proof for tv" — the placeholder was intentional, the work to
  light it up is small. A new `TopTVRanking` table would duplicate the
  schema, the ingestion pipeline, and every read service.
- Per-year TV navigation surfaces awkwardly long-running serials only
  by their premiere year (e.g., Game of Thrones 2011-2019 appears only
  in 2011, leaving 2012-2019 buckets without it). Decade buckets are
  closer to how viewers actually mentally group TV ("80s sitcoms",
  "90s drama") and reduce navigation noise (8 decades vs 90 years).
- TMDB's `/discover/tv` accepts a `first_air_date.gte`/`.lte` range,
  so a decade is one query — no aggregation cost.
- Using the existing `year` column for both meanings avoids a schema
  migration to add `bucket` or `period`. The trade-off (mixed
  semantics on one column) is documented in the schema comment and
  every code path is mediaType-aware anyway.

**Implications**

- TV is **rating-only** — TMDB has no revenue data for series, so
  `(mediaType='tv', sort='revenue')` is rejected by
  `assertSortCompatibleWithMediaType` in `lib/ranking-service.ts`
- TV `(year, sort, rank)` collisions with movies at the same numeric
  year required widening the unique constraint to include `mediaType`
  — see migration `20260430223915_widen_top_movie_ranking_unique_with_mediatype`
- The `deleteMany` in the snapshot rebuild transaction must scope by
  `mediaType` so a TV rebuild never wipes a coexisting movie snapshot
  at the same numeric year
- The `TopMovieRanking` name is now misleading. A future rename to
  `TopMediaRanking` is plausible but not urgent — bundle it into the
  next schema-modifying migration that touches the table for another
  reason
- The `SUPPORTED_DECADES` allowlist excludes 1940s — TMDB has no TV
  meeting `vote_count.gte=200` from that decade. UI hides the option;
  endpoint rejects it with `400`
- TV all-time uses a per-mediaType vote-count floor (1000 for TV vs
  5000 for movies; movies used 10000 until 2026-12-02) — proportional
  to the smaller TV corpus
- The endpoints `/api/series/top-by-decade` and
  `/api/series/top-all-time` follow the movie endpoint contract but
  do not accept a `sort` query (rating-only is implicit). No TMDB
  fallback path on `/top-by-decade` — a snapshot miss returns 404
  with a hint to run `npm run backfill:tv-rankings`

---

## Layout groups for public/protected separation

**Decision**

The `app/` route tree is split into two Next.js layout groups:
`app/(public)/` for unauthenticated routes and `app/(app)/` for
protected routes. Authentication enforcement at the page layer starts
with a `getServerSession` check in `app/(app)/layout.tsx` - and, since
stage 2 of the security work, every page under `app/(app)` repeats it
through `requireUserId()`, because a layout is not rendered again on a
navigation inside the app. (Originally: one check, in the layout only.) The chrome decision (Header/Footer/background
overlay) is determined by file-system position, not by a path
allowlist in a client component.

**Rationale**

- Per-page `getServerSession` + `redirect("/login")` was duplicated in
  every protected page (8 files). Adding a new protected page required
  remembering the boilerplate.
- Chrome was selected by `components/app-layout.tsx` using a hardcoded
  `APP_ROUTES = ['/nest', '/wishlist', ...]` allowlist evaluated client-side
  via `usePathname()`. New protected route → must remember to extend
  the list. Plus the theme-aware overlay needed a `mounted` hydration
  gate, producing a brief flash window.
- Layout groups don't add URL segments, so the migration was
  URL-stable: every existing path kept its address; no redirects or
  external link breakage.
- Middleware (`proxy.ts`) remains the perimeter and the source of
  truth for routing protection per `AGENTS.md`. The layout guard is
  defense-in-depth for edge cases where a token passes the middleware
  signature check but `getServerSession`'s full callback chain
  produces a session without `user.id` (corrupted token, deleted user
  record, etc.).

**Implications**

- Adding a new protected page = drop a `page.tsx` under
  `app/(app)/<route>/`. It automatically inherits the auth guard +
  Header + Footer + background overlay. No allowlist edits required.
- Adding a new public page = drop a `page.tsx` under `app/(public)/`.
  It bypasses the auth guard and renders bare children (page-managed
  chrome).
- Every page under `app/(app)` calls `requireUserId()`
  (`lib/auth/require-user.ts`) first; the ones that need the user id
  (`nest`, `wishlist`, `franchises`, `settings`) use what it returns.
  (Originally those called `getServerSession(authOptions)` themselves
  and used `session!.user.id`, and the pages that read no session data
  - `discover`, `guide`, `people`, `top-movies` - had no auth code at
  all, relying on the layout. A layout is not rendered again on a
  navigation inside the app, so such a page was served to a revoked
  session.)
- The chrome component is `components/app-shell.tsx` (lifted from the
  removed `components/app-layout.tsx`) — preserves Header, Footer,
  theme-aware background gradient with `mounted` hydration gate.
- Middleware's `/login?callbackUrl=<original>` redirect for anonymous
  access is unchanged; the layout guard's redirect (originally
  `redirect("/login")`, now `redirect("/session-expired")`; no
  callbackUrl either way) is acceptable because middleware always intercepts
  anonymous requests first. Layout-level redirect only fires on rare
  edge cases where the user-visible URL preservation is not worth the
  extra coupling between middleware and layout.

---

## Single-process runtime assumption

**Decision**

The app runs as **one long-lived Node process**, and several
correctness/perf mechanisms depend on that. They share in-process
memory and are NOT safe across multiple instances or a serverless
fan-out:

- Process-wide TMDb concurrency semaphore (`pLimit(TMDB_MAX_CONCURRENCY)`
  in `lib/tmdb.ts`) — caps in-flight TMDb calls across all callers.
- In-flight request de-duplication map (`inFlight` in
  `lib/person-cache.ts`) — collapses concurrent refreshes of the same
  person into one fetch.
- In-memory caches (e.g. the people-leaderboard 1h TTL cache) and the
  client-session `MediaStatusStore` (per-tab, in-memory).

**Rationale**

- The TMDb rate-limit budget is per-process; a single shared semaphore
  is the simplest correct throttle. Two instances would each run their
  own semaphore and could jointly exceed the limit.
- Request dedup and in-memory caches only help when callers share the
  same heap.

**Implications**

- **Horizontal scaling is NOT free.** Running >1 instance silently
  weakens the TMDb throttle and breaks cross-call dedup. Before scaling
  out, move these to a shared backend (e.g. Redis-backed limiter +
  dedup) or accept per-instance budgets.
- This assumption is a primary driver of the hosting choice — see
  "Hosting: Railway over Vercel" below.
- Any new "process-global" state (counter, cache, lock) inherits the
  same single-instance constraint; document it here if added.

---

## Request limits are counted in PostgreSQL

**Decision** (the owner, 2026-12-05)

The counters of the request limiter (sign-in emails, code entry, and
the other limited requests) live in the application's own PostgreSQL:
table `RateLimitCounter`, `lib/rate-limit-postgres.ts`. Production
accepts no other store. Redis is not used.

**Rationale**

- PostgreSQL is already there, and the expected load on sign-in is
  small.
- No second service to run, secure, update and pay for.
- No new point of failure: sign-in by email, the session registry and
  account deletion need PostgreSQL anyway. With Redis and the rule "a
  limit that cannot be checked refuses the request", a Redis outage
  alone would have switched sign-in by email off.
- One atomic statement per decision counts exactly across instances,
  with the database's clock as the one source of time (measured on
  PostgreSQL 16 before the code was written).
- The Redis store that existed would have had to be rewritten anyway:
  it let every request through on failure and could not name a waiting
  time. (It stayed in the code, refused by production, until
  2026-12-18, when it was removed together with the `ioredis`
  dependency and the `REDIS_URL` setting.)

**Implications**

- The limiter shares the database and its connection pool with
  everything else: a flood on the limited routes is load on the same
  database the sessions need. A refusal of a closed key is one index
  lookup; a new key is one insert.
- If PostgreSQL is gone, sessions cannot be checked either - the
  limiter adds no outage of its own, and hides none.
- The table grows with the number of different keys: the client
  address must be trustworthy before this faces the internet (the next
  decision).
- The migration `add_rate_limit_counters` must be applied before the
  code starts wherever `RATE_LIMIT_STORE=postgres` is set.
- The limiter is NOT part of the single-process assumption above: its
  counters are shared. Only its cleanup timer is per process, and
  several of them do no harm.
- Do not bring Redis back for this without a new decision.

Details: `project-context/AUTH_AND_SECURITY.md → Rate limiting`.

---

## The app runs behind its own HTTP server

**Decision** (the owner, 2026-12-05)

Movie Nest is started through `server.js`, a Next.js custom server:
`npm run dev` is `node server.js --dev`, `npm start` is `node
server.js`. The file owns the HTTP server and writes the address of
each connection onto the request before Next.js sees it. Whose word
about a client's address is believed beyond that is a setting with
three values (`CLIENT_IP_TRUST`: `none`, `proxy-address`,
`entry-secret`), read in one module, `lib/client-ip.ts`.

**Rationale**

- Code inside Next.js sees only headers, and every header can be sent
  by the client; Next.js fills `x-forwarded-for` in only when it is
  absent. The address of the connection is the one fact a client
  cannot choose, and only the owner of the HTTP server has it.
- A custom server is the supported way to get there:
  `http.createServer`, `req.socket.remoteAddress`,
  `next().getRequestHandler()`. Ruled out by the owner: patching the
  internals of Node.js or Next.js, and Node's experimental diagnostics
  channel.
- No new infrastructure service: the same process, one more file.
- One command for development and production, so that what is tried
  locally is what runs.
- Trust is declared, never guessed. A private address range is not a
  trust boundary on a platform whose private network other services
  share. Where the entry point cannot be recognised by its address it
  proves itself with a secret, and a request without the secret gets
  no address - not a fallback to the connection's.

**Implications**

- `next start` is not a way to run production: such a server serves
  nothing. `next dev` works except for what is limited per address.
- `output: "standalone"` is ruled out - Next.js cannot combine it with
  a custom server. A deployment ships `node_modules` and runs `node
  server.js`.
- `server.js` stays small and on public APIs; a test reads it to keep
  it so. It is plain JavaScript outside the build: the one thing it
  shares with the app, the header's name, is kept equal by a test.
- A request whose address cannot be established is refused where a
  limit counts per address, and nowhere else. Sessions and Google
  sign-in do not depend on the address.
- The address is used for the limits only: never logged, stored or
  attached to a session.
- The mode is chosen to match the hosting's entry point. Cloudflare
  in front would be an entry point of the `entry-secret` kind.
- `request.url` is still the server's own address; public links come
  from `appBaseUrl()`, and redirects inside the site are relative.

Details: `project-context/AUTH_AND_SECURITY.md → Client address`.

---

## Hosting: Railway over Vercel

**Decision**

Production is hosted on **Railway** (long-lived container), not Vercel
(serverless). A CDN (**Cloudflare**) is placed in front for edge
caching.

> Rationale below was scattered across plan docs
> (`docs/plans/IMPORT_BACKGROUND_JOBS.md`,
> `docs/plans/PERFORMANCE_TMDB_SCALING.md`,
> `docs/plans/STALE_REFRESH_VIA_TMDB_CHANGES.md`); this ADR
> consolidates it.

**Rationale**

- **Long-running work exceeds serverless timeouts.** Bulk import
  (500-item folders on cold TMDb cache) and the stale-refresh sweep
  (~16K rows, ~25–40 min, ~48K TMDb calls) run far past Vercel's
  function limits (60s default / 5min pro). A persistent process has no
  per-request hard kill.
- **Built-in cron.** Railway Scheduled Jobs run the `/changes` refresh,
  ranking snapshots, and (future) people refresh, sharing env vars with
  the web service. See `PRE_PRODUCTION_CHECKLIST § 1.2–1.5`.
- **Single-process assumption** (see ADR above) — the TMDb semaphore,
  in-flight dedup, and in-memory caches require one shared heap, which
  Railway's single instance provides and a serverless fan-out does not.

**Implications**

- **No built-in edge cache** (unlike Vercel). Cross-user response
  caching requires Cloudflare in front of the Railway public domain
  (free tier suffices) — see `docs/plans/PERFORMANCE_TMDB_SCALING.md`.
- Scaling out conflicts with the single-process assumption (above);
  vertical scale first, or refactor to shared-backend throttling.
- Scheduled jobs are a **go-live task**, not wired in dev — see
  `PRE_PRODUCTION_CHECKLIST § 1.2–1.5`.
