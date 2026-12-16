# Repository navigation map

> Where things live. Open these paths first when reasoning about a
> change.

| Concern | Path |
|---|---|
| Schema | `prisma/schema.prisma` |
| Catalog ingestion | `lib/media-item-service.ts` |
| People ingestion | `lib/person-cache.ts` |
| Library id helpers | `lib/library-id.ts` (`buildLibraryId` / `parseLibraryId` for `tmdb-{type}-{id}` synthetic ids) |
| People name-string format | `lib/people-names.ts` (`PEOPLE_NAME_SEPARATOR` = ` * `, `joinPeopleNames` / `splitPeopleNames` for `MediaItem.director/writer/actors`) |
| Library add/move action helper | `lib/library-actions.tsx` (`performLibraryAction` — single source for POST `/api/movies` (new edge) vs PATCH `/api/movies/[id]` (existing edge) + uniform success/error toasts). All client surfaces (movie-search, people-explorer FilmoCard + preview dialog, top-movie-card, the Top 10 mosaic, the Top 100 details pane, the DeepDive window, the franchise pane) funnel through this. Optimistic state mutation stays caller-side because each surface stores library status differently. |
| API routes | `app/api/*` |
| Public UI pages | `app/(public)/*` (`/`, `/login`, `/login/link`, `/terms`, `/privacy`). The former `/signup`, `/forgot-password`, `/reset-password`, `/verify-email` and `/login/code` were removed in stage 2 of the passwordless work (2026-11-23); `next.config.js → redirects()` sends them to `/login` |
| Protected UI pages | `app/(app)/*` (`/nest`, `/wishlist`, `/discover`, `/people`, `/top-movies`, `/franchises`, `/guide`, `/settings`, `/settings/delete-account`, `/auth/redirect`) |
| Layout-level auth guard | `app/(app)/layout.tsx` (`getServerSession` → `redirect("/session-expired")`); pages get the user id from `lib/auth/require-user.ts → requireUserId()` |
| App chrome (Header/Footer/bg) | `components/app-shell.tsx` (rendered by `(app)` layout for all protected routes) |
| Middleware protection | `proxy.ts` |
| API authorization guard (tests) | `__tests__/integration/api-auth-guard.test.ts` (every route file: 401 without a session, 403 from another origin) + `__tests__/integration/cross-user-access.test.ts` |
| Cache headers of API answers | `lib/no-store.ts` (`noStore` around every handler that answers with account data). Tests: `__tests__/unit/no-store.test.ts`, `__tests__/integration/api-cache-guard.test.ts` (every exported method of every route file is wrapped or listed as shared, with the reason). Rule: `API_FLOW.md → Cache headers` |
| Cursors (indigo set on the light theme, amber on the dark) | pictures in `styles/cursors/` (SVG drawing, PNG 38 px and 76 px, the hand 36 and 72; `-dark` files for the dark theme, 2 px smaller: 36 and 72, the hand 34 and 68); rules in the last section of `app/globals.css`; description: `docs/project-context/FEATURES.md` ("UI conveniences worth knowing") |
| Request limits (rate limiting) | `lib/rate-limit.ts` (keys as HMAC, verdicts, the `503` of a limit that cannot be checked, the cleanup timer started from `instrumentation.ts`), `lib/rate-limit-postgres.ts` (the production store: one atomic statement per decision), settings in `lib/env.ts → rateLimitConfig()`, table `RateLimitCounter`. Tests: `__tests__/unit/rate-limit.test.ts`, `rate-limit-postgres.test.ts`, `rate-limit-config.test.ts`, `instrumentation.test.ts`; `__tests__/integration/rate-limit-postgres.test.ts` (a real PostgreSQL, needs `TEST_DATABASE_URL`), `nextauth-credentials-errors.test.ts`. Description: `docs/project-context/AUTH_AND_SECURITY.md → Rate limiting` |
| Outgoing mail | `lib/mailer.ts` (the only place a message leaves the app: time limits, the three steps of a send over one connection, the two kinds of failure - `not_accepted` / `uncertain` -, when an attempt may be given back - `recipientNeverSent` -, what may be said about a failure in a log), `lib/error-kind.ts` (an error's class and code for a log line, never its message), `lib/email-limit-key.ts` (the form of an address the request limits count under - not the account's), templates in `emails/`. Senders: `lib/auth/email-signin.ts`, `app/api/account/delete/request/route.ts`, `app/api/account/delete/route.ts`. Tests: `__tests__/unit/mailer.test.ts` (the real mail library against a local SMTP stub), `email-limit-key.test.ts`, `error-kind.test.ts`, `__tests__/integration/mail-log-safety.test.ts`. Description: `docs/project-context/AUTH_AND_SECURITY.md → Outgoing mail` |
| The HTTP server the app is started with; the caller's network address | `server.js` in the project root (a Next.js custom server: `npm run dev` = `node server.js --dev`, `npm start` = `node server.js`; writes the address of the connection onto every request; port, interface, orderly stop). `lib/client-ip.ts` - the only place where a caller's address is worked out (`ipLimitKey()`, `clientAddress()`, the three trust modes); settings in `lib/env.ts → clientIpConfig()`; the start-up checks in `instrumentation.ts`. Tests: `__tests__/unit/server.test.ts`, `client-ip.test.ts`, `client-ip-config.test.ts`. Description: `docs/project-context/AUTH_AND_SECURITY.md → Client address` |
| HTTP security headers (CSP, framing, referrer, permissions, HSTS) | `next.config.js → headers()`; what each one is for and what was measured: `docs/project-context/AUTH_AND_SECURITY.md` ("HTTP security headers"). The title font served by the app itself: `styles/fonts/` (file and license), declared in `styles/glitch.css` |
| Local database (Docker) | `docker-compose.yml`; password and connection strings in the git-ignored `.env` |
| Seed-script safety check | `lib/local-database-guard.ts` (shared by `scripts/seed-user-library.ts` and `scripts/seed-test-account.ts`: local database only, no override) |
| Home page catalogue preview | `lib/home-preview.ts` → `app/(public)/page.tsx` → `components/how-it-works.tsx` (when the block is shown and how often the database is asked: `docs/project-context/PAGES.md → /`) |
| Lint configuration | `eslint.config.mjs` (flat config; which React Compiler rules are relaxed and why: `docs/project-context/KNOWN_ISSUES.md`) |
| Authentication | NextAuth configuration in `lib/auth.ts` + `app/api/auth/[...nextauth]/route.ts`. Passwordless: emailed code / link (`lib/auth/email-signin.ts`, `app/api/email-signin/request/route.ts`, `components/email-code-sign-in.tsx`, `components/email-link-sign-in.tsx`) or Google (`lib/auth/google-authority.ts`, `lib/auth/google-pending.ts`). The waiting time of a refused request for the email: `lib/rate-limit.ts` (`consume` / `peek` / `latestRetryAfterMs`), `lib/retry-after.ts` (seconds, minutes, the two sentences). Tests: `__tests__/unit/rate-limit.test.ts`, `__tests__/unit/retry-after.test.ts`, `__tests__/integration/email-signin-request.test.ts`, `__tests__/integration/email-signin-request-limits.test.ts` (the real limiter under a moved clock), `__tests__/components/email-code-sign-in.test.tsx` |
| Session check and revocation | `lib/auth.ts` (`jwt` callback creates the session row at sign-in, `session` callback asks the registry on every read) + `lib/auth/session-revoked.ts`; three-state helper `lib/auth/session-state.ts`; cookie cleanup and the 503 notice in `app/session-expired/route.ts` |
| Session registry | `lib/auth/sessions.ts` (create / check / end / list / cleanup; imports nothing from NextAuth), `lib/auth/device-label.ts`; table `UserSession`. Tests: `__tests__/unit/sessions.test.ts`, `__tests__/integration/user-sessions-postgres.test.ts` (real PostgreSQL, needs `TEST_DATABASE_URL`, guarded by `lib/test-database-guard.ts`) |
| Session management API | `app/api/account/sessions/route.ts` (`GET` list, `DELETE` all), `app/api/account/sessions/[id]/route.ts` (`DELETE` one), `lib/auth/session-responses.ts` (the shared 401 / 503). Tests: `__tests__/integration/sessions-api.test.ts`, `cross-user-access.test.ts`, and on PostgreSQL `user-sessions-postgres.test.ts` |
| Active sessions (Settings → Security) | `components/active-sessions.tsx` (list, "Sign out" per session, "Sign out from all devices"), mounted by `app/(app)/settings/page.tsx`; wording of the last activity in `lib/format-last-active.ts`; the marks of the system and the browser in `components/device-icons.tsx` (inline SVG, decoration only). Tests: `__tests__/components/active-sessions.test.tsx`, `__tests__/unit/format-last-active.test.ts` |
| Log out | `lib/log-out.ts` (the only caller of NextAuth's `signOut`): `logOut()` → `app/api/account/sessions/current/route.ts`, then NextAuth; used by `components/header.tsx`. `logOutEverywhere()` → `DELETE /api/account/sessions`, then NextAuth; used by `components/active-sessions.tsx`. `leaveThroughSessionExpired()` for a `401`. NextAuth's own sign-out action is behind `lib/auth/sign-out-gate.ts`, wired in `app/api/auth/[...nextauth]/route.ts`. Removing the session cookie: `lib/auth/session-cookie.ts` |
| Account deletion | `app/api/account/delete/request/route.ts` (emails the link) → `app/(app)/settings/delete-account/page.tsx` → `app/api/account/delete/route.ts`; token in `lib/auth/delete-token.ts` |
| Nest / Wishlist UI triplet | `components/dashboard.tsx` (state owner) + `components/media-list.tsx` (left column with bulk-action header above search; checkboxes / arrow→icon glyphs in edit mode) + `components/media-details.tsx` (right pane, frozen during edit modes) |
| Nest / Wishlist: page, open title, number of rows | `components/dashboard.tsx` (the state, `beginOperation`) + `lib/list-position.ts` (order, page, neighbour, rows that fit) + `hooks/use-rows-that-fit.ts` (measuring, shared with `/franchises`). The rules: `docs/project-context/FEATURES.md` § 5a. Tests: `__tests__/unit/list-position.test.ts`, `__tests__/components/dashboard-list-position.test.tsx` |
| Nest / Wishlist / Top 100: height of the panes, size of the poster | `--pane-h` in `app/globals.css` (the Top 100 sets its own: `TOP_PANE_HEIGHT` in `components/top-movies/top-movies-list.tsx`); `lib/details-poster.ts` (width of the poster, the file it loads). Test: `__tests__/components/media-details-poster.test.tsx` |
| Filters + Random Pick toolbar | `components/counters-bar.tsx` (single row: filters left, Random Pick cluster right with `border-l` divider) |
| Bulk Watchlist sync endpoint | `app/api/movies/watchlist/sync/route.ts` (atomic add+remove diff, library ids → `UserMedia.id` via two `tmdbId IN (...)` lookups split by `mediaType`; cap `MAX_TOTAL = 50000`) |
| Bulk Move endpoint | `app/api/movies/move/bulk/route.ts` (cross-page move, leaves `inWatchList` untouched like single-row move; same id-translation shape as `/sync`; cap `MAX_IDS = 50000`) |
| Discover page UI | `components/movie-search.tsx` (input + results + trending) + `components/discover-trending.tsx` (manually-refreshed Trending panel, localStorage cache `discover:trending:v2`, 12 h client cooldown) |
| Discover trending endpoint | `app/api/trending/route.ts` (TMDB `/trending/all/week` proxy, mixed movie + TV, slim shape) |
| Library snapshot for Discover badges | `app/api/movies/route.ts → GET ?summary=1` (returns slim `{id, inWishList}[]`; mounted by `MovieSearch` for "already in library" badges) |
| Edit-mode plans (retrospective) | `docs/plans/WATCHLIST_MULTI_SELECT_EDIT_MODE.md`, `docs/plans/BULK_MOVE_NEST_WISHLIST.md` |
| Library seed utility | `scripts/seed-user-library.ts` (`npx tsx scripts/seed-user-library.ts <email>` previews, `--commit` writes; local database only - `lib/local-database-guard.ts`, no override) — populates a user's `UserMedia` from the full `MediaItem` catalog; idempotent via composite unique on `(userId, mediaItemId)`. Used to stress-test bulk endpoints. |

For documentation:

- Architecture and behavioral details — `docs/project-context/`
- Agent operations and procedures — `docs/agent-operations/`
- Architecture decision records — `docs/ARCHITECTURE_DECISIONS.md`
- Long-form auth explainer — `docs/authentication-explained.md`
  (describes the system before 2026-11-23, with passwords; current
  description: `docs/project-context/AUTH_AND_SECURITY.md`)
- The index of open work - `internal/docs/OPEN_ISSUES_REGISTER.md` (kept with the internal documents)
- Account-deletion soft-delete plan - `docs/account-deletion-recovery-plan.md` (NOT going to be built: deletion is final by decision)

Agents must consult `docs/ARCHITECTURE_DECISIONS.md` before proposing
structural refactors affecting catalog model, authentication strategy,
identity keys, or ingestion authority.
