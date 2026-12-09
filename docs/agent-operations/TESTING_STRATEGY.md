# Testing strategy

> Expectations for any tests an agent writes or modifies. Default test
> framework: Vitest + Testing Library (see `vitest.config.ts`).

## What to write

- **Unit tests** for service helpers in `lib/*` —
  `media-item-service`, `person-cache`, `tmdb-enrichment`,
  `search-normalization`, `auth/email-signin`, `auth/delete-token`, etc.
- **Integration tests** for API routes — request → response with a
  realistic Prisma layer. Patterns live in `__tests__/integration/`
  (e.g., `delete-account.test.ts`, `email-signin-request.test.ts`).
- **Component tests** for UI behavior using Testing Library — for
  components with branching logic (filtering, optimistic updates,
  form validation).

## What to avoid

- **No snapshot tests** for catalog entities (`MediaItem`, `Person`,
  `PersonCredit`). Their fields evolve with TMDB and snapshots become
  noise.

## Required gates

- Schema changes require migration validation tests (verify the
  migration applies cleanly to a representative dataset, and that
  unique constraints behave as intended).
- API routes must validate authentication. This is enforced for every
  route automatically: `__tests__/integration/api-auth-guard.test.ts`
  walks `app/api/**/route.ts` and requires 401 without a session
  (before any data access) and 403 for a state-changing request from
  another origin. A new route needs no extra test for that - but a
  deliberately public route or a read-only `POST` must be added to the
  `PUBLIC` / `READ_ONLY_POST` lists at the top of that file, with the
  reason. Access to another user's rows is covered by
  `__tests__/integration/cross-user-access.test.ts`; extend it when a
  route takes the id of a user-owned row.
- A new page under `app/(app)` must call `requireUserId()` as its first
  statement, and a new sign-out control must go through `logOut()` or
  `logOutEverywhere()` (`lib/log-out.ts`). Both are enforced over the source by
  `app-pages-session-guard.test.ts` and `log-out-paths.test.ts`; a
  deliberate exception is added to the list at the top of the test,
  with the reason.
- Before reporting work as done, all four must pass: `npx tsc --noEmit
  -p .`, `npm run lint` (zero errors and zero warnings - lint is not
  part of the build), `npx vitest run`, `npm run build`.
- Sign-in changes: also run `scripts/verify-email-signin.ts` and
  `scripts/verify-google-link.ts` (`npx tsx --tsconfig tsconfig.json
  scripts/<name>.ts`). They run against the real local database and
  cover what mocks cannot (concurrency, the Google linking paths).
- Test data never contains a real or default-looking credential. Use
  an obviously fake value (`not-a-real-password`).

## Tests against a real PostgreSQL

Almost every test replaces the database. A few things only PostgreSQL
itself can show - concurrent requests, a statement that is blocked and
arrives late, a cascade, a migration. Those are in two files, both
**skipped unless `TEST_DATABASE_URL` is set**:

- `__tests__/integration/user-sessions-postgres.test.ts` - the session
  registry, then the session management API on top of it. Run it when
  `lib/auth/sessions.ts`, the `UserSession` model or a migration
  changes;
- `__tests__/integration/rate-limit-postgres.test.ts` - the request
  limiter: its one deciding statement under concurrent requests, the
  lost race, time after a lock wait, the cleanup, a database that
  fails or stays silent, a counted request given back (repeats,
  a changed window, requests racing give-backs, a give-back that runs
  out of time), and the sign-in email route on top of it -
  including which rows exist after requests with forged, missing and
  trusted addresses. Its last part runs both routes that send mail
  with the real mail library against a mail server made for the test
  (`__tests__/helpers/smtp-stub.ts`): which failed sends give the
  address its request back and which do not. Run it when
  `lib/rate-limit.ts`, `lib/rate-limit-postgres.ts`,
  `lib/client-ip.ts`, `lib/mailer.ts`, a route that sends mail, the
  `RateLimitCounter` model or a migration changes. A pretend database
  cannot stand in for it: it was this file that found a statement
  PostgreSQL refused although every test with a pretend database
  passed.

A plain `npx vitest run` reports them as skipped: that is expected,
and it is not a pass for them. Say in the report that you ran them.

They create, change and delete rows, so they run only against a
throwaway database. `lib/test-database-guard.ts` decides, and there is
no flag or variable that overrides it:

- the connection string points at this computer, at a database whose
  name says `test`, on a PostgreSQL server other than the one the app
  is configured for (same port on this computer = same server);
- the database carries a marker comment that a person set by hand. The
  tests never set it, so a working database, a copy of one or anybody
  else's database cannot pass by accident. A name alone is not enough;
- it holds no user outside the test mail domain and no catalogue.

On such a database the tests apply pending migrations with `prisma
migrate deploy` - never a reset - and delete only the users they
created themselves (the limiter's file: only rows of
`RateLimitCounter`, which holds nothing but such counters, and one
empty schema it creates and drops).

Setting one up (PowerShell; `<throwaway>` is any made-up password):

```powershell
docker run -d --name movienest-test-pg -e POSTGRES_PASSWORD=<throwaway> -e POSTGRES_DB=movienest_test -p 127.0.0.1:55432:5432 --tmpfs /var/lib/postgresql/data postgres:16
# a few seconds later, once the server is up:
docker exec movienest-test-pg psql -U postgres -d movienest_test -c "COMMENT ON DATABASE movienest_test IS 'movienest:disposable-test-database'"
$env:TEST_DATABASE_URL = "postgresql://postgres:<throwaway>@127.0.0.1:55432/movienest_test"
npx vitest run __tests__/integration/user-sessions-postgres.test.ts __tests__/integration/rate-limit-postgres.test.ts
Remove-Item Env:TEST_DATABASE_URL
docker rm -f movienest-test-pg
```

`--tmpfs` keeps the data in memory: no Docker volume is created and
nothing is left after `docker rm`. The run takes about a minute for
both files - several tests wait out a time limit on purpose (3 seconds
for the registry, 2 for the limiter).

## Browser checks

There is no committed end-to-end suite. When a change is checked in a
browser, by script or by hand:

- **Browser checks run on a throwaway account only** - created for the
  run and deleted after it.
- Never force a click on an element that was not inspected.
- Run against a separate port and catch outgoing mail locally; do not
  send test mail through the real SMTP account.
- **Mail servers made for tests and TLS.** `lib/mailer.ts` refuses a
  mail server without TLS. A test that sends to the plain-text stub
  (`smtp-stub.ts`, below) calls `allowPlaintextToLoopbackForTests()`
  first and reaches the stub by `127.0.0.1` - by name ("localhost") or
  in a production process the exception does not exist. Real TLS is
  tested by `__tests__/unit/mailer-tls.test.ts` with
  `__tests__/helpers/smtp-tls-stub.ts` (STARTTLS and TLS from the first
  byte; its certificate for "localhost" is made when the tests run -
  the key stays in memory, nothing key-like is in the repository): each
  message is sent by a process of its own
  (`__tests__/helpers/send-one-email.ts`, started through `tsx`) that is
  told to trust the certificate with `NODE_EXTRA_CA_CERTS` - or is not,
  and must fail. Its three tests of port 465 are skipped where that
  port cannot be listened on. **Never switch a certificate check off
  to make a test pass.** A stand that runs the production build needs
  a mail catcher that speaks TLS and the same variable for the app's
  process, with `SMTP_HOST=localhost`.
- In tests, outgoing mail goes to `__tests__/helpers/smtp-stub.ts`: a
  few lines of SMTP on a local port that can refuse at every stage,
  stay silent, break the connection, offer PIPELINING - and that
  writes down every command it RECEIVES. A test of "the recipient was
  never sent" reads that list, the server's side of the wire, not what
  the mail module says about itself. `__tests__/unit/mailer.test.ts`
  runs the real mail library against it - and the library's OWN
  transport next to ours, to compare the two conversations command for
  command. Run it after any update of `nodemailer`
  (`AUTH_AND_SECURITY.md → Outgoing mail → Updating nodemailer`); a
  new major version stops it on purpose.
- Compare the database before and after.
- Say in the report what was NOT checked. A real Google round trip and
  real mail delivery cannot be automated here.
- **Google sign-in can be run end to end without Google** - through the
  app's real NextAuth routes in a built app. Start the app with a
  preloaded script (`NODE_OPTIONS=--require ...`) that sends
  `https.request` calls for `accounts.google.com`,
  `oauth2.googleapis.com` and `www.googleapis.com` to a local server.
  That server answers the discovery document, the signing keys (a key
  pair made for the run) and the token endpoint, where the
  "authorization code" simply carries the identity to report (`sub`,
  `email`, `email_verified`, `hd`). The test then does what a browser
  does: `POST /api/auth/signin/google`, take `state` from the returned
  address, `GET /api/auth/callback/google?state=...&code=...` with the
  same cookies. Used on 2026-11-27 for the session-cookie guard (40
  checks, plus the attack run against the code without the guard to
  prove the method). It replaces Google's answer only. The scripts are
  not in the repository.
- **A built app is started with `node server.js -p <port>`**, not with
  `next start`: a production server refuses that
  (`AUTH_AND_SECURITY.md → Client address`). It needs
  `CLIENT_IP_TRUST` in its environment (`none` on a stand without a
  proxy).
- **Several callers and a proxy on one computer.** Every address in
  `127.0.0.0/8` is this computer, and a connection can be made FROM a
  chosen one (`localAddress` of `http.request`): the app sees
  different callers. A few lines of `http.createServer` in front of
  the app, connecting from an address of their own, are a reverse proxy
  whose headers the test controls - enough to check a trusted proxy, a
  caller that goes round it, and an entry point with a secret. Used on
  2026-12-05 for the client address. It shows what the app does with a
  given entry point.
- **A stop signal cannot be sent to another process on Windows** - the
  target is simply ended. To exercise the server's orderly stop, load
  `server.js` in a small script, call its exported `main()`, and raise
  the signal inside the process (`process.emit("SIGTERM")`). A real
  signal is owed on the hosting.

## Existing fixtures and helpers

See `__tests__/integration/` and `__tests__/unit/` for current
patterns. Don't introduce a parallel test infrastructure — extend
what's already in place.
