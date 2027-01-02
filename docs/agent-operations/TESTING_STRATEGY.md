# Testing strategy

> Expectations for any tests an agent writes or modifies. Default test
> framework: Vitest + Testing Library (see `vitest.config.mts`); what only a
> browser can show is tested with Playwright ("Browser tests" below).

## Principles

1. **Test by risk.** Effort goes where a mistake costs the most:
   sign-in and sessions, access to another person's rows, deletion of
   data, outgoing mail and its limits, the identity of a catalogue
   title (`tmdbId` + `mediaType`), what happens when TMDb or the
   database fails. A static layout or a class name is looked at in a
   browser, not pinned by a test.
2. **Four paths for a risky piece of behaviour.** The happy path; the
   negative path (wrong input, no session, another person's row); the
   edge cases that mean something (an empty library, a rating of 0, a
   film and a series with the same id, the edge of a time window);
   failure and recovery (the dependency throws, times out or answers
   404 - and the state afterwards is one the user can get out of, see
   `AI_DEVELOPMENT_GUIDELINES.md` § 15). Not every function needs all
   four: principle 1 decides.
3. **Test behaviour, not implementation.** Assert what a caller or a
   user can observe - the answer of a route, the rows written, the
   request sent, what is on the screen - not which internal function
   was called or how the code is laid out. A test survives a
   refactoring that keeps the behaviour and fails when the behaviour
   changes. Reading the source as text is kept for rules that cannot be
   exercised (every page of the app calls `requireUserId()` first); it
   does not replace running the code.
4. **No redundant checks.** One behaviour is proved once, at one level.
   Before adding a test, look for the one that already fails when this
   breaks. The same matrix repeated at a second level, or one page's
   tests copied for its twin, cost time and say nothing new
   (`dashboard-list-position.test.tsx` runs what the two pages share
   once and only their differences twice).
5. **The lowest level that can show the failure** ("Choosing the level
   of a test" below). A rule of pure logic is a unit test, not a route
   test; a route's contract is a route test, not a browser run.
6. **Replace dependencies at the boundary.** A stand-in goes where the
   app meets something it does not own: `fetch` for TMDb, the mail
   server, the clock, Prisma for a route's contract. The code between
   the test and that boundary is the real one. What only a database can
   decide - a unique constraint, a transaction, a cascade, two requests
   at the same moment, a migration - is tested on a real PostgreSQL
   ("Tests against a real PostgreSQL"), never on a stand-in that
   repeats our own assumption about it.
7. **Counts are indicators, not goals.** The number of tests and the
   coverage percentage show where to look; neither is a target. A test
   is added because a risk is not covered and removed when nothing it
   checks can break.
8. **Test code is code.** Simple, readable, type-checked. The name of a
   test says the behaviour in words. A reader sees in the file what is
   real and what is replaced (`vi.mock` stays in the test file). What
   several files share is a plain function in `__tests__/helpers/`. A
   test waits for a condition, not for a number of milliseconds -
   unless the time limit itself is what it tests - and leaves nothing
   behind for the next one.

## Groups and commands

The tests are in four groups. A test belongs to the group of its folder.
Vitest runs the first three (`vitest.config.mts`, one project per group),
Playwright the fourth (`playwright.config.mts`):

| Group | Folders | Command | What is in it |
|---|---|---|---|
| fast | `__tests__/unit`, `__tests__/integration`, `__tests__/components` | `npm test` | unit, component and route tests with replaced dependencies |
| infrastructure | `__tests__/infrastructure` | `npm run test:infra` | real sockets, SMTP, TLS, child processes, the memory of a process |
| postgres | `__tests__/postgres` | `npm run test:postgres` | a real PostgreSQL (below) |
| browser | `__tests__/e2e` | `npm run test:e2e` | the built app in a real browser ("Browser tests" below) |

`npm run test:all` runs the three of Vitest together, `npm run test:coverage` does
the same and measures what they execute ("Coverage" below), and
`npm run test:watch` watches the fast group. One file:
`npx vitest run <path>`.

How long they take on a developer's desktop: the fast
group about 15 seconds, the infrastructure group about 10, the postgres
group about two minutes. The fast group is bounded by its longest file,
`dashboard-list-position.test.tsx`.

The postgres group does not start without `TEST_DATABASE_URL` - it
fails with a message instead of skipping its tests, and so do
`npm run test:all` (a plain `npx vitest run` is the same thing) and
`npm run test:coverage`. A skipped test would look like a passed one.

A new test goes where its dependencies put it: anything that opens a
real socket, starts a process or waits out a real time limit belongs to
`__tests__/infrastructure`, anything that needs a database to
`__tests__/postgres` - not to the fast group.

## Coverage

`npm run test:coverage` runs the three groups of Vitest once, together, and reports
which code they executed. It needs the throwaway database like
`npm run test:all` and takes about as long. No other command measures
coverage, and it is not one of the checks of `AGENTS.md`.

It writes a table to the console and two reports to `coverage/`, which
Git ignores: `index.html` shows every file line by line, and
`coverage-summary.json` holds the numbers of every file for a program to
read. A run with a failed test writes no report.

**What is measured** (`vitest.config.mts`): the code of the running
application - `app`, `components`, `contexts`, `hooks`, `lib`, `types`,
`instrumentation.ts`, `proxy.ts`, `server.js`. A file that no test loads
is in the report with 0 %. Left out are the tests themselves, `scripts/`
(started by hand, not a part of the application), configuration files and
declaration files. A new folder with application code is added to the list.

**No threshold is set, and the percentage is not a goal** (principle 7). No
part of the application is excluded and no ignore directive is written to
make a number better; no test is written for the number alone.

**What the numbers do not say:**

- Executed is not the same as checked. The guard tests call every API
  route without a session, so no route shows 0 %, also one whose work no
  test reaches: look at the lines, not at the percentage.
- Only code that runs inside the test process is counted. What a test
  starts as a process of its own is not: the branch of `lib/mailer.ts` for
  port 465 is tested by `mailer-tls.test.ts` and still shown as not
  executed.
- A rule that a test checks over the source as text (every page calls
  `requireUserId()` first) executes nothing.
- A page or a component that only a browser opens, by a browser test or by
  hand, is shown as not executed.

## CI

`.github/workflows/ci.yml` runs on every push to `main`, on every pull
request into it, and by hand. The reasons for single steps are in the file.
What has to be known outside it:

- **`ci-ok` is the result of a run.** GitHub shows a job under its `name`,
  this one as "CI Quality Gate"; the workflow and this document use the ids.
  It passes only when every check that the event needs has passed. Three things
  may be skipped: the type checks, lint, Knip, the tests, the build and the
  browser tests when only documentation has changed, the review of
  dependencies outside a pull request, and the browser tests on a push to
  `main`. A run started by hand checks the code whatever was changed last. A new job is added to `ci-ok` as well, or nothing notices that it
  failed.
- **What a merge into `main` needs** is set on GitHub, in the ruleset
  "Protect main": a pull request, "CI Quality Gate" passed, a branch that is
  up to date with `main`, and the results of CodeQL without a new alert of
  the level Error, or High and above for security. GitHub does not apply the
  condition on CodeQL to the pull requests of Dependabot; the others hold for
  them too. No approval is asked for. A squash is the only way to merge;
  `main` cannot be force-pushed or deleted. The gate is found by its `name`:
  renamed in the workflow alone, it blocks every merge. A run started by hand
  does not count for a merge.
- **The browser tests are not repeated on `main`**, because the merge above
  lets only content in that has passed them: the branch is up to date with
  `main`, and the squash has the same files. When the ruleset no longer asks for
  an up-to-date branch or for the gate, the job `e2e` has to run on `main` too.
- **The browser tests report as text only.** In CI they make no screenshot and no
  trace, and nothing of `test-results/` is uploaded: the repository is public,
  and the folder holds the session of the run. A failure is looked into on a
  developer's computer ("Browser tests" below).
- **A branch that `main` has left behind** is updated with "Update branch" in
  the pull request and checked anew; the local branch then follows with
  `git pull --ff-only`. "Re-run" is not enough: it repeats the run on the old
  state of `main`.
- **What CI does not show:** it does not run `npm audit`, and of the interface it
  sees what the browser tests open, not how it looks.
- **A green run of a change of documentation says nothing about the code.**
  The checks it skipped were not repeated: a failure that an earlier push
  left on `main` is still there.
- **Documentation** is what the pattern in the job `changes` names: the
  Markdown files under `docs/`, `.claude/` and `.agents/`, and `README.md`,
  `AGENTS.md` and `CLAUDE.md`. Everything else counts as code. A file that
  the code or a test reads must not be added to it.
- **The three groups run once, together, with coverage.** The summary of the
  run shows the four percentages; the HTML report and
  `coverage-summary.json` are kept for 14 days as the artifact `coverage`.
- **Every value in the workflow is made up.** It has no secrets and reaches
  no real database, mail server or TMDb. A variable that `lib/env.ts` starts
  to require for a build is added there with a made-up value.
- **A test that fails only there is a finding like any other.** It is not
  repeated, skipped or given more time until the reason is known.

## Tools

Vitest with `@vitest/coverage-v8` (released together - keep the two on
the same version), jsdom for the component tests, React Testing Library
with `@testing-library/dom` (a peer it requires to be installed),
Playwright for the browser tests. `@playwright/test` is pinned to one exact
version, because each version works with its own build of the browser: after
an update the browser is installed again. Deliberately absent:

- **No React plugin for Vite.** Vite compiles TSX by itself, with the
  JSX runtime that `tsconfig.json` names. The plugin changed nothing in
  a test run.
- **No `@testing-library/jest-dom`.** The tests assert on the DOM with
  Vitest's own matchers (`textContent`, `getAttribute`, a `getBy...`
  query that throws). Do not add the package for one matcher.

**Vitest forgets the calls of every stand-in before each test**
(`clearMocks`, on by default). A call made while a module was loaded or in
`beforeAll` is gone when the test begins, so `not.toHaveBeenCalled()` passes
in it although there was one. Such a call is read in `beforeAll` itself.
What a stand-in answers is not reset.

A helper for tests must not have a name that starts with `use` unless it
is a React hook: `npm run lint` covers `__tests__/` and reports such a
call outside a component as a broken hook rule.

## Type check of the tests

`npm run typecheck:tests` checks `__tests__/` (tests, helpers, fixtures)
and `vitest.config.mts` with `tsconfig.tests.json`. That file inherits
every setting of `tsconfig.json` and changes one: `target` is `ES2022`,
because the tests run in Node.js. The application's check
(`npm run typecheck`) leaves the tests out, so the two are
independent: each can fail without the other.

Vitest does not check types - a test with a type error still runs and
passes. So:

- **A fixture is a whole value of its type.** When a field is added to
  a type, the fixtures get it too; the check names each one.
- **No `any`, no `@ts-ignore`.** Lint refuses both. A cast needs a
  reason written beside it.
- **`as unknown as` is not an ordinary way to type a test.** It is
  accepted at the edge of a test, where a value is on purpose not what
  its type says - a wrong argument, a stand-in for a part of a foreign
  object, something kept on `globalThis` - and only when nothing simpler
  does the job.
- **A stand-in may answer with a part of a value**:
  `vi.mocked(fn, { partial: true })`, for a list of rows with
  `deep: true` as well. The fields that are given are still checked. A
  stand-in for the whole database client is an object of `vi.fn()` made
  in `vi.hoisted` (`cross-user-access.test.ts`), not a cast of the real
  one.
- **A stand-in whose calls the test reads is typed where it is made**:
  `vi.fn<(args: Prisma.UserUpdateArgs) => Promise<unknown>>()`, or with
  the part of the query the test reads (`OwnerQuery` in
  `cross-user-access.test.ts`). A plain `vi.fn()` records `any`, and
  an assertion that something is absent then passes on a wrong name.
- **`any` does not enter the code under test.** Lint refuses an `any`
  that is passed on, called or returned
  (`no-unsafe-argument`, `-call`, `-return`). Reading one to compare
  it - `(await res.json()).error` - is allowed in tests only; the
  reason is in `eslint.config.mjs`.
- **A spy has its real type**: `MockInstance<typeof console.error>`
  (from `vitest`), not `ReturnType<typeof vi.spyOn>` - the latter is
  `any`, so nothing read from such a spy is checked.
- **The first argument of a recorded call can be absent** when the
  mocked function takes an optional argument (every Prisma `findMany`):
  read it as `arg?.where`, so that a missing argument fails the
  assertion.

## Choosing the level of a test

| What has to be shown | Level | Where |
|---|---|---|
| a rule of pure logic: a mapper, a normalisation, the decision of a guard | unit | `__tests__/unit` |
| the contract of a route: who may call it, what input it refuses, the status and body it answers, what it asks the database for | route test with Prisma replaced | `__tests__/integration` |
| what a person sees and does in one component or hook: filtering, optimistic updates, Undo, form validation | component test (jsdom) | `__tests__/components`, `__tests__/unit` |
| a constraint, a transaction, a cascade, concurrent requests, a migration, a session ended on the server | real PostgreSQL | `__tests__/postgres` |
| real sockets, SMTP, TLS, a child process and its memory, a real time limit | infrastructure | `__tests__/infrastructure` |
| a journey through the interface, the API and the database at once; layout, focus, the history and the cache of the router | browser test, when the rule under "Browser tests" lets it in | `__tests__/e2e` |

Patterns to copy: `__tests__/integration/delete-account.test.ts` (a
route), `__tests__/unit/bulk-import-matcher.test.ts` (logic tested
directly instead of through its route),
`__tests__/postgres/library-postgres.test.ts` (real rows and requests
at the same moment).

## What to avoid

- **No snapshot tests** for catalog entities (`MediaItem`, `Person`,
  `PersonCredit`). Their fields evolve with TMDB and snapshots become
  noise.
- **No test of a detail nobody can observe** - a class name, the order
  of internal calls - unless that detail is the contract (the query a
  route sends is the contract of "only the owner's rows").
- **No copy of an existing test at another level**, and no test that
  still passes when the code under it is removed: a stand-in that
  answers its own expectation proves nothing.
- **A known defect is not pinned as correct behaviour.** Until it is
  fixed, the behaviour owed is an `it.todo` with its description, so
  the report shows it as owed and not as passed.

## Required gates

- A migration that changes or fills existing data, or adds a constraint
  that existing rows could break, is tested against a representative
  dataset ("Tests against a real PostgreSQL" below). One that only adds a
  column, a table or an index needs no test of its own: the postgres
  group already applies every pending migration before it runs.
- API routes must validate authentication. This is enforced for every
  route automatically: `__tests__/integration/api-auth-guard.test.ts`
  walks `app/api/**/route.ts` and requires 401 without a session
  (before any data access) and 403 for a state-changing request from
  another origin. The two routes of the folder import are walked there
  as if they were open; closed, as they are in the app, they answer 404
  before the session check (`folder-import-closed.test.ts`). A new route
  needs no extra test for that - but a deliberately public route or a
  read-only `POST` must be added to the `PUBLIC` / `READ_ONLY_POST` lists
  at the top of that file, with the reason. Access to another user's
  rows is covered by
  `__tests__/integration/cross-user-access.test.ts` (the queries a
  route makes) and, for the library routes, on real rows by
  `__tests__/postgres/library-postgres.test.ts`; extend them when a
  route takes the id of a user-owned row.
- A new page under `app/(app)` must call `requireUserId()` as its first
  statement, and a new sign-out control must go through `logOut()` or
  `logOutEverywhere()` (`lib/log-out.ts`). Both are enforced over the source by
  `app-pages-session-guard.test.ts` and `log-out-paths.test.ts`; a
  deliberate exception is added to the list at the top of the test,
  with the reason.
- This section says which tests must exist. Which checks a change needs
  before it is reported as done is decided by risk: `AGENTS.md`,
  "Checks".
- `scripts/verify-*.ts` are scripts run by hand. No change requires
  them and no check includes them. `verify-email-signin.ts` and
  `verify-google-link.ts` write to the database the app is configured
  for (throwaway `@example.invalid` rows, removed at the end). What the
  first shows about redemptions and tries at the same moment is tested
  by `__tests__/postgres/email-signin-postgres.test.ts`. What a Google
  sign-in writes has no test on a real PostgreSQL - an open item of the
  internal register.
- Test data never contains a real or default-looking credential. Use
  an obviously fake value (`not-a-real-password`).

## Tests against a real PostgreSQL

Almost every test replaces the database. A few things only PostgreSQL
itself can show - concurrent requests, a statement that is blocked and
arrives late, a cascade, a migration. Those are the files of the
postgres group, which **does not start unless `TEST_DATABASE_URL` is
set**:

- `__tests__/postgres/user-sessions-postgres.test.ts` - the session
  registry, then the session management API on top of it. Run it when
  `lib/auth/sessions.ts`, the `UserSession` model or a migration
  changes;
- `__tests__/postgres/rate-limit-postgres.test.ts` - the request
  limiter: its one deciding statement under concurrent requests, the
  lost race, time after a lock wait, the cleanup, a database that
  fails or stays silent, a counted request given back (repeats,
  a changed window, requests racing give-backs, a give-back that runs
  out of time), and the sign-in email route on top of it -
  including which rows exist after requests with forged, missing and
  trusted addresses. Its last part runs both routes that send mail
  with the real mail library against a mail server made for the test
  (`__tests__/helpers/smtp-stub.ts`): which failed sends give the
  address its request back and which do not, and the limit on emails for
  the whole site under requests at the same moment. Run it when
  `lib/rate-limit.ts`, `lib/rate-limit-postgres.ts`, `lib/client-ip.ts`,
  `lib/mailer.ts`, `lib/mail-budget.ts`, a route that sends mail, the
  `RateLimitCounter` model or a migration changes. A pretend database
  cannot stand in for it: it was this file that found a statement
  PostgreSQL refused although every test with a pretend database
  passed;
- `__tests__/postgres/library-postgres.test.ts` - the shared catalogue
  and a first add (many requests for one title, one franchise or one
  search result at the same moment, a film and a series with the same
  TMDb id, the same title added twice at once by one user), a refresh of
  the catalogue that leaves the images a person chose and whatever an
  answer does not tell, and the library through its routes on real rows:
  the list a person gets, a delete by the owner, another person's title
  answered like one that is not there and left unchanged, the Undo of a
  move and of an add, a bulk move and the two changes of marks, with lists
  of 50,000 ids and while another request holds a row, and a title marked
  as adult: gone from the library, the tops and the people leaderboard, and
  back with the mark gone. TMDb is replaced at `fetch`, so the app's own
  client and mappers run. Run it when `getOrCreateMediaItem`, `refreshMediaItem`, `persistMovieCollection`, `setMovieSearchCache`, a
  route under `app/api/movies`, `lib/adult-content.ts`,
  `lib/people-leaderboard.ts`, a read of `lib/ranking-service.ts` or the
  `MediaItem` / `UserMedia` models change;
- `__tests__/postgres/library-list-postgres.test.ts` - the list of `/nest`
  and `/wishlist`, which is read in parts: the same titles in the same order as
  one query gives, no title twice or missing at the border of a part, a list
  of one moment while titles are moved, deleted and added between two parts,
  and a bulk move of the whole list and of the titles of a filter. Run it when
  `lib/library-list.ts`, `userMediaSlimSelect`, the bulk move or the `UserMedia`
  model changes;
- `__tests__/postgres/session-revocation-postgres.test.ts` - a session
  that was ended, through the real `getServerSession(authOptions)`:
  the same cookie is refused by a library route after one session is
  ended, after "Sign out from all devices" and after the time limits,
  another session still works, and what a route answers while the
  registry cannot be asked. Run it when `lib/auth.ts`,
  `lib/auth/require-user.ts`, `lib/auth/sessions.ts` or NextAuth changes;
- `__tests__/postgres/account-deletion-postgres.test.ts` - deleting an
  account with a library, a Google link and sessions: every row of the
  user is gone, the catalogue and other accounts stay, a second
  confirmation, two at the same moment, and a transaction whose answer
  is lost, comes too early or is a rollback. Run it when the deletion
  route or a relation of `User` changes;
- `__tests__/postgres/email-signin-postgres.test.ts` - the emailed
  code and link: one winner among redemptions at the same moment, the
  tries of a code and of the hour under parallel wrong codes, a new
  code replacing the old one, one account for two first sign-ins at
  once. Run it when `lib/auth/email-signin.ts` or the `EmailSignIn`
  model changes;
- `__tests__/postgres/franchises-postgres.test.ts` - the list of
  `/franchises`, one statement of raw SQL: which franchises are shown
  and in what order, for two people with films of the same
  franchises the count and the poster of each, and a part that is adult or
  deleted on TMDb. Run it when
  `lib/franchises-service.ts`, `lib/adult-content.ts`, the `MovieCollection` or the
  `UserMovieCollection` model changes;
- `__tests__/postgres/rankings-postgres.test.ts` - the tops: the order of a
  rating top and the same places behind the people leaderboard, also after the
  numbers have changed, the stored places of a revenue top, the year that opens by
  itself, the vote floor of a year that is built, a rebuild that replaces one
  top and no other, or nothing when a title fails, a rebuild by revenue that leaves
  out what does not belong there and removes no film, who is in Most Voted, Top Profit
  and Top ROI, and how far the list by revenue is read, whatever old numbers the
  catalog holds and whatever could not be loaded. Run it when
  `lib/ranking-service.ts`, `lib/people-leaderboard.ts`, `storeListedRating` or the
  `TopMovieRanking` model changes;
- `__tests__/postgres/search-postgres.test.ts` - the search in the
  catalogue: ANALYZE of `MediaItem` with an empty `search_path`, as the
  automatic one runs, accents, typing errors, an adult title. Run it when
  `lib/media-search.ts`, `immutable_unaccent()` or the search index
  changes;
- `__tests__/postgres/people-search-postgres.test.ts` - the people
  search through its route: which names a query finds and which it does
  not, a person that was added or renamed, the order and the limit,
  soft-deleted people, when TMDb is asked, and which people flagged as adult
  the search, the page and the import show. Run it when
  `lib/people-search.ts`, `lib/adult-content.ts`, `person_search_key()`, `immutable_unaccent()` or
  the `Person` model changes;
- `__tests__/postgres/statement-timeout-postgres.test.ts` - the time limit of
  a statement: a transaction that waits for a lock is cancelled as a whole and
  its connection stays good, a client without the limit is not cut, a client
  works again after the server has ended its connections. Run it when
  `lib/create-prisma-client.ts`, `lib/prisma.ts` or Prisma changes;
- `__tests__/postgres/monitoring-postgres.test.ts` - what the monitoring
  writes: totals that are repeated or arrive late, several real processes at once,
  the limit on new incidents for eight clients at the same moment, the details of an
  incident that two processes or versions write, in whatever order, one that was closed
  meanwhile, the last write of a process, the days, also with writes that arrive weeks late or while the days are
  worked out, the active users, what is closed and what the notices read, what is deleted and what has to stay, a counter that has not moved and a process that could not write
  for over 90 days, a database without the tables, the report. Run it when
  `lib/monitoring/`, `lib/create-prisma-client.ts` or the models `MonitoringCounter` and `Incident` change.

The files run one after another (`vitest.config.mts`): they share one
database, and each removes what it made. Every file starts through
`__tests__/helpers/test-database.ts` - the guarded start in one place;
a new file of this group uses it too.

`npm test` does not run them. Say in the report whether you ran them.

They create, change and delete rows, so they run only against a
throwaway database. `lib/test-database-guard.ts` decides, and there is
no flag or variable that overrides it:

- the connection string points at this computer, at a database whose
  name says `test`, on a PostgreSQL server other than the one the app
  is configured for (same port on this computer = same server);
- the database carries a marker comment, set by whoever created it for the
  tests: a person by hand, or the CI job that has just started it. The
  tests never set it, so a working database, a copy of one or anybody
  else's database cannot pass by accident. A name alone is not enough;
- it holds no user outside the test mail domain and no catalogue.

On such a database the tests apply pending migrations with `prisma
migrate deploy` - never a reset - and delete only the users they
created themselves (the limiter's file: only rows of
`RateLimitCounter`, which holds nothing but such counters, and one
empty schema it creates and drops; the monitoring's file empties the two
tables of the monitoring, and has one such schema as well).

Setting one up (PowerShell; `<throwaway>` is any made-up password):

```powershell
docker run -d --name movienest-test-pg -e POSTGRES_PASSWORD=<throwaway> -e POSTGRES_DB=movienest_test -p 127.0.0.1:55432:5432 --tmpfs /var/lib/postgresql/data postgres:16.16-trixie
# a few seconds later, once the server is up:
docker exec movienest-test-pg psql -U postgres -d movienest_test -c "COMMENT ON DATABASE movienest_test IS 'movienest:disposable-test-database'"
$env:TEST_DATABASE_URL = "postgresql://postgres:<throwaway>@127.0.0.1:55432/movienest_test"
npm run test:postgres
Remove-Item Env:TEST_DATABASE_URL
docker rm -f movienest-test-pg
```

`--tmpfs` keeps the data in memory: no Docker volume is created and
nothing is left after `docker rm`. The run takes about two minutes -
the registry's and the limiter's files a little under a minute each,
because several of their tests wait out a time limit on purpose (3
seconds for the registry, 2 for the limiter); the other eleven a
few seconds together. The files must not run at the same time: one would
delete test users another is still using.

A route in these newer files is called with a real session:
`__tests__/helpers/signed-in-request.ts` lets NextAuth's own
`getServerSession` read the request of the test. Every other route
test replaces `getServerSession` - which is why only this group can
show that a session ended on the server is refused.

## Browser tests

`npm run test:e2e` builds the app, starts it through `server.js` as in
production and opens it in Chromium, the one browser of CI. On a developer's
desktop it takes a little under a minute, six to ten seconds of it before the first
test. `npm run test:e2e:cross-browser` opens the same app in Firefox and WebKit,
by hand only, a little over two minutes. It runs the tests marked
`inEveryBrowser` (`test.ts`): those of what the engine of a browser can change -
the pages, the list and its layout, the windows, the journey through the library,
and the theme of the home page and the sign-in pages: on a load, on a reload, by a
link and by browser Back. The sign-in, the sessions and the deletion of an account,
with the theme after a session has ended, and the library after browser Back are left
to Chromium: they test the server, the cookies and the router of Next.js, and the
sign-in emails of a run are limited. When a run is asked for: `AGENTS.md`,
"Checks"; in Firefox and WebKit: `.claude/skills/task-verify/SKILL.md`, "Which
checks".

**A browser test is written only when** it covers a substantial risk, no
cheaper level can show the failure, and the reason why it takes a browser can
be named. It adds to the other groups and proves nothing again that they
prove. What a component, a route or a PostgreSQL test can show is tested
there: refusals and late answers, the single combinations of filters, whatever
needs an answer of TMDb. The look of a page and its decoration - places, colours, the
sky, the wall of posters - is checked by eye and gets no browser test.

**Before the first run:** `npx playwright install chromium`, for the other run
`npx playwright install firefox webkit` (once, and after every update of
Playwright; the browsers are kept outside the repository), and
the throwaway PostgreSQL with `TEST_DATABASE_URL` as for the postgres group
("Tests against a real PostgreSQL" above). Ports 3100 and 3101 have to be
free: a server that is already there is never used, the run ends. A
development server on port 3000 may go on running.

**What a run consists of** (`__tests__/e2e/stand.ts`, started by
Playwright):

- *A database of its own*, `movienest_e2e_test`, made new for each run on the
  throwaway server and dropped at the end, also after a failed test.
  `lib/test-database-guard.ts` decides first whether that server may be used.
  It is not the database of the postgres group, because the guard refuses one
  that holds a catalogue.
- *A catalogue of its own* (`catalogue.ts`): 64 made-up titles, a franchise and a
  director. The app of the stand cannot ask TMDb, so whatever an opened page
  would ask for has to be there. No title has a picture, and so no page asks
  for one. A test that needs more adds it there. The images of the home page and
  the sign-in page have made-up addresses (`LANDING_IMAGES` in `stand.ts`), and
  `test.ts` answers each of them with one dot.
- *An environment of its own.* Every variable that a local `.env` file names
  is replaced or emptied, so no key, address or password of the developer
  reaches the app. Without a TMDb token `lib/tmdb.ts` sends nothing; the pages
  themselves are let through to this app only, and the list of trending titles
  is answered as an empty one (`test.ts`).
- *Its own build*, in `.next/e2e`: the usual one stays. The next `npm run
  build` removes it, which costs nothing. It is built with another
  `NEXT_PUBLIC_APP_URL` than the server is started with: when the origin
  check takes the address of the build, no sign-in succeeds.
- *Mail* goes to `smtp-tls-stub.ts`. The stand hands the letters out at port
  3101, on this computer only; nothing is delivered.

**The session.** `sign-in.setup.ts` signs the one main account in, once a
run, through the form and the emailed code. The other tests start with the
cookies it saved (`storageState`), each in a browser context of its own. There
is no way round the sign-in and no token made by hand. The secret that signs the
cookies is new in each run, and the saved file is removed at the end. A test
of the sign-in itself, or one that ends sessions or deletes the account, makes an
account of its own (`account.spec.ts`). Sign-in emails are limited, to ten an hour
for all the tests of a run together. A run in Chromium uses six, so `--repeat-each`
works for a part of it only; the run in Firefox and WebKit uses one, the session
that the sign-in in Chromium saved. A test that opens a browser context of its own
closes it to the outside with `keepInside`.

**The library** of the main account is put back before each test that opens it
(`resetLibrary`, mostly as `test.beforeEach(resetLibrary)`): sixty titles in Nest,
none in Planned. After the sign-in it is empty. So a test may change it, and the
order of the tests does not matter.

**Rules:**

- One worker, no retries. A test that fails now and then is a defect of the
  test or of the app, and the reason is looked for.
- An element is found by what a person sees: its role and name, its label,
  its text. A test waits with `await expect(...)`, never for a time.
- The app shows a change of the library before the server has confirmed it, and
  then asks for the page again. A test that reloads the page after one waits for
  both (`saved` in `library.spec.ts`): Firefox aborts a reload that cuts the
  second request short.
- A test types into a field only once the page's own script has drawn something:
  a text typed before the hydration is lost (seen in WebKit, `library.spec.ts`).
- A test ends on a page that has loaded. Playwright takes its screenshot then,
  also when the test has passed, and can wait five seconds for a page on its way.
- `test` and `expect` are imported from `./test`, not from Playwright.
- The log of CI is public, and a step that fails prints two things: the value or
  the address it was given, and the address of a page that was still on its way
  when the step began. So a code is typed with the keyboard and not by `fill`
  (`sign-in.ts`). A link with a token is opened by a script of the page and not
  by `goto` or a click, and the next step waits for `domcontentloaded`
  (`account.spec.ts`).
- No page objects and no base classes; a helper when the same steps are
  really repeated.

**When a test fails** on a developer's computer, a screenshot and the trace are in
`test-results/` (`npx playwright show-trace <file>`). The trace holds the
cookies and requests of the run and is not handed on. With the variable `CI`
set neither is made. Screenshots are not compared with earlier ones, and none
is kept in the repository. One test:
`npx playwright test --project=chromium -g "<a part of its name>"`; with a window to follow it:
`npx playwright test --ui`.

## Browser checks

For what the browser tests do not cover. When a change is checked in a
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
  tested by `__tests__/infrastructure/mailer-tls.test.ts` with
  `__tests__/helpers/smtp-tls-stub.ts` (STARTTLS and TLS from the first
  byte; its certificate for "localhost" is made when the tests run -
  the key stays in memory, nothing key-like is in the repository): each
  message is sent by a process of its own
  (`__tests__/helpers/send-one-email.ts`, started through `tsx`) that is
  told to trust the certificate with `NODE_EXTRA_CA_CERTS` - or is not,
  and must fail. Its four tests of port 465 are skipped where that
  port cannot be listened on; CI makes the port available first and fails
  when it cannot. **Never switch a certificate check off
  to make a test pass.** A stand that runs the production build needs
  a mail catcher that speaks TLS and the same variable for the app's
  process, with `SMTP_HOST=localhost`.
- In tests, outgoing mail goes to `__tests__/helpers/smtp-stub.ts`: a
  few lines of SMTP on a local port that can refuse at every stage,
  stay silent, break the connection, offer PIPELINING - and that
  writes down every command it RECEIVES. A test of "the recipient was
  never sent" reads that list, the server's side of the wire, not what
  the mail module says about itself. The `mailer-*.test.ts` files of
  `__tests__/infrastructure` run the real mail library against it -
  and, in `mailer-library-contract.test.ts`, the library's OWN
  transport next to ours, to compare the two conversations command for
  command. What needs no mail server (how a failure is read, the rules
  in the source) is in `__tests__/unit/mailer.test.ts`. Run
  `npm run test:infra` after any update of `nodemailer`
  (`AUTH_AND_SECURITY.md → Outgoing mail → Updating nodemailer`); a
  new major version fails `__tests__/unit/mailer.test.ts` on purpose.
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
  same cookies. Run the same checks against the code without the guard
  as well, to prove the method. It replaces Google's answer only. The scripts are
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
  caller that goes round it, and an entry point with a secret. It shows
  what the app does with a given entry point.
- **A stop signal cannot be sent to another process on Windows** - the
  target is simply ended. To exercise the server's orderly stop, load
  `server.js` in a small script, call its exported `main()`, and raise
  the signal inside the process (`process.emit("SIGTERM")`). A real
  one takes a server on Linux: a container and `docker kill -s SIGTERM`.

## Existing fixtures and helpers

What several test files share is in `__tests__/helpers/` - plain
functions, one subject a file. Look there before writing a builder or
a stand-in again:

| File | For |
|---|---|
| `route-call.ts` | a route called as a signed-in user or as nobody: `signedInAs`, `notSignedIn`, `jsonRequest` (the test file keeps its own `vi.mock("next-auth")` line) |
| `api-route-walk.ts` | the walk over every `app/api/**/route.ts` and the stand-ins that record any use of the database or the network - for the two guard tests and `folder-import-closed.test.ts` |
| `source-code.ts` | the source of app files without comments, for rules checked over the text |
| `bulk-import-stream.ts` | reading the event stream of the bulk-import routes; a TMDb search result |
| `media-fixtures.ts` | a card of the Top lists, a part of a collection, the three library statuses |
| `fetch-replies.ts` | scripted answers of `fetch` and the list of requests that were sent |
| `mail-stand.ts`, `smtp-stub.ts`, `smtp-tls-stub.ts`, `send-one-email.ts` | the mail servers made for a test ("Browser checks" above); the browser tests use `smtp-tls-stub.ts` |
| `counted-events.ts` | a monitoring that only remembers what it is told, for the tests that ask what the app counts and reports |
| `monitoring-memory.ts`, `source-maps-memory.ts`, `monitoring-process.ts` | not imported but run as processes of their own: the monitoring with all of its limits reached, and the reading of large source maps with a small heap, which both print what memory they took; and a process that meets errors, writes them into the test database and ends |
| `ask-unreachable-database.ts` | not imported but run as a process of its own: the app's client asks a database that is not there, and the test reads what is printed of it under each `NODE_ENV` |
| `test-database.ts`, `signed-in-request.ts` | the guarded start of a PostgreSQL test and a route called with a real session ("Tests against a real PostgreSQL" above) |

Two scripts fill a library for checks by hand of the bulk operations:
`scripts/seed-user-library.ts` (a preview unless `--commit`) and
`scripts/seed-test-account.ts` (writes unless `--dry-run`). Both refuse
any database that is not on this computer
(`lib/local-database-guard.ts`), and that cannot be overridden.

Three smoke scripts check by hand what no test does; how each is used
is in its header. `npm run smoke:tmdb-cap` - after a change of the
limiter in `lib/tmdb.ts` or of `TMDB_MAX_CONCURRENCY`; it calls the
real TMDb and passes when the largest number of requests in flight is
not above the cap and nothing was retried. `npm run smoke:tmdb-jitter` -
after a change of the backoff; the retries have to wake spread over
1000-1500 ms, not all at 1000. `npm run smoke:posters-ttl` - the
150-day limit of the poster cache; it backdates and refreshes one real
catalog row of the database it is pointed at.

A thing goes there only when it is really repeated - three files, or
two large copies. A `vi.mock` stays in the test file that needs it: it
says what is real and what is replaced there. Don't build a second
test framework on top of Vitest; extend what is in place.
