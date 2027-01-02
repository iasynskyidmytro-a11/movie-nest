# Invariants & Gotchas - an index

> One entry per non-obvious, cross-cutting fact that bites when it is
> missed: the rule, what breaks without it, a pointer to its home. **The
> linked source wins.** The explanation lives there, not here.
> `AUTH_AND_SECURITY.md` is an internal document (`AGENTS.md`, "Internal
> documents"); the code it describes carries the reasons in comments.

## Identity and data consistency

- **Composite identity** - a title is `(mediaType, tmdbId)`, never
  `tmdbId` alone (TMDb id `87108` is a movie AND a series). Key via
  `buildLibraryId`. → `lib/library-id.ts`, `DATABASE.md` ("Identity")
- **Soft-delete, never hard-delete** - a TMDb 404 sets `tmdbDeletedAt`,
  a 200 clears it in the same update; a hard delete would cascade into
  libraries and filmographies. Discovery surfaces filter the mark,
  library surfaces do not. → `DATABASE.md` ("Soft-delete")
- **Adult content is hidden on every surface, the library too** - a new
  read of titles, people or parts of a franchise takes the condition from
  `lib/adult-content.ts`, and a new way into the catalogue refuses an adult
  title. `isRelevantCredit` must not look at the mark: a refresh would delete
  stored works instead of hiding them. → `DATABASE.md` ("Adult content")
- **Shared catalog, per-user state** - no per-user fact on a catalog
  row; only the service layer writes the catalog. → `DATABASE.md`
  ("Write authority")
- **Several rows of a library are locked in the order of their ids** - a
  statement that changes many `UserMedia` rows takes them by `ORDER BY id FOR
  UPDATE` first. One that takes them in another order and one of the others can
  each hold what the other waits for, and PostgreSQL ends one of the two.
  → `app/api/movies/move/bulk/route.ts`
- **Write-side mappers throw on upstream drift; read-side tolerate.**
  → `lib/media-item-service.ts` (`pickCollection` vs `parseCollectionJson`)
- **BigInt revenue / budget** become Number only at the JSON boundary.
  → `lib/format-user-media.ts`, `lib/tmdb-enrichment.ts`
- **People name strings are ` * `-joined, never comma-split** - TMDb
  names contain commas. → `lib/people-names.ts`
- **A table the code reads is migrated before that code runs** - without
  `UserSession` nobody gets in; without `RateLimitCounter` every limited
  request is refused. A build never touches the database: only
  `npm run db:migrate` applies migrations. → `DATABASE.md` ("Important
  migrations")
- **A risky migration is rehearsed on a restored copy; never `prisma
  migrate reset`.** → `DATABASE.md` ("Changing the schema")

## Catalog freshness

- **No scheduler is wired** - the refresh, ranking and people jobs are
  scripts run by hand. → `DATABASE.md` ("Cache TTL policy")
- **The `/changes` refresh covers only movies and series** - not people,
  franchises or rankings. → `scripts/refresh-from-changes.ts`
- **Fail-closed CLI** - `refresh-from-changes.ts` only previews without
  `--commit`; `refresh-stale-rows.ts` writes unless `--dry-run`. Read a
  script's header before a real run. In PowerShell `npm run X -- --flag`
  loses the flag: use `npx tsx scripts/X.ts --flag`. → `DEBUGGING_GUIDE.md`
- **Top Rated and Top Grossing by year or by decade are snapshots; an all-time top
  and every other kind is a live query**, and misses a title that the catalog does not
  hold. A new kind never goes into `TopMovieRanking`: the people leaderboard counts
  every row. Refreshing a `MediaItem` changes no row of a snapshot, but it does
  change a rating top, whose order is read from `MediaItem`: the stored `rank` is
  not the shown place. Code that needs the places takes them from `TOP_PLACES`,
  code that needs the titles from `getTopMoviesByYear`. → `lib/ranking-service.ts`,
  `DATABASE.md` ("`TopMovieRanking`")
- **A list of TMDb names candidates for a top, not its members.** Every criterion of
  the top is checked before a title is stored for it and before the top is published,
  at each rebuild and for old members too. A title that falls out stays in the catalog.
  → `docs/ARCHITECTURE_DECISIONS.md` ("A list of TMDb names candidates for a top, not
  its members")
- **A franchise is discovered only when a NEW `MediaItem` is created** -
  one newly assigned to an existing movie stays a dangling reference
  until the backfill script runs. → `lib/movie-collection-service.ts`
- **A collection is refreshed on read only** (30-day TTL) - no job, no
  forced refresh except the backfill script and the first fill of its
  poster list. → `DATABASE.md` ("`MovieCollection` and
  `UserMovieCollection`")

## Runtime assumptions

- **Single process** - the TMDb semaphore, the sharing of in-flight
  requests and the in-memory caches need ONE long-lived instance.
  → `lib/tmdb.ts`; `docs/ARCHITECTURE_DECISIONS.md` ("Single-process
  runtime assumption", "Hosting: Railway over Vercel")
- **The app is started through `server.js`** (`npm run dev`,
  `npm start`) - only it knows the address of a connection. `next start`
  serves nothing in production; under a bare `next dev` sign-in by email
  is "temporarily unavailable". No `output: "standalone"`, no patching
  of Node.js or Next.js. → `AUTH_AND_SECURITY.md → Client address`
- **The app has no Server Actions and takes no `multipart/form-data`** -
  `server.js` answers such a `POST` with `400` itself, because Next.js prints
  a call of an action it does not know whole: the header of the caller and the
  paths of the server. A first action, or an upload of a file, needs another
  answer to that before the check is taken away. → `isServerActionCall` in
  `server.js`
- **An error is logged by its kind, not by its text, unless `NODE_ENV` is
  `development`** - `logError(where, err)` prints fields that are on a list
  or have a closed form: a new class of error is added to that list, or the
  log calls it "Error". What the error means is said in a phrase of ours: a text
  that is read to choose one is never handed on. `where` holds fixed words and values that are safe to
  print, such as the type and the TMDb number of a title or the pattern of a
  route. A value that a line did not have before is added to the list of the
  guard test, under the file it is in and with the reason why it is safe there.
  A caller whose `where` holds a value gives the operation in fixed words as the
  third argument: repetitions and incidents are put together by it.
  This holds for our own lines, not for what Next.js or a library prints itself.
  Prisma is set to print no error outside development (`createPrismaClient`), and
  in production `quiet` in `server.js` keeps Next.js from printing an error of a
  route or a page that it hands to `onRequestError` in `instrumentation.ts`.
  → `lib/error-kind.ts`, `lib/error-details.ts`, `lib/log-error.ts`,
  `__tests__/integration/server-log-safety.test.ts`; `docs/MONITORING.md`
- **A wrong setting is a `SettingError`, and its text never repeats the value
  that was found** - it is the one error whose text goes into the log, and a
  secret can stand in the wrong variable. It names the variable, the allowed
  values, a limit, or the number of the entry, and a value of another kind is
  refused by the same guard test. What `register()` throws goes through
  `printableError` first, except in development, because Next.js prints it
  whole. → `lib/setting-error.ts`, `instrumentation.ts`
- **A counter of the monitoring is a running total, never an increment** - a write is
  repeated when its outcome is not known. What an hour brought is the difference of two
  rows, so the last old row of a counter stays while its process runs. The calls of
  `lib/monitoring.ts` never throw, wait or query, whatever the monitoring behind them does:
  a request must not depend on them. Code that asks the monitoring in another way, as
  `server.js` has to, catches its errors itself.
  → `docs/MONITORING.md`; `docs/ARCHITECTURE_DECISIONS.md` ("Errors and counters are
  kept in PostgreSQL")
- **What a notice says leaves the app** - it goes to Telegram. A new value in
  `lib/monitoring/notices.ts`, or a new caller of `reportMailProblem`, has to be on the list of
  `server-log-safety.test.ts` with the reason why it may be read outside. → `docs/MONITORING.md`,
  "The notices"
- **`proxy.ts`, not `middleware.ts`** - the Next.js 16 name; it runs on
  the Node.js runtime. → `docs/authentication-explained.md` § 12
- **`request.url` / `request.nextUrl.origin` is the server's own
  address** - behind a proxy `localhost:<port>`, with a scheme the
  client can set (`X-Forwarded-Proto`). A redirect inside the
  site is a relative `Location` (a 307 with the header, as
  `app/session-expired/route.ts`; `NextResponse.redirect()` cannot); a
  link that leaves the app comes from `appBaseUrl()`
  (`lib/app-url.ts`). Never from `Host` or `X-Forwarded-*`.
- **A new outside source has to be added to the browser's policy** - an
  image host, player, font, script or API not named in
  `next.config.js → headers()` is refused. Do not tighten
  `Referrer-Policy`: the YouTube trailer then answers "Error 153".
  → `AUTH_AND_SECURITY.md → HTTP security headers`

## Client state and the interface

- **MediaStatusStore owns app-wide status sync** - publish via
  `setStatus`, read via the hooks; **no `router.refresh` for status**. A
  list of more than 50 MUST use per-card `useMediaStatus`.
  → `docs/architecture/media-status-architecture.md` (§ 5, § 7)
- **DeepDive = one Dialog + a `stack` array** (the sole source of
  truth); a level's data is cached on its entry; `STACK_CAP = 20`.
  → `docs/architecture/deep-dive-navigation.md`
- **Optimistic add = "apply returns rollback"** - `applyOptimistic`
  returns a `rollback` holding the prior value; an API failure calls it.
  → `lib/use-library-add-actions.ts`
- **The page of the Nest / Planned list is computed, never stored** -
  the state is the row the list stands at, in `Dashboard` only. No page
  number, no second sort or filter, no effect that keeps two in step.
  → `FEATURES.md` § 5a, `lib/list-position.ts`
- **The user's last step wins** - on `/nest` and `/wishlist` anything
  that changes the open title or the position after an `await` goes
  through `beginOperation`; a bare `setSelectedId` takes the view away
  from the user. → `FEATURES.md` § 5a
- **What the details of a title and the DeepDive window load is aborted when
  the title is left or the window closes** - while TMDb does not answer, the
  requests of three titles take every connection that a browser has over
  HTTP/1.1, and a move waits behind them, lost by a reload. Never abort a request that saves something. →
  `components/media-details.tsx` (`useExtrasTurn`)
- **Every path that saves the Watchlist mark on `/nest` or `/wishlist`
  calls `router.refresh()` after a successful answer** - the toggle of
  one title, the save of Edit Watchlist, Random Pick. Browser Back
  restores the page from the router's cache, as old as its last refresh.
  The page also refreshes itself when it is opened (`dashboard.tsx`), so
  without the first the old list only flashes; without both the row drops
  out of a filter until a hard reload. A move, a bulk
  move and a delete call it as well, for the cached lists of the two
  pages. `revalidatePath` does not help (Back issues no request), and
  an override kept in `sessionStorage` made the mark and the filter
  disagree after a move.
  Tested by `__tests__/e2e/library.spec.ts` (Back) and by
  `dashboard-list-position.test.tsx` (the refresh after the save of Edit
  Watchlist and of Random Pick). → `media-status-architecture.md` § 2
- **A new cursor keyword has to be mapped** - the cursors are the app's
  own pictures, mapped in the last section of `app/globals.css` (light
  and `.dark`), outside every cascade layer: inside one, the `cursor-*`
  class of Tailwind wins.
  → `FEATURES.md → UI conveniences worth knowing`
- **A dialog is made with `components/ui/dialog.tsx` or
  `alert-dialog.tsx`** - Radix gives Esc only to the layer opened last,
  so a toast above a dialog hands the key over, and only to the dialogs
  that these two register. A select, popover, menu or tooltip inside a
  dialog is not registered: if a toast comes while one is open, the first
  Esc closes the toast. → `components/ui/dialog-escape.tsx`
- **The styles of a new theme are computed before the transitions are
  back** - next-themes returns them after 1 ms; left to the next frame,
  every element of the page can start to fade at once. Checked again
  after an update of next-themes.
  → `app/providers.tsx` (`StylesBeforeTransitions`)

## Sessions

→ `AUTH_AND_SECURITY.md` ("Session architecture", "Log out", "Managing
sessions"); the public explanation: `docs/authentication-explained.md`.

- **A session is a row in `UserSession`; no row = no access** - the
  cookie only names it. The rules (30 days after the sign-in, 14 days
  idle) are in `lib/auth/sessions.ts`, which imports nothing from
  NextAuth.
- **`getSessionUserId()` (API routes) / `requireUserId()` (pages) is the
  only way to learn who is signed in** - `getToken` skips the registry.
  The one exception is `lib/auth/session-state.ts`, which asks the
  registry itself. A `null` of `getSessionUserId()` does not say that the
  session has ended: it is also the answer when the registry could not be
  asked. → `lib/auth/require-user.ts`
- **The `session` callback never throws when the registry cannot be
  asked** (it returns an empty object) - a throw makes NextAuth delete
  the cookie, and a database restart would sign everybody out. It throws
  only for a session that has really ended.
- **A return from Google is never processed while the request carries a
  session cookie** - the first statement of `signIn` in `lib/auth.ts`.
  Without it NextAuth links an unseen Google account to the user named
  in the cookie. Keep it first; do not narrow it.
  → `__tests__/integration/nextauth-oauth-callback.test.ts`
- **A session cookie is every cookie whose NAME STARTS WITH the session
  cookie's name** (`isSessionCookie()`); never test for the exact name.
- **`/session-expired` stays in `allPublicPaths`** (`proxy.ts`) - gated,
  a cookie that does not decode is never removed and Google sign-in
  loops for that browser. → `__tests__/unit/proxy.test.ts`
- **Only `lib/log-out.ts` calls NextAuth's `signOut()`** - alone it
  clears the cookie while the session lives on. The server refuses the
  direct call (`lib/auth/sign-out-gate.ts`): do not export NextAuth's
  handler as `POST` directly. → `__tests__/integration/log-out-paths.test.ts`
- **A `503` or no answer when a session is ended means "unknown", never
  "still active"**, and no message states an outcome that was not
  confirmed. → `__tests__/integration/unconfirmed-wording.test.ts`
- **A `401` never signs the browser out on the client** - it hands the
  page to `/session-expired` (`leaveThroughSessionExpired()`), which
  asks the registry again: during an outage a `401` can be wrong.
- **The server removes the session cookie only after a confirmed end of
  the session** - in `/session-expired` and after an account deletion.
  Never before, never with an answer that reports an error.
- **Every page under `app/(app)` calls `requireUserId()` first**, also
  when it needs no id: layouts are not rendered again on a navigation.
  → `__tests__/integration/app-pages-session-guard.test.ts`
- **The session id (`sid`) never leaves the server**, and a session
  route takes the owner from the caller's cookie, asks the registry for
  id AND owner together, answers 503 when it could not check, and does
  not touch the cookie. → `lib/auth/session-responses.ts`
- **After any NextAuth upgrade the stand checks are run again** - the
  outcomes above depend on how 4.24.15 treats an empty session and a
  throw.

## API, request limits and the caller's address

- **Every API handler checks the session itself**, a state-changing one
  the origin too, and an answer about the account is wrapped in
  `noStore`. A new route is tested for all three. → `API_FLOW.md`,
  `__tests__/integration/api-auth-guard.test.ts`, `api-cache-guard.test.ts`
- **A request limit that cannot be checked refuses the request** (503,
  or `SignInUnavailable`). Never catch `RateLimitUnavailableError` and
  go on, never count in memory instead, never answer 429 for it.
  → `AUTH_AND_SECURITY.md → Rate limiting`
- **A route that asks TMDb takes a place first** - `tmdbActionLimit()` or
  `tmdbReadLimit()`, made for that request and handed to the service as
  `beforeTmdb`, because only the service knows whether the database is enough.
  A service called without it is not limited, which is right for scripts alone.
  The error it throws carries the route's answer: it is no `502` and is not
  logged. → `lib/tmdb-request-limit.ts`, `API_FLOW.md`, "Asking TMDb"
- **The limiter's table is touched with raw SQL only, one statement per
  decision** - not through the Prisma model, never inside a transaction
  that does other work; time comes from the database. After a change
  run `rate-limit-postgres.test.ts` on a real PostgreSQL.
  → `lib/rate-limit-postgres.ts`, `TESTING_STRATEGY.md`
- **A caller's network address comes from `lib/client-ip.ts` and from
  nowhere else** - never read `x-forwarded-for` or another address
  header in a route. When the address cannot be established the function
  throws: let it, never put "unknown" or the proxy's address in its
  place. Do not log or store the address.
  → `AUTH_AND_SECURITY.md → Client address`
- **A counted request is given back once, by its own right**
  (`consumeReturnable()`), never retried, and only for the limits in
  `RETURNABLE_SCOPES` - emails per mailbox and of the whole site. A limit
  per network address or per account counts attempts. → `lib/rate-limit.ts`
- **The limits' form of an email address is not the account's** -
  `emailLimitKey()` is only the `id` of a request limit; accounts are
  found, created and linked by `normalizeEmail()`. → `lib/email-limit-key.ts`
- **An address typed by a person passes `readEmailAddress()` first** - before
  it is normalized, looked up, counted by a limit per address or mailed. The
  mail library reads a string as a mail header (a list, a display name, a
  comment), so anything but one plain address could be stored as one mailbox
  and delivered to another. The address that Google gives does not pass it:
  what protects its mail is that every recipient goes to the library as an
  address object. → `lib/email-address.ts`, `sendEmail()` in `lib/mailer.ts`
- **Prisma's `mode: "insensitive"` is ILIKE and escapes nothing**, `equals`
  included: `_` and `%` in the value match any characters. A search by an
  address escapes them. → `sameAddress` in `lib/auth/email-signin.ts`
- **Only fixed names leave a sign-in for the browser** - NextAuth sends
  on the message of whatever `authorize` or the `signIn` callback
  throws. `authorize` throws `SignInRefusal` with a known name; the
  `signIn` callback throws nothing. → `lib/auth.ts`,
  `__tests__/integration/nextauth-credentials-errors.test.ts`
- **What NextAuth reports is logged without its text outside development** -
  it builds errors out of the query string, so the text can be the
  caller's. `POST /api/auth/_log` is answered and dropped for the same
  reason. → `logger` in `lib/auth.ts`
- **Both account lookups of `issueEmailSignIn` run for every address** -
  otherwise the time of the answer tells whether an address has an
  account. No `??`, no `findFirst`. → `lib/auth/email-signin.ts`

## Outgoing mail

→ `AUTH_AND_SECURITY.md → Outgoing mail`; the code: `lib/mailer.ts`.

- **Every email takes a place in the site's limit first** -
  `reserveEmail()`, then `send` on what it gave, `release` in a `finally`.
  Nothing else calls `sendEmail`. Ask before anything is changed that the
  email was to announce: a new sign-in code replaces the pending one. What a
  closed limit means is each caller's to say: no code and no confirmation
  link, but a deletion that has happened stands. → `lib/mail-budget.ts`
- **A mail error is never logged as it is** - the server's answer names
  the recipient. Log `describeMailFailure(err).text`; elsewhere in code
  that handles addresses, `logError(where, err)` with no address in `where`. → `mail-log-safety.test.ts`
- **Mail never leaves without TLS** - no `ignoreTLS`, no
  `opportunisticTLS`, no `rejectUnauthorized: false`, no variable that
  allows plain text. `allowPlaintextToLoopbackForTests()` is for tests
  only; a test server with real TLS is trusted through
  `NODE_EXTRA_CA_CERTS`, never by switching a check off.
- **One connection, one message** - no `pool`, no reuse, no retry of a
  send.
- **The recipient is handed over as an address object**, never as a string:
  the library then takes one address or refuses the send.
- **An attempt is given back only on `recipientNeverSent`**, never on an
  error's code, `outcome` or `command`: with PIPELINING a refusal "at
  MAIL FROM" comes after the recipient was sent. After an "uncertain"
  send nothing is given back - the email may still arrive.
- **`lib/mailer.ts` drives the mail library, it does not replace it** -
  only the documented `SMTPConnection` client, no member that begins
  with an underscore, no SMTP command or socket of our own. After ANY
  update of `nodemailer`: "Updating nodemailer" in the reference.

## Tooling

- **Lint is not part of `next build`** - `npm run lint` is its own gate.
  ESLint is a development dependency: nothing the running app or the
  build needs may import it. → `eslint.config.mjs`
- **Dependencies are installed and changed with the one npm version that
  `README.md` names**, on a host too; npm 10 ignores `allowScripts`, npm 11
  applies it only in part. The Node.js of `.nvmrc` brings npm 11, so npm is
  installed on its own, in CI by the step "Install npm". After an update of
  Node.js through `.nvmrc` check `npm -v`: the new Node.js brings an npm of
  its own. Where it is not the version of `README.md`, install that one
  again, then try a clean install. The version in `README.md` and
  `NPM_VERSION` in `.github/workflows/ci.yml` change together, after a
  clean install was tried with the new one. After a lock-only change check
  that the disk followed. Never `--force`, never `--legacy-peer-deps`.
  → `README.md` ("Getting started"), `DEBUGGING_GUIDE.md`
- **`.nvmrc`, `engines.node` and the major version of `@types/node` name one
  line of Node.js and change together**, the `README.md` with them. The
  types decide which functions of Node.js the type check lets through, and
  a host may read `engines` before `.nvmrc`. → `package.json`
- **The PostgreSQL image is named by its minor version and its Debian
  suite, in three places that change together**: `docker-compose.yml`,
  `.github/workflows/ci.yml` and the command in `TESTING_STRATEGY.md`. A
  plain `postgres:16` stays at what a computer once downloaded, while CI
  takes the newest, and it moves to another Debian without notice. Another
  suite brings another version of the collations, and then the indexes on
  text have to be rebuilt. Nothing here reports a new minor version. Before
  an update its release notes are read for what asks for a REINDEX.
  → `docker-compose.yml`
- **A package that announces an install script needs a decision in
  `package.json`** (`allowScripts`, strict through `.npmrc`) - without
  one the install is refused. When `npm install <package>`, `npm update`
  or `npm audit fix` has changed Prisma, `npm install` is run once more,
  without names. → `DEBUGGING_GUIDE.md`
- **A test that needs the app's own copy of a module takes it from where
  the route takes it** - after a reset of the module registry
  (`rate-limit-postgres.test.ts`) a module imported at the top of the
  file is no longer the one a freshly imported route uses.
- **Sessions, headers and request limits are changed only with the
  owner's approval.** → `AGENTS.md` ("How the work goes")
