# Invariants & Gotchas — Agent Orientation Index

> **Thin index, NOT a knowledge base.** Each line is a non-obvious,
> cross-cutting fact that bites you if you miss it — plus a pointer to
> the authoritative source. Per `AGENTS.md` ("Where to read"), **the linked
> file/doc wins**; this page only helps you find it fast.
>
> **Rule for editing:** keep entries to one line + a link. If you feel
> the urge to explain here, explain in the linked doc instead — content
> that lives in two places drifts. New non-obvious invariant → add a
> one-liner here pointing at its real home.

---

## Identity & data model

- **Composite identity** — a media item is `(mediaType, tmdbId)`, never
  `tmdbId` alone (TMDb id `87108` = a movie AND a TV series). Key via
  `buildLibraryId`. → `lib/library-id.ts`, `docs/architecture/deep-dive-navigation.md §4`
- **Soft-delete, never hard-delete** — TMDb 404 sets `tmdbDeletedAt`; a
  200 clears it (symmetric undelete). Hard-delete would CASCADE and lose
  user libraries / filmography. → `lib/media-item-service.ts`, `lib/person-cache.ts`, `prisma/schema.prisma`
- **Write-side mappers throw on upstream drift; read-side tolerate** —
  same validation, opposite failure mode by layer. → `lib/media-item-service.ts` (`pickCollection` vs `parseCollectionJson`)
- **BigInt revenue/budget** — stored as BigInt, converted to Number only
  at the JSON serialization boundary. → `lib/format-user-media.ts`, `lib/tmdb-enrichment.ts`
- **People name strings are ` * `-joined, never comma-split** — TMDb
  names contain commas (`"Meghan, Duchess of Sussex"`); read/write only
  via `splitPeopleNames` / `joinPeopleNames`. → `lib/people-names.ts`, `docs/project-context/DATABASE.md` (MediaItem note)
- **Shared catalog model** — one row per title/person/collection shared
  across users; per-user facts live in `UserMedia` / overrides. → `docs/agent-operations/CATALOG_MODEL.md`

## Runtime assumptions (deploy-shaped)

- **Single-process assumption** — the process-wide TMDb semaphore
  (`pLimit`), in-flight request dedup, and in-memory caches all require
  ONE long-lived instance. This is why hosting is **Railway, not Vercel
  serverless**. → `lib/tmdb.ts`, `lib/person-cache.ts`; ADRs "Single-process runtime assumption" + "Hosting: Railway over Vercel" in `docs/ARCHITECTURE_DECISIONS.md`
- **Fail-closed CLI + Windows npm flag bug** — refresh scripts preview by
  default; real runs need `--commit` via **direct tsx** (in PowerShell
  `npm run X -- --flag` loses the flag; Git Bash, cmd and Linux pass it). → `scripts/refresh-from-changes.ts` header, `docs/project-context/KNOWN_ISSUES.md → npm run X -- --flag`

## Data freshness — what is and isn't covered

- **`/changes` pipeline covers only movie/tv** — people, franchises, and
  top-rankings are NOT in it. → `docs/plans/STALE_REFRESH_VIA_TMDB_CHANGES.md`, `docs/plans/STALE_REFRESH_PEOPLE_VIA_TMDB_CHANGES.md`
- **Cron is not wired (pre-prod)** — refresh/ranking/people jobs are
  scripts only; scheduler is a go-live task. → `docs/PRE_PRODUCTION_CHECKLIST.md §1.2–1.5`
- **Top-of-year = materialized snapshot** (order from TMDb `/discover`,
  not a DB formula); **all-time top = live DB query**. Refreshing a
  MediaItem does NOT re-rank the per-year top. → `lib/ranking-service.ts`
- **Franchises discovered only on NEW MediaItem create** (lazy-fetch),
  not on refresh — a newly-assigned franchise on an existing movie stays
  a dangling ref until the backfill runs. → `lib/media-item-service.ts` (`getOrCreateMediaItem`), `lib/movie-collection-service.ts`
- **Collection refresh is lazy-on-read only** (30-day TTL) — no cron, no
  API force-refresh except the backfill script. → `lib/movie-collection-service.ts`

## Client state & UI sync

- **MediaStatusStore owns app-wide status sync, not DeepDive** — publish
  via `setStatus`, read via per-key/overlay hooks; **no `router.refresh`
  for status**. → `docs/architecture/media-status-architecture.md`
- **per-key vs subscribeAll fan-out** — large lists (>50) MUST use
  per-card `useMediaStatus`; ≤50 may use `subscribeAll`. → `media-status-architecture.md §5, §7`
- **DeepDive = single Dialog + a `stack` array** (sole source of truth);
  per-level data cached on the entry's `resolvedData` (back = no refetch);
  `STACK_CAP = 20`. → `docs/architecture/deep-dive-navigation.md`, `contexts/deep-dive-context.tsx`
- **Optimistic add = "apply returns rollback" closure** — `applyOptimistic`
  publishes the new status and returns a `rollback` capturing the prior
  value; on API failure the hook calls it. → `lib/use-library-add-actions.ts`, `components/deep-dive/deep-dive-movie-content.tsx`
- **The page of the Nest / Planned list is computed, never stored** —
  the state is the row the list stands at, in `Dashboard` only. Do not
  add a page number, a second sort or filter, or an effect that keeps
  two of them in step. → `FEATURES.md § 5a`, `lib/list-position.ts`
- **The user's last step wins** — on `/nest` and `/wishlist` anything
  that changes the open title or the position after an `await` goes
  through `beginOperation` in `Dashboard`; a bare `setSelectedId` there
  takes the view away from the user. → `FEATURES.md § 5a`

## Sessions

- **A session is a row in `UserSession`; no row = no access.** The
  cookie only names it. `lib/auth/sessions.ts` owns the rules (30 days
  after the sign-in, 14 days idle) and imports nothing from NextAuth.
- **The `session` callback asks the registry on every read and must
  never throw when the registry cannot be asked** - it returns an empty
  object then. A throw makes NextAuth delete the cookie, and a short
  database restart would sign everybody out. It throws only for a
  session that has really ended.
- **`getServerSession` is the only way to learn who is signed in.**
  Decoding the cookie yourself (`getToken`) skips the registry. The one
  allowed exception is `lib/auth/session-state.ts`, which asks the
  registry itself.
- **A return from Google is never processed while the request carries a
  session cookie.** The first statement of the `signIn` callback in
  `lib/auth.ts` returns `/session-expired` for it. Without that NextAuth
  links a Google account it has not seen to the user named in the cookie
  - decoded only, revoked or not - and a new session follows. Keep it
  first, before any read or write; do not narrow it to "a valid
  session" or to the Google branch that needs an email
  (`__tests__/integration/nextauth-oauth-callback.test.ts`,
  `AUTH_AND_SECURITY.md → Account linking (Google)`).
- **A session cookie is every cookie whose NAME STARTS WITH the session
  cookie's name** (`isSessionCookie()` in `lib/auth/session-cookie.ts`):
  that is how NextAuth itself collects the token. Never test for the
  exact name or a fixed pattern - a renamed cookie would slip past the
  check and still be a session for NextAuth.
- **`/session-expired` must reach its handler whatever the cookie is.**
  It is listed in `allPublicPaths` in `proxy.ts`. Gated, a cookie that
  does not decode is never removed, and Google sign-in loops for that
  browser (`__tests__/unit/proxy.test.ts`).
- **No message states an outcome that was not confirmed.** After a
  `503`, a time limit or no answer: not "you are still signed in", not
  "nothing was deleted", not "your session has ended"
  (`__tests__/integration/unconfirmed-wording.test.ts`).
- **Only `lib/log-out.ts` calls NextAuth's `signOut()`.** On its own
  `signOut()` clears the cookie while the session lives on. A new
  sign-out control goes through `logOut()` or `logOutEverywhere()`
  (`__tests__/integration/log-out-paths.test.ts`). The server enforces
  it too: `POST /api/auth/signout` answers 409 for a session that is
  still valid (`lib/auth/sign-out-gate.ts`) - do not export NextAuth's
  handler as `POST` directly again.
- **A `503` or no answer to a request that ends a session means
  "unknown", never "still active".** The statement may be carried out
  by PostgreSQL after the answer. Interface text says "couldn't
  confirm", clears nothing, and reads the state again
  (`components/active-sessions.tsx`).
- **A `401` never signs the browser out on the client.** It hands the
  page to `/session-expired` (`leaveThroughSessionExpired()` in
  `lib/log-out.ts`), which asks the registry again - during an outage a
  `401` can be wrong.
- **The session cookie is removed by the server only after a confirmed
  end of the session**: in `/session-expired` (found ended) and in
  `POST /api/account/delete` (account just deleted). Never before, and
  never on an error path.
- **Every page under `app/(app)` calls `requireUserId()` first**, also
  when it needs no id: layouts are not rendered again on a navigation
  inside the app (`__tests__/integration/app-pages-session-guard.test.ts`).
- **The session id (`sid`) never leaves the server.** Do not copy it
  onto the session object. (The list of one's own sessions does show
  their ids - as handles for ending them; an id opens nothing without
  the encrypted token.)
- **A session route takes the owner from the caller's cookie, never
  from the request**, asks the registry for id AND owner together, and
  answers 503 - not 401, not success - when it could not check or
  confirm (`lib/auth/session-responses.ts`). It does not touch the
  cookie.
- **The `UserSession` table must exist before this code runs.** A
  deploy without the migration locks everybody out (nothing is lost).
- Re-run the stand checks after any NextAuth upgrade: the three
  outcomes above depend on how 4.24.15 treats an empty session and a
  throw (`AUTH_AND_SECURITY.md`).

## Framework & tooling (Next.js 16)

- **`proxy.ts`, not `middleware.ts`** — the Next.js 16 name for the same
  thing; it runs on the Node.js runtime. → `docs/project-context/ROUTING.md`
- **Every API handler checks the session itself**, state-changing ones
  the origin too; a new route is tested for both automatically. → `__tests__/integration/api-auth-guard.test.ts`, `AUTH_AND_SECURITY.md → API authorization rules`
- **Lint is its own gate** — not part of `next build`; `npm run lint`
  must stay at zero. Six React Compiler rules are relaxed on purpose.
  ESLint is a development dependency (since 2026-12-05): nothing the
  running app or the build needs may import it. → `eslint.config.mjs`, `docs/project-context/KNOWN_ISSUES.md → Configuration / ops`
- **Dependency changes need npm 11 or newer** — check `npm -v`. npm 10
  crashes on `npm audit fix` and some updates (its own bug, triggered
  by our `overrides`); where npm is older use `npx -y npm@11 ...`.
  Installing from the lock file works with any npm. After a lock-only
  change (`--package-lock-only`) check that the disk followed: npm can
  report "up to date" while the old version is still installed. Never
  `--force`, never `--legacy-peer-deps`. → `KNOWN_ISSUES.md → Dependency audit`
- **A build never touches the database; migrations are `npm run db:migrate`** —
  nothing applies them automatically (until 2026-11-24 the build did). → `KNOWN_ISSUES.md → The build needed the database`, `docs/project-context/DATABASE.md`
- **The browser is told what it may load - a new outside source has to be
  added to the policy** — an image host, a player, a font, a script or an
  API called from a page that is not named in `next.config.js → headers()`
  is refused by the browser (its console says so). And do not tighten
  `Referrer-Policy`: without it the YouTube trailer answers "Error 153". → `AUTH_AND_SECURITY.md → HTTP security headers`
- **Cursors are the app's own pictures - a new cursor keyword has to be
  mapped** — `cursor-grab`, `cursor-move` and the like show the system
  cursor until the last section of `app/globals.css` maps them - twice, for
  the light set and, under `.dark`, for the dark one. Keep that
  section last in the file: it puts `@tailwind variants` before itself,
  otherwise `disabled:cursor-*` would override it. → `docs/project-context/FEATURES.md → UI conveniences worth knowing`
- **A request limit that cannot be checked refuses the request** — the
  limiter throws `RateLimitUnavailableError`; a route answers 503
  (`limitRefusal`), a sign-in is refused as `SignInUnavailable`. Never
  catch it and go on, never fall back to counting in memory, and never
  answer 429 for it. → `AUTH_AND_SECURITY.md → Rate limiting`
- **The limiter's table is touched with raw SQL only, one statement per
  decision** — not through the Prisma model, and never inside a
  transaction that does other work (a row lock held longer than one
  statement makes other requests wait). Time comes from the database
  (`clock_timestamp()`), not from the app. Run
  `rate-limit-postgres.test.ts` on a real PostgreSQL after any change:
  a pretend database does not notice a statement PostgreSQL refuses. → `AUTH_AND_SECURITY.md → Rate limiting`, `TESTING_STRATEGY.md`
- **Only a closed list of names may be thrown out of `authorize`** —
  NextAuth sends the message of that error to the browser. Throw
  `SignInRefusal` with a known name; everything else becomes
  `SignInUnavailable`. → `AUTH_AND_SECURITY.md → Email code provider`
- **A caller's network address comes from `lib/client-ip.ts` and from
  nowhere else** — `ipLimitKey(scope, headers)` for a limit,
  `clientAddress(headers)` otherwise. Never read `x-forwarded-for`,
  `x-real-ip` or any other address header in a route: every header can
  be sent by the client. The function throws when the address cannot
  be established - let it (`limitRefusal(() => ipLimitKey(...))` turns
  that into the 503); never put "unknown", a random value or the
  proxy's address in its place. Do not log or store the address.
  (Originally `getIp()` read the first segment of `x-forwarded-for`;
  removed 2026-12-05.) → `AUTH_AND_SECURITY.md → Client address`
- **The app is started through `server.js`** — `npm run dev`, `npm
  start`. Only that file knows the address of a connection. `next
  start` serves nothing in production; under a bare `next dev` sign-in
  by email answers "temporarily unavailable". Do not switch the build
  to `output: "standalone"`, and keep that file on public APIs - no
  patching of Node.js or Next.js. → `AUTH_AND_SECURITY.md → Client address`
- **`request.url` / `request.nextUrl.origin` is the server's own
  address, not the public one** — behind a proxy it reads
  `localhost:<port>`, and its scheme follows the client's
  `X-Forwarded-Proto`. A redirect inside the site is a relative
  `Location` (`NextResponse.redirect()` cannot do that - send a 307
  with the header, as `app/session-expired/route.ts` does); a link
  that leaves the app comes from `appBaseUrl()` (`lib/app-url.ts`).
  Never from `Host` or `X-Forwarded-*`. (`/session-expired` got this
  wrong until 2026-12-05.) → `KNOWN_ISSUES.md`
- **A mail error is never logged as it is** — not its message, not the
  object: the mail server's answer names the recipient. Log
  `describeMailFailure(err).text` (`lib/mailer.ts`); for any other
  error in code that handles addresses, `errorKind(err)`
  (`lib/error-kind.ts`). `mail-log-safety.test.ts` reads the source
  and fails on a new log line that hands an error or an address to the
  console. → `AUTH_AND_SECURITY.md → Outgoing mail`
- **Only `not_accepted` may be undone** — a failed send is either
  certainly not taken by the mail server or "uncertain" (it may still
  arrive). Never retry a send, and never give anything back after an
  uncertain one. → `AUTH_AND_SECURITY.md → Outgoing mail`
- **An attempt is given back on `recipientNeverSent`, never on an
  error's code alone** — it is true only when `lib/mailer.ts` itself
  had not yet handed the message to the connection (`handedOver`, set
  right before the one `connection.send(`) AND the failure is on the
  agreed list. With PIPELINING the mail library writes sender,
  recipient and DATA in one packet, so "refused at MAIL FROM" is after
  the recipient was sent; and every broken connection reads "at CONN".
  Do not move the note, do not derive the right from `outcome`, a
  response code or `command`. → `AUTH_AND_SECURITY.md → Outgoing mail`
- **Mail never leaves without TLS** — `encryptionFor()` in
  `lib/mailer.ts`: port 465 is TLS from the first byte, every other
  port sets `requireTLS`, and `tls: { rejectUnauthorized: true }` is
  stated. Never add `ignoreTLS`, `opportunisticTLS`,
  `rejectUnauthorized: false` or an environment variable that allows
  plain text. The only exception is `allowPlaintextToLoopbackForTests()`
  - a test, a literal loopback address, not production; no code of the
  app may call it. A test mail server that is to be reached with real
  TLS gets its certificate trusted through `NODE_EXTRA_CA_CERTS` of
  the sending process, never by switching a check off.
  → `AUTH_AND_SECURITY.md → Outgoing mail → Encryption on the way to the mail server`
- **One connection, one message** — `lib/mailer.ts` makes a new
  `SMTPConnection` for every send and closes it after; no `pool`, no
  reuse, no retry. A reused connection would make "nothing of this
  message has been sent on it yet" untrue.
- **`lib/mailer.ts` drives the mail library, it does not replace it**
  — only the documented part of `nodemailer` (the `SMTPConnection`
  client: `connect`, `allowsAuth`, `login({ user, pass })`, `send`,
  `close`, the `error` event), never a member that begins with an
  underscore, never an SMTP command or a socket of our own. Every way
  a send ends - also the 30 seconds of the whole send - goes through
  the one `answer()` that calls `close()`. After ANY update of
  `nodemailer`: `AUTH_AND_SECURITY.md → Outgoing mail → Updating
  nodemailer`.
- **A counted request is given back once, by its own right** —
  `consumeReturnable()` hands out a one-shot function; it is never
  called twice with effect and never retried, also after a time-out
  (the database may still carry the first statement out). Only limits
  in `RETURNABLE_SCOPES` - emails per mailbox. A limit per network
  address or per account is never given back: it counts attempts.
  → `AUTH_AND_SECURITY.md → Request limits → Giving a counted request back`
- **A test that needs the app's own copy of a module must take it from
  where the route takes it** — `rate-limit-postgres.test.ts` resets
  the module registry in one test ("a copy of the app started
  later"); after that a module imported at the top of the file is no
  longer the one a freshly imported route uses. Setting test limits on
  the old copy of `lib/mailer.ts` made sends wait the real 10 and 20
  seconds. Import it dynamically next to the route.
- **The limits' form of an email address is not the account's** —
  `emailLimitKey()` (`lib/email-limit-key.ts`) is only ever the `id`
  of a request limit. Finding, creating and linking an account uses
  `normalizeEmail()` and nothing else. A provider is added to the
  list only when its own documentation says `name+tag@` is the
  mailbox of `name@`. → `lib/email-limit-key.ts`
- **Both account lookups of `issueEmailSignIn` run for every address,
  and the second has no "first match is enough"** — otherwise the time
  of the answer tells whether an address has an account. Do not turn
  it back into `??` or `findFirst`. → `AUTH_AND_SECURITY.md → Outgoing mail`
- **Sessions, headers and rate limits are changed only with the owner's
  approval** - read the security reference before touching them. → `AUTH_AND_SECURITY.md`

## Meta

- **Source files win over docs** — if a doc conflicts with `schema.prisma`
  / `proxy.ts` / `lib/*`, the source is truth; fix the doc and
  surface the conflict. → `AGENTS.md`
- **Failure-path discipline (§15)** — every try/catch, external call, or
  state flag must design the 404 / failure / deletion branch explicitly.
  → `docs/project-context/AI_DEVELOPMENT_GUIDELINES.md §15`
- **Where things live / how to do a task** → `docs/agent-operations/REPO_NAVIGATION_MAP.md`, `docs/agent-operations/TASK_PLAYBOOK.md`, `docs/agent-operations/DEBUGGING_GUIDE.md`
