# Debugging guide

> First places to look when something breaks. Use this list to avoid
> hallucinated fixes — match the symptom to a known failure mode
> before guessing.

## Common failure sources

- **Duplicate `MediaItem` rows** — almost always a bypass of the
  composite-unique upsert in `getOrCreateMediaItem`. Inspect call sites
  that build `MediaItem` rows by hand.
- **Uniqueness constraint mismatch** — a query lookup that omits
  `mediaType`, falling foul of the `(tmdbId, mediaType)` composite key.
  See `app/api/movies/[id]/route.ts → resolveUserMedia` for the
  disambiguation pattern.
- **Missing `PersonCredit` rows** — read path expects credits but
  `creditsSyncedAt` is null and `personCredits` is empty. Likely cause:
  prefilled `Person` rows not yet refreshed via `refreshPersonCache`.
- **Cache sync not triggered** — TTL not exceeded, but the data looks
  stale. Check `detailsSyncedAt` / `creditsSyncedAt` against the
  constants in `lib/person-cache.ts`.
- **Sign-in email not sent** - `POST /api/email-signin/request` answers
  `502` and the server log has
  `[email-signin] Failed to send the sign-in email`, followed by the
  kind of the failure - never by an address. `EAUTH 535 ...`: the mail
  server refuses our credentials. `EENVELOPE 5xx at MAIL FROM`: it
  refuses us as a sender (a quota used up looks like this).
  `EENVELOPE 5xx at RCPT TO`: it refuses that one recipient.
  `ETIMEDOUT CONNECT_TIMEOUT` / `GREETING_TIMEOUT`, `ESOCKET
  ECONNREFUSED`: it cannot be reached. `ESOCKET
  DEPTH_ZERO_SELF_SIGNED_CERT`, `ESOCKET ERR_TLS_CERT_ALTNAME_INVALID`
  and the like: its certificate did not check out - nothing was sent
  after that. `ESOCKET ERR_SSL_WRONG_VERSION_NUMBER`: port 465, and
  the server does not speak TLS there. `ETLS 5xx at STARTTLS` (or
  `4xx`): the mail server gave no TLS on that port - it does not
  offer it, refused it, or the offer was removed on the way; nothing
  was sent, in plain text or otherwise (TLS is required - check
  `SMTP_PORT`: 465 for TLS from the first byte, otherwise the
  provider's STARTTLS port). `SMTP is not configured`:
  check `SMTP_*` / `FROM_EMAIL`. "(result unknown - the email may
  still arrive)" means the conversation broke after the message was
  handed over (`AUTH_AND_SECURITY.md → Outgoing mail`). Without mail
  nobody without Google can sign in. With `NODE_ENV=development` the
  code is also printed to the server console.
- **"Too many sign-in emails" although no email arrived** - five
  failed sends within the hour that were NOT given back to the
  address. Given back (the address stays open): `ESOCKET
  ECONNREFUSED`, `EDNS`, `CONNECT_TIMEOUT` / `GREETING_TIMEOUT` /
  `UPGRADE_TIMEOUT`, `ETLS`, `EAUTH`, anything `at EHLO` / `at
  STARTTLS`, `SMTP is not configured`. Not given back: `EPROTOCOL
  ... at CONN` (refused in the greeting), `... at MAIL FROM`, `at
  RCPT TO`, `at DATA`, `DEADLINE` (the whole send ran out of its 30
  seconds), `ESOCKET` with a certificate or TLS code, every "(result
  unknown ...)". The limit per
  network address counts every attempt either way. Table:
  `AUTH_AND_SECURITY.md → Outgoing mail → When an attempt is given
  back`.
- **Emailed code or link refused** - `signIn("email-code")` returns
  `EmailCodeInvalid`, `EmailCodeExpired` (10 minutes), `EmailCodeLocked`
  (5 tries per code, 15 per hour per address), `EmailLinkInvalid`,
  `EmailLinkExpired` or `RateLimit` in `error`. Logic:
  `lib/auth/email-signin.ts`.
- **Google sign-in lands on `/login` asking for a code** - not a
  failure: Google does not host that address, so it is confirmed with
  the emailed code first (`lib/auth/google-authority.ts`).
  `/login?error=AccessDenied` means Google did not report the email as
  verified. The `signIn` callback in `lib/auth.ts` is the diagnostic
  point.
- **Google account not linked after the code** - linking is best effort
  (`lib/auth/google-pending.ts → linkPendingGoogleAccount`). It is
  skipped when the pending token is older than 15 minutes, belongs to
  another address, is missing (another browser, no `localStorage`), or
  the Google `(provider, providerAccountId)` pair already points at
  another user. The next Google sign-in asks for the code again.
  (Originally this entry was "OAuth linking failure" with the
  `link_error` codes of the manual link flow on `/settings`; removed in
  stage 2 of the passwordless work, 2026-11-23.)
- **Redirected to `/session-expired`** - the `session` callback in
  `lib/auth.ts` did not get a "valid" from the session registry
  (`lib/auth/sessions.ts`). Two different things:
  - then `/login`: the session has ended - revoked (logged out
    elsewhere), 30 days since the sign-in, 14 days idle, the account
    deleted, or a token from before the registry. The cookie was
    deleted; sign in again.
  - a "temporarily unavailable" notice with status 503: the registry
    could not be asked. Look for `[sessions] could not check a session`
    in the server log. The cookie is untouched.
- **Nobody can get in or sign in, everything is 401 / 503, right after a
  deploy** - the `UserSession` table is missing: the migration
  `add_user_sessions` was not applied (`npx prisma migrate status`,
  then `npm run db:migrate`). Nothing is lost; sessions work again as
  soon as the table exists.
- **"Continue with Google" lands in the app without changing anything,
  or returns to the sign-in page once** - the browser carried a session
  cookie, and a return from Google is not processed then
  (`lib/auth.ts`, first statement of `signIn`). A valid session: the
  person was signed in already. A dead or undecodable cookie (after a
  change of `NEXTAUTH_SECRET`): it was removed on the way, the second
  press signs in. Not a fault (`AUTH_AND_SECURITY.md → Account linking
  (Google)`).
- **Google sign-in never completes for one browser, always back to
  `/login`** - check that `/session-expired` is still in
  `allPublicPaths` in `proxy.ts`; gated, a cookie that does not decode
  is never removed.
- **`409` from `POST /api/auth/signout`** - something called NextAuth's
  sign-out directly while the session was still valid. That is refused
  on purpose (`lib/auth/sign-out-gate.ts`); sign out through
  `logOut()` in `lib/log-out.ts`.
- **`409` from `DELETE /api/account/sessions/[id]`** - the id is the
  caller's own current session. That one ends through Log out
  (`DELETE /api/account/sessions/current`).
- **A few `401` / `503` right after the database came back** - the
  app's connection pool still held connections to the old server; each
  fails one request and is replaced. Nothing was signed out.
- **Everything is `401` / `503` for several seconds after the database
  came back, log full of `P1017` "Server has closed the connection"** -
  the database restarted within about 15 seconds of the app process
  starting. It ends by itself (9 seconds on the stand); nothing was
  signed out. A stand script that stops the database right after
  starting the app must wait for that, not for a fixed number of
  requests.
- **"Sign-out not confirmed"** - the server step of the log out
  (`DELETE /api/account/sessions/current`) answered 503 or did not
  answer. Nothing was cleared on purpose, and whether the session ended
  is not known - the database may carry the request out late. Repeating
  the log out settles it either way (`AUTH_AND_SECURITY.md → Log out`).
- **"We couldn't confirm whether ... was signed out" in Settings →
  Security** - the request to end a session got a `503` or no answer.
  The outcome is unknown on purpose: the statement may still be carried
  out by PostgreSQL. The list under the message is what the server
  reports now; a session that is still on it can be signed out again
  (a `404` then reads "had already been signed out").
- **Settings sends the person to the sign-in page after pressing a
  button in Security** - the request answered `401`: this browser's own
  session had ended (signed out from another device, expired).
  `/session-expired` removed the dead cookie.
- **A sign-in fails with a server error right after the code was
  accepted** - the session row could not be stored (`createSession` in
  the `jwt` callback). The code is used up; request a new one.
- **`callbackUrl` redirect errors** — login redirect refused because
  the URL didn't start with `/` or started with `//`. See
  `lib/safe-callback-url.ts`.
- **Middleware protection misconfiguration** — page or API route
  accidentally treated as public. Re-read `proxy.ts` allowlists
  (`PUBLIC_API_ROUTES`, `authOnlyPublicPaths`, `allPublicPaths`) and
  `docs/project-context/ROUTING.md`.
- **"Sign-in by email is temporarily unavailable" although the database
  is fine** - look for a `[client-ip]` line in the server log; it names
  the kind. `no-connection-address`: the app was started with `next
  dev` / `next start` instead of `npm run dev` / `npm start`
  (`server.js`). `secret-missing` / `secret-wrong`: the request did not
  come through the trusted entry point, or the two sides hold different
  secrets. `address-header-missing` / `-repeated`: the trusted proxy
  did not overwrite its header. The nickname change answers `503` for
  the same reasons. A `[rate-limit]` line instead points at the
  limiter's store. See `AUTH_AND_SECURITY.md → Client address`.
- **Every request answers a bare 500 right after a start** - a required
  setting is missing or wrong, or production was started with `next
  start`. The reason is in the log next to "Failed to prepare server":
  `[env] ...` or `[server] start the app with npm start ...`.
- **`[server] port 3000 is already in use`** - another server holds the
  port. `server.js` does not move to another port by itself (`next dev`
  did): stop the other one, or pass `-p <port>`.
- **A redirect or a link points at `localhost:<port>` behind a
  proxy** - something built an address from `request.url` or
  `request.nextUrl.origin`, which is the server's own. Answer with a
  relative `Location`, or take the public address from
  `appBaseUrl()`. (`/session-expired` did this until 2026-12-05 -
  `KNOWN_ISSUES.md`.)

## Local dev environment quirks (Windows / PowerShell)

- **`docker compose up` stops with `environment variable
  "POSTGRES_PASSWORD" required by secret ... is not set`** - `.env` lost
  that variable. Nothing is broken: a running container is not touched.
  Put the variable back (the same value as inside `DATABASE_URL`) and
  run the command again. See `docs/project-context/DATABASE.md → Local
  database: password and network exposure`.
- **Prisma `P1000` / "Authentication failed" against the local
  database** - the password inside `DATABASE_URL` / `DIRECT_URL` and the
  role's real password disagree (editing `POSTGRES_PASSWORD` does not
  change an existing database). `docker compose exec postgres psql -U
  postgres -d postgres` needs no password: set the role's password
  there (`\password postgres`) to what `.env` says.
- **Prisma `P1012` "You must provide a nonempty direct URL"** -
  `DIRECT_URL` is missing from `.env`. The schema requires it for every
  Prisma CLI command (`npm run db:migrate`, `prisma validate`).
- **A database client cannot reach `localhost:5432`** although the
  container is healthy - the port is published on `127.0.0.1` only, on
  purpose. A client that tries only IPv6 (`::1`) for `localhost` fails:
  use `127.0.0.1`. From another machine it is supposed to fail.
- **The app shows an empty library after the project folder was moved
  or renamed** - Compose started a new volume. `docker-compose.yml`
  pins the volume name to prevent exactly that: check that the pin is
  still there and that `docker volume ls` lists
  `project_postgres_data`. The data is in that volume.
- **`pg_restore` fails on `media_item_title_search_idx`** - expected
  with a plain restore: the helper `immutable_unaccent()` calls
  `unaccent()` without a schema name, and `pg_restore` runs with an
  empty `search_path`. The data arrives, that index does not. Restore
  in two steps: the `pre-data` and `data` sections first, then the
  `post-data` section with the public schema on the search path.
- **`npm audit fix` or `npm update <package>` crashes with "Cannot read
  properties of null (reading 'edgesOut')"** - a bug in npm 10,
  triggered here by the `overrides` entry for `nodemailer`. `npm -v`
  will say 10.x. Upgrade it (`npm install -g npm@11`) or run the same
  command with a newer npm: `npx -y npm@11 <same arguments>`
  (`KNOWN_ISSUES.md → Dependency audit`).
- **`npm install` says "up to date" and `npm ls` shows the new
  version, but the old one is still in `node_modules`** - a lock-only
  command (`npm audit fix --package-lock-only`) rewrote npm's record
  of what is installed without installing. Delete
  `node_modules/.package-lock.json`, run `npm install` again, and
  read the version from the package's own `package.json` on disk
  (`KNOWN_ISSUES.md → Dependency audit`).
- **The home page has no "How it works" block** - there is no
  complete catalogue preview: the database could not be read and
  nothing was in memory yet, or one of the block's four lists is
  empty. Look for `[home-preview]` in the server log. A new attempt is
  made every 30 seconds and the block returns by itself
  (`docs/project-context/PAGES.md → /`).
- **After pulling changes the app fails with "column ... does not
  exist" / "table ... does not exist"** - a migration is pending.
  Nothing applies migrations automatically any more: run
  `npm run db:migrate` (back up the database first). Until 2026-11-24 `npm run build` did it.
- **`next build` is green but the code has lint errors** - the build no
  longer lints (Next.js 16). Run `npm run lint`.

- **PowerShell 5.1 strips `"` when calling native exes** — symptoms:
  Postgres errors like `relation "mediaitem" does not exist` even when
  `"MediaItem"` appears in the SQL string. PS 5.1 (legacy
  `powershell.exe`, default in fresh Windows 11 sessions) eats embedded
  double-quotes when forwarding arguments to native commands like
  `docker.exe`. Postgres then case-folds the unquoted identifier to
  lowercase and the lookup fails.
  - **Fix:** install PowerShell 7+
    (`winget install Microsoft.PowerShell`) and launch via `pwsh`. PS
    7.3+ has `$PSNativeCommandArgumentPassing = 'Standard'` by default,
    which preserves embedded quotes correctly.
  - **One-shot workaround in 5.1:** the `--%` stop-parsing token plus
    `\"` escaping, e.g.:
    ```powershell
    docker compose exec postgres psql -U postgres -d homemovienest --% -c "SELECT COUNT(*) FROM \"MediaItem\";"
    ```
    Everything after `--%` is passed to the native exe verbatim
    (PowerShell does no further parsing). Reliable but ugly — prefer
    upgrading.
  - This is **dev-side only** — Railway runs Linux, no PowerShell
    involved in production paths.

- **`npm run X -- --flag` flag forwarding** — fixed 2026-05-16 by
  dropping the `npx` wrapper from all 16 npm scripts and adding `tsx`
  as an explicit `devDependency`. `npm run X -- --flag` now forwards
  flags in Git Bash, cmd and Linux. **Not in PowerShell** (re-checked
  2026-11-23): there `npm` is `npm.ps1` and PowerShell consumes the
  `--` itself. Use `npm.cmd run X -- --flag`, `npm run X '--' --flag`,
  or call the script directly (`npx tsx scripts/X.ts --flag`). If you ever see a script silently no-op or
  ignore a flag, double-check that the offending entry in
  `package.json` doesn't re-introduce `npx tsx ...` (which would
  reproduce the original bug — `npx` swallows the `--` sentinel). See
  `docs/project-context/KNOWN_ISSUES.md → Configuration / ops` for the
  historical record.

## When in doubt

- Confirm against the source of truth named in the topic doc
  (`schema.prisma`, `proxy.ts`, service-layer helpers).
- Check `docs/project-context/KNOWN_ISSUES.md` for fragile-area
  triage notes.
