# Task playbook

> Safe modification procedures and canonical execution flows. Follow
> the listed steps in order; if a step appears unnecessary, explain
> why before skipping it.

---

## Common task procedures

### Add new API endpoint

1. check `docs/project-context/API_FLOW.md`
2. verify routing protection (`proxy.ts` allowlists)
3. confirm write authority matrix (`docs/project-context/PROJECT_OVERVIEW.md`)
4. implement route under `app/api/...`: session check first
   (`getServerSession(authOptions)` → 401), then `isSameOrigin` → 403
   for anything that changes state
5. return JSON response per `API_FLOW.md → API error contract`
6. run `npx vitest run __tests__/integration/api-auth-guard.test.ts` -
   it picks the new route up by itself; a deliberately public route or
   a read-only `POST` has to be added to its lists, with the reason
7. update documentation if behavior changed (`ROUTING.md` route table,
   `API_FLOW.md`)

### Modify Prisma schema

Before a risky migration: back up the database and test-restore the
backup; try a destructive migration on the restored copy first; never
`prisma migrate reset`. `prisma migrate dev` may offer
a reset when it sees drift - answer no. Migrations are applied only by
`npm run db:migrate` (`prisma migrate deploy`); a build does not touch
the database.

1. create migration (`npx prisma migrate dev --name <descriptive>`)
2. update `docs/project-context/DATABASE.md`
3. verify invariants
   (`docs/project-context/AI_DEVELOPMENT_GUIDELINES.md → Hard invariants`)
4. check uniqueness constraints
5. update `docs/project-context/API_FLOW.md` if request/response shapes change

### Add UI page

1. implement page in `app/...`
2. update `docs/project-context/PAGES.md`
3. update `docs/project-context/ROUTING.md` if access rules differ
4. update `docs/project-context/FEATURES.md` if user-visible

---

## Canonical execution flows

### Add movie to library

1. validate session
2. call `POST /api/movies`
3. ensure `MediaItem` exists via `lib/media-item-service.ts`
4. create `UserMedia` edge
5. return updated library state

### Search person

1. check `Person` cache
2. fallback to TMDB
3. persist using `lib/person-cache.ts`
4. attach library status projection

### Open media preview

1. call `GET /api/media/[mediaType]/[tmdbId]`
2. ensure `MediaItem` exists
3. do **not** create `UserMedia` edge

### Remove movie from library

1. call `DELETE /api/movies/[id]`
2. remove `UserMedia` only
3. never delete `MediaItem`

---

## Documentation update checklist

After completing any change:

- [ ] schema changed? — see `DATABASE.md`
- [ ] API behavior changed? — see `API_FLOW.md`
- [ ] routing changed? — see `ROUTING.md`
- [ ] ingestion pipeline changed? — see `PROJECT_OVERVIEW.md`
- [ ] shared catalog logic changed? — see `CATALOG_MODEL.md`
- [ ] architectural invariants changed? — see `ARCHITECTURE_DECISIONS.md`

When in doubt, consult `DOCUMENTATION_SYNC_POLICY.md`.

---

## Smoke scripts

Manual end-to-end checks that hit the real TMDB API. Use after
touching `lib/tmdb.ts` (or anything that affects the request budget /
retry / concurrency invariants) to confirm production-shaped
behaviour. Each is a one-shot CLI, no DB writes, no fixtures.

### `npm run smoke:tmdb-cap`

Fires 20 parallel `getMovieDetails` against real TMDB. Patches
`global.fetch` to count actual outbound HTTP calls (not async-
function entries) and reports the maximum simultaneous in-flight
count vs the configured `TMDB_MAX_CONCURRENCY`. Use after:

- Changing `TMDB_MAX_CONCURRENCY` env or default
- Refactoring `tmdbFetch` body / semaphore wiring
- Suspecting a regression where a code path bypasses the limiter

Pass criterion: `Max simultaneous fetch ≤ TMDB_MAX_CONCURRENCY`,
0 retries, 20/20 OK, total wall-time ≈ `(20 / cap) × per-call latency`.

### `npm run smoke:tmdb-jitter`

Mocks `global.fetch` to return 429 + `Retry-After: 1` for the first
`TMDB_MAX_CONCURRENCY` calls, then OK. Measures actual retry
wake-up timestamps to confirm jitter is being applied (without
jitter, all retries fire at exactly t=1000ms — thundering herd
risk). Use after touching the backoff helpers in `lib/tmdb.ts`.

Pass criterion: retries spread between t=1000 and t=1500 ms (the
0-500 ms jitter window). Output prints each retry's wake-up time
so the spread is visible by eye.
