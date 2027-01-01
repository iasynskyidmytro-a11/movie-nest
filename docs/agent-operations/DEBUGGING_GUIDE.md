# Debugging guide

> Symptoms that are specific to Movie Nest, their causes and where to
> look. Match the symptom to a known failure mode before guessing a fix.
> `AUTH_AND_SECURITY.md` and `DATABASE_LOCAL.md` are internal documents
> (`AGENTS.md`, "Internal documents").

## Catalog and data

- **Duplicate `MediaItem` rows** - almost always a bypass of
  `getOrCreateMediaItem`, which inserts under the composite unique key.
  Look for a call site that builds a `MediaItem` by hand.
- **The wrong title, or a uniqueness error** - a lookup that omits
  `mediaType` against the `(tmdbId, mediaType)` key. The pattern:
  `app/api/movies/[id]/route.ts → resolveUserMedia`.
- **A bulk action answers "0 added, 0 removed" although rows were
  changed on screen** - the route filtered by the ids the client sent
  without translating them: a library id is not the id of a row
  (`docs/ARCHITECTURE_DECISIONS.md`, "Synthetic library ids on the
  wire"). **A bulk Save that takes seconds** on a large library is the
  other mistake of the same place: one predicate per id instead of one
  join of all the ids with the titles (`API_FLOW.md`, "Bulk operations").
- **A person page without credits** - `creditsSyncedAt` is null and
  there are no `PersonCredit` rows: a prefilled `Person` that
  `refreshPersonCache` has not refreshed yet.
- **Data looks stale although nothing failed** - the TTL has not passed.
  Compare `detailsSyncedAt` / `creditsSyncedAt` / `tmdbSyncedAt` with
  `DATABASE.md` ("Cache TTL policy"); the core fields of a title are
  refreshed only when a script is run.
- **`UnreadableTmdbAnswerError` in the log** - TMDb answered with
  something else than was asked for: about another title, without a name,
  or without a part that is needed. Where stored data is served or kept
  instead, the line has the number of the title, the franchise or the person,
  and the next refresh asks again. With nothing stored the request fails, and
  the line of its route can be without a number, such as `[posters] failed`:
  repeat the request in development to see what the answer was about.
  The details of a title are a plain `Error` in the log instead when they have
  neither `title` nor `name`, or both, when they are of the other media type,
  or when the franchise in them cannot be read.
- **"column ... does not exist" / "table ... does not exist" after
  pulling changes, in the log of production `P2022` / `P2021`** - a
  migration is pending. Nothing applies migrations automatically: `npm run
  db:migrate` (back up the database first).
- **`function unaccent(unknown, text) does not exist`** - the database, or
  the dump, is without the migration
  `20261220120000_schema_qualify_immutable_unaccent`: `immutable_unaccent()`
  calls `unaccent()` without a schema name there, and the caller has an
  empty `search_path`.
  - In the log of the server, from an automatic ANALYZE of `MediaItem`:
    apply the migration (`npm run db:migrate`).
  - From `pg_restore`, on `media_item_title_search_idx`: the data arrives,
    that index does not. Restore such a dump in two steps - the `pre-data`
    and `data` sections first, then `post-data` with the public schema on
    the search path - and apply the migration to the result. A dump that
    holds the migration is restored by a plain `pg_restore`.
- **The home page and the sign-in page have no posters, or some are
  missing** - `LANDING_IMAGES` is not set, or it lacks those images. The
  server says at its start which: `[landing-images]` in the log. The
  database has no part in it. How the setting is made:
  `docs/project-context/FEATURES.md`, "The images of the home page and the
  sign-in page". With a complete setting TMDB does not have the image any
  more, or the browser cannot reach its image host. The same holds for the
  User Guide with `GUIDE_IMAGES` and `[guide-images]`: "The images of the
  User Guide" there.

## Sign-in

- **Sign-in email not sent** - `POST /api/email-signin/request` answers
  `502` and the server log has `[email-signin] Failed to send the
  sign-in email`, followed by the kind of the failure - never by an
  address:
  - `EAUTH 535 ...` - the mail server refuses our credentials;
  - `EENVELOPE 5xx at MAIL FROM` - it refuses us as a sender (a quota
    used up looks like this); `... at RCPT TO` - that one recipient;
  - `EENVELOPE at API` - the mail library itself refused an address before
    it connected. On every send: `FROM_EMAIL` is not `address` or
    `Name <address>` (quotes that became a part of the value, for example).
    For one account: its stored address is not one plain address;
  - `ETIMEDOUT CONNECT_TIMEOUT` / `GREETING_TIMEOUT`, `ESOCKET
    ECONNREFUSED` - it cannot be reached;
  - `ESOCKET DEPTH_ZERO_SELF_SIGNED_CERT`,
    `ERR_TLS_CERT_ALTNAME_INVALID` and the like - its certificate did
    not check out; nothing was sent after that;
  - `ESOCKET ERR_SSL_WRONG_VERSION_NUMBER` - port 465, and the server
    does not speak TLS there;
  - `ETLS 5xx at STARTTLS` (or `4xx`) - the server gave no TLS on that
    port. Nothing was sent: TLS is required. Check `SMTP_PORT` (465 for
    TLS from the first byte, otherwise the provider's STARTTLS port);
  - `SMTP is not configured` - check `SMTP_*` / `FROM_EMAIL`;
  - "(result unknown - the email may still arrive)" - the conversation
    broke after the message was handed over.

  Without mail nobody without Google can sign in. With
  `NODE_ENV=development` the code is also printed to the server console.
- **"Too many sign-in emails" although no email arrived** - five failed
  sends within the hour that were NOT given back to the address. Given
  back (the address stays open): the server was never reached or never
  got as far as the message - `ECONNREFUSED`, `EDNS`, the connect /
  greeting / upgrade time-outs, `ETLS`, `EAUTH`, anything `at EHLO` /
  `at STARTTLS`, `SMTP is not configured`. Not given back: a refusal in
  the greeting (`EPROTOCOL ... at CONN`), `at MAIL FROM`, `at RCPT TO`,
  `at DATA`, `EENVELOPE at API`, `DEADLINE` (the whole send ran out of
  its 30 seconds), a certificate or TLS code, every "(result unknown
  ...)". The limit per network address counts every attempt either way.
- **Emailed code or link refused** - `signIn("email-code")` returns
  `EmailCodeInvalid`, `EmailCodeExpired` (10 minutes), `EmailCodeLocked`
  (5 tries per code, 15 per hour per address), `EmailLinkInvalid`,
  `EmailLinkExpired` or `RateLimit` in `error`. Logic:
  `lib/auth/email-signin.ts`.
- **A sign-in fails with a server error right after the code was
  accepted** - the session row could not be stored (`createSession` in
  the `jwt` callback). The code is used up; request a new one.
- **"Sign-in by email is temporarily unavailable" although the database
  is fine** - look for a `[client-ip]` line in the server log; it names
  the kind. `no-connection-address`: the app was started with `next
  dev` / `next start` instead of `npm run dev` / `npm start`.
  `secret-missing` / `secret-wrong`: the request did not come through
  the trusted entry point, or the two sides hold different secrets.
  `address-header-missing` / `-repeated`: the trusted proxy did not
  overwrite its header. The nickname change answers `503` for the same
  reasons. A `[rate-limit]` line instead points at the limiter's store.
  `[mail-budget] all ... emails are used`: the site's limit on emails was
  reached. This line and the one at 80 % show the places taken at the moment
  they were written: when a failed send gives its place back, the limit can
  be open again before the time in the line. Each is written once for a
  window and process: look further back than the first refusal somebody
  reports, and expect no second line when the limit closes again.
  `MAIL_DAILY_LIMIT is 0`, at the start of the server: all mail is stopped.
  A changed `MAIL_DAILY_LIMIT` counts from the next start, also inside a
  window.
- **Google sign-in lands on `/login` asking for a code** - not a
  failure: Google does not host that address, so it is confirmed with
  the emailed code first (`lib/auth/google-authority.ts`).
  `/login?error=AccessDenied` means Google did not report the email as
  verified. The `signIn` callback in `lib/auth.ts` is the diagnostic
  point.
- **Google sign-in ends with "Temporarily unavailable"** - a check of ours
  failed with an error. Look for `[auth] Google sign-in could not be
  checked: ...` in the server log; the class and code of the error follow.
- **Google sign-in ends with "An authentication error occurred"** - a step
  of NextAuth itself failed, its own first question to the database
  included. Look for `[next-auth][error][...]`: the OAuth name of a refusal
  follows when there is one, then the class and code of the error, with
  `timed out` when the session registry got no answer. Before
  `OAuthCallbackError` the name is Google's answer to the app
  (`invalid_client`: a wrong client id or secret). Before a plain `Error` it
  comes from the address the browser came back with (`access_denied`:
  cancelled by the person); anybody can open such an address, so on its own
  it proves nothing.
- **Google account not linked after the code** - linking is best effort
  (`lib/auth/google-pending.ts → linkPendingGoogleAccount`). It is
  skipped when the pending token is older than 15 minutes, belongs to
  another address, is missing (another browser, no `localStorage`), or
  the Google account already points at another user. The next Google
  sign-in asks for the code again.
- **"Continue with Google" lands in the app without changing anything,
  or returns to the sign-in page once** - the browser carried a session
  cookie, and a return from Google is not processed then. A valid
  session: the person was signed in already. A dead or undecodable
  cookie (after a change of `NEXTAUTH_SECRET`): it was removed on the
  way, and the second press signs in. Not a fault.
- **Google sign-in never completes for one browser, always back to
  `/login`** - check that `/session-expired` is still in
  `allPublicPaths` in `proxy.ts`; gated, a cookie that does not decode
  is never removed.
- **The redirect after login is refused** - the `callbackUrl` did not
  start with `/` or started with `//` (`lib/safe-callback-url.ts`).

## Sessions

- **Redirected to `/session-expired`** - the `session` callback did not
  get a "valid" from the registry (`lib/auth/sessions.ts`). Two
  different things:
  - then `/login`: the session has ended - revoked (logged out
    elsewhere), 30 days since the sign-in, 14 days idle, the account
    deleted. The cookie was deleted; sign in again.
  - a "temporarily unavailable" notice with status 503: the registry
    could not be asked. Look for `[sessions] could not check a session`
    in the server log. The cookie is untouched.
- **Nobody can get in or sign in, everything is 401 / 503, right after a
  deploy** - the `UserSession` table is missing: its migration was not
  applied (`npx prisma migrate status`, then `npm run db:migrate`).
  Nothing is lost; sessions work again as soon as the table exists.
- **`401` / `503` right after the database came back, `P1017` in the log**
  (in the words of Prisma: "Server has closed the connection") - the
  connection pool still holds connections to the old server. Most fail one
  request each and are replaced. One that fails while a statement is being
  prepared is not thrown away and fails again, until Prisma 6 checks it: only
  when its last check is 15 seconds old. So the refusals can go on for about
  that long, above all when the app has only just started. They end by
  themselves: nothing was signed out, and the app needs no restart. A
  script that restarts the database right after starting the app must
  allow for that.
- **`409` from `POST /api/auth/signout`** - something called NextAuth's
  sign-out directly while the session was still valid. Refused on
  purpose (`lib/auth/sign-out-gate.ts`); sign out through `logOut()` in
  `lib/log-out.ts`.
- **`409` from `DELETE /api/account/sessions/[id]`** - the id is the
  caller's own current session; that one ends through Log out.
- **"Sign-out not confirmed"** - the server step of the log out answered
  503 or did not answer. Nothing was cleared on purpose, and whether the
  session ended is not known - the database may carry the request out
  late. Repeating the log out settles it either way. The line `[sessions]
  the end of ... could not be confirmed: ...` in the server log has the
  class and code of the error.
- **"We couldn't confirm whether ... was signed out" in Settings →
  Security** - the request to end a session got a `503` or no answer;
  the outcome is unknown on purpose. The list under the message is what
  the server reports now; a session still on it can be signed out again
  (a `404` then reads "had already been signed out").
- **Settings sends the person to the sign-in page after a button in
  Security** - the request answered `401`: this browser's own session
  had ended (signed out from another device, expired).

## Server and routing

- **Every request answers a bare 500 right after a start** - a required
  setting is missing or wrong, or production was started with `next
  start`. The reason is in the log next to "Failed to prepare server":
  `[env] ...` or `[server] start the app with npm start ...`. It names the
  variable and what is allowed, never the value that was found; a wrong
  entry of a list is named by its number. The same reason is repeated for
  every request. A class and a code in its place, such as `Error
  ECONNREFUSED`, is a failure that is not a setting: start the app in
  development ("The log does not have the text of an error" below).
- **`[server] could not start: ...`, and the process ends** - an option of
  the command or `PORT` is wrong. An unknown option is named by its place
  in the command, not repeated. `there is no production build`: run
  `npm run build`.
- **`[server] port 3000 is already in use`** - `server.js` does not move
  to another port by itself: stop the other server, or pass `-p <port>`.
  `the interface named by ... is not one of this computer`: correct
  `LISTEN_HOST` or `-H`, or leave it out to listen on all interfaces.
- **`[request] GET /api/... failed (...): ...` in the log of production** -
  an error of a route or a page that our code did not catch. `digest` is the
  code that the page showed to the person. What the parts of the line say and
  how exact a place is: `docs/MONITORING.md`. The text of the error is left out
  on purpose, because values of a query can be in it: repeat the request in
  development ("The log does not have the text of an error" below).
  - Read the places in the code of the version that runs, which the line
    `[server] version: ...` at the start of the server names.
  - `.next/server/...` in place of a file of ours: the source map of that
    file is missing or cannot be read. Build again, and copy `.next` whole.
- **`[server] a GET request for a page was answered with 500` and no line before it** -
  the failure came before any code of a route ran, for example a file is
  missing from the build. Build again. After another line about the same
  request it says nothing new.
- **`400` "Server Actions and multipart/form-data are not supported"** -
  `server.js` refuses such a `POST` to any address, before the proxy and the
  route. Nothing of the app sends one: the API takes JSON.
- **`[account/delete] a deletion is not confirmed: ...` in the log** - the
  person was answered `500`, which does not say whether the account is
  gone. The line has what the database answered when it was asked.
  `the account is still there`: nothing was deleted. `its transaction has
  no known end`: the account is gone, and PostgreSQL cannot say whether
  this request deleted it. `the database could not be asked`: neither is
  known. The class and code of the error that the deletion ended with
  follow.
  - Confirming again shows the outcome only once the database answers
    again; while the failure lasts, it can end the same way.
  - A `401` to that does not prove a deletion on its own: a session that
    ended for another reason is answered the same. Whether the account is
    gone is shown by the database: its row in `User`.
- **`... - 41 more since the last line about it` in the log** - the failure goes on, and
  its lines are put together, one a minute. The first ones, with the places in the source,
  stand further up; `npm run monitoring` has them as an incident, except for failures of
  the database, of TMDb and of the mail.
- **`[monitoring] what was collected cannot be written and stays in memory`** - the app
  works and only its monitoring cannot reach its tables; the class and the code follow. `P2010 42P01`:
  the migration has not been applied, run `npm run db:migrate`. Otherwise the database was
  not reached or did not answer in time. It is tried again every minute, and a line
  says when it works.
- **`[monitoring] the daily work is put off until the next day`** - the counters are written
  as usual; the step that the line names failed three times in a row. The steps before it are done:
  the days, the state of the database, the deletion of old hours, days, counts and incidents, in
  this order. It and those after it are left until the next day (UTC). `the daily work is done
  again` says that all of it has been done.
- **`[monitoring] the sending to Telegram fails and is tried again`** - nobody is told of a failure
  until it works; a message is tried every minute, and `works again` says that one was taken. `HTTP 401` or `404`: the token is
  wrong or withdrawn. `400`: the chat is not known. `403`: the bot was blocked, or nobody has
  written to it yet. `429`: too many messages. Otherwise Telegram was not reached. After a
  correction: `npm run monitoring test`.
- **`[monitoring] the signal "..." to Healthchecks.io fails`** - the messages go on; a mail of
  Healthchecks.io can be a false one. `an answer that does not confirm it`: the address belongs to
  no check, or too many signals came.
- **`[monitoring] the closing of incidents fails`**, **`the reading of incidents for the
  notices`**, **`the mark on incidents that were told of`** - one statement of the notices
  failed while the counters were written. Incidents stay open, are not told, or can be told again
  after a restart. It is tried again every minute.
- **`[env] TELEGRAM_... is not set or not in the form of one`** (and `HEALTHCHECKS_...`) - that
  channel is off; the app works. The forms: `.env.example`.
- **`[monitoring] the last write before the end was not completed`** - the process ended
  before all was written; the reason follows. What was collected since the write before can be
  missing in the counters and the incidents; the log up to there has the errors themselves.
- **`[monitoring] an event could not be taken`** - the monitoring itself is broken: the app
  works, all lines of the log are written, and the counters are not complete until the
  server is started anew. The kind of the error follows; the line comes once.
- **`[server] a request could not be handled after its answer had begun`** - the visitor got
  the status and a part of the answer, then the connection was closed. It is counted as an
  answer with `500` only when that was the status.
- **`[server] still busy after 10 s - stopping anyway`** - after a stop signal a request did not
  end in time. Its connection is cut, and the process ends with code 1. The same code after
  `Next.js was not closed within 1 s`. A stop with neither line ends with 0, also when the
  monitoring could not write.
- **`[prisma] user.update failed` in the log** - the call of the client that
  failed; the line of whoever made the call says why.
  `the engine` in its place: Prisma's engine reported a failure of its own,
  such as a lost connection.
- **A request fails after about 8 seconds, the log says `57014` (`canceling
  statement due to statement timeout`)** - PostgreSQL cancelled a statement of
  the app. Nothing of its transaction was stored. Either it waited for a lock
  (`pg_stat_activity`, `wait_event_type = 'Lock'`; `pg_blocking_pids()` names
  the holder - often a migration or a script), or the query is too slow for
  this machine. `docs/ARCHITECTURE_DECISIONS.md`, "Statements of the web app
  have a time limit".
- **Pages open, but every change is answered `403`** - the app is open
  at another address than `NEXT_PUBLIC_APP_URL` names: another port, a
  second hostname, `127.0.0.1` in place of `localhost`. A script that
  sends no `Origin` gets the same answer.
- **A redirect or a link points at `localhost:<port>` behind a proxy** -
  something built an address from `request.url` or
  `request.nextUrl.origin`, which is the server's own. Answer with a
  relative `Location`, or take the public address from `appBaseUrl()`.
- **A page or an API route is reachable without a session** - re-read
  the allowlists of `proxy.ts` (`PUBLIC_API_ROUTES`,
  `authOnlyPublicPaths`, `allPublicPaths`).
- **The browser refuses an image, a player, a font or a script** (its
  console names the policy) - the source is not in
  `next.config.js → headers()`.
- **`next build` is green but the code has lint errors** - the build
  does not lint. Run `npm run lint`.

## Local environment (Windows, Docker)

Procedures for the local database: `DATABASE_LOCAL.md`.

- **The log does not have the text of an error** - its class and code, what
  they mean, the query and the places in the source are what `logError` prints
  unless `NODE_ENV` is exactly `development`, so also in a
  script run by hand, for which nothing sets `NODE_ENV`. A message that Next.js or
  a library prints itself is as they wrote it. The whole error can
  hold the address of the database, values of a query and data of people. It
  is printed in a safe local environment only: your own computer, the local
  database, an output that goes nowhere else. Read it before you hand a part
  of it on.
  - The app: `npm run dev` is development, `npm start` never is.
  - A script, in PowerShell - and then remove the variable, because it holds
    for everything started from the same window, a build as well:

    ```powershell
    $env:NODE_ENV = "development"
    npx tsx scripts/X.ts
    Remove-Item Env:NODE_ENV
    ```

    In Git Bash, for one command: `NODE_ENV=development npx tsx scripts/X.ts`.
  - What Prisma prints itself follows the same rule: its errors, and the
    queries of the app's client, appear in development only. Elsewhere the
    line `[prisma] user.update failed` names the call.
  - A script can still print the error that stops it whole, in a `catch` of
    its own. Its output is for the person who runs it.
- **`docker compose up` stops with `environment variable
  "POSTGRES_PASSWORD" required by secret ... is not set`** - `.env` lost
  that variable. A running container is not touched. Put the variable
  back (the same value as inside `DATABASE_URL`) and run it again.
- **Prisma `P1000` / "Authentication failed" against the local
  database** - the password inside `DATABASE_URL` / `DIRECT_URL` and the
  role's real password disagree (editing `POSTGRES_PASSWORD` does not
  change an existing database). `docker compose exec postgres psql -U
  postgres -d postgres` needs no password: set the role's password there
  to what `.env` says.
- **Prisma `P1012` "You must provide a nonempty direct URL"** -
  `DIRECT_URL` is missing from `.env`; every Prisma CLI command needs it.
- **A database client cannot reach `localhost:5432`** although the
  container is healthy - the port is published on `127.0.0.1` only, on
  purpose. A client that tries only IPv6 (`::1`) for `localhost` fails:
  use `127.0.0.1`.
- **An empty library after the project folder was moved or renamed** -
  Compose started a new volume. `docker-compose.yml` pins the volume
  name to prevent that: check that the pin is still there. The data is
  in the pinned volume.
- **Postgres says `relation "mediaitem" does not exist` although the SQL
  has `"MediaItem"`** - Windows PowerShell 5.1 strips the double quotes
  when it passes arguments to `docker.exe`, and Postgres folds the name
  to lowercase. Use PowerShell 7 (`pwsh`).
- **A script ignores its flag after `npm run X -- --flag`** - in
  PowerShell `npm` is `npm.ps1` and PowerShell consumes the `--` (Git
  Bash, cmd and Linux pass it). Use `npm.cmd run X -- --flag`, or call
  the script directly: `npx tsx scripts/X.ts --flag`. An entry in
  `package.json` written as `npx tsx ...` would lose the flag
  everywhere.
- **`npm audit fix` or `npm update <package>` crashes with "Cannot read
  properties of null (reading 'edgesOut')"** - a bug in npm 10,
  triggered here by the `overrides` entry for `nodemailer`. npm 10 is
  not supported here: run the same command through
  `npx -y npm@<version> ...`, with the version that `README.md` names
  ("Getting started").
- **`npm install` says "up to date" and `npm ls` shows the new version,
  but the old one is still in `node_modules`** - a lock-only command
  (`npm audit fix --package-lock-only`) rewrote npm's record of what is
  installed without installing. Delete
  `node_modules/.package-lock.json`, run `npm install` again, and read
  the version from the package's own `package.json` on disk.
- **`npm install` or `npm ci` stops with `ESTRICTALLOWSCRIPTS`** - the
  package it names has an install script and is not in `allowScripts` of
  `package.json`; `.npmrc` makes that an error. Nothing was installed.
  Read the script, find out whether the package works without it, and
  write the answer into `allowScripts` by hand: `"<package>": false`, or
  `"<package>@<version>": true` for the one version that was read. (`npm
  install-scripts deny`, which npm suggests, knows only packages that are
  installed already.) Never `--dangerously-allow-all-scripts`. The five
  that are denied do without theirs: the `postinstall` of the project
  (`prisma generate`) fetches the Prisma engines and writes the client,
  the binary of esbuild comes as a package of its own for each platform,
  and `fsevents` (macOS only) carries its binary. A denial holds for
  every later version, so after an update of one of them a clean install
  is tried again: no `node_modules`, an empty npm cache and an empty
  Prisma cache.
- **`npm install` or `npm ci` ends with 0, but warns about "install scripts
  blocked because they are not covered by allowScripts"** - a package has a
  `binding.gyp` and does not announce an install script, so the strict
  check does not see it before it is unpacked. npm 12 has not run it.
  `npm install` also marks the package in the lock file
  (`hasInstallScript`), and the next `npm ci` stops with
  `ESTRICTALLOWSCRIPTS`. Decide about it as above.
- **After a change of the Prisma version the client is still the old one,
  or there is none (`Cannot find module '.prisma/client/default'`)** -
  npm runs the `postinstall` of the project, which writes the client,
  only for `npm ci` and for `npm install` without package names.
  `npm install <package>`, `npm update` and `npm audit fix` do not run
  it, and the script of `@prisma/client` is denied. npm leaves a client
  that is already there as it is and says nothing about it. Run
  `npm install` once more, without names.
- **The tests behave as if `tsconfig.json` had not been changed** -
  Vitest keeps compiled files in `node_modules/.vitest-cache` from one
  run to the next and does not look at `tsconfig.json` when it decides
  whether one still holds, so a new `target` or `jsx` does not reach
  them. Run `npx vitest --clearCache` after such a change. A change of
  the file itself or of `vitest.config.mts` is noticed, and CI starts
  without this cache.
