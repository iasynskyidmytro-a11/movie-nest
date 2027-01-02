# Movie Nest

![Movie Nest - the landing page](docs/screenshots/hero.webp)

A personal movie and TV-series library. You search the TMDB catalogue, build
your personal collection in **Nest**, keep the titles you plan to watch in
**Planned**, filter and slice the library, and explore people, franchises and
all-time tops.

Movie Nest is a single-user, ad-free, self-hostable app, built for one
question: "what is in my library, and what should I watch tonight?"

**Status:** pre-production. The app runs locally; it is not deployed
publicly yet.

Development started in May 2025 in a private repository; this one begins
with a snapshot of it, without the earlier history. Some comments and
documents point to internal documents, or to sections of a document, that
are kept outside this repository (the security reference, the
pre-production checklist, plans, the notes about the development setup).

## Screenshots

Taken with demo data, in the dark theme. The pictures in them are drawings,
and the descriptions and the biography are texts written for these
screenshots; the app shows the real ones from TMDB.

**Nest** - the library, with the details of the selected title:

![The Nest page: the library list and the details of a title](docs/screenshots/nest.webp)

**Top** - the all-time top grossing movies; the green mark shows what is
already in the library:

![The Top page: the ten top grossing movies](docs/screenshots/top.webp)

**Franchises** - progress through a film series:

![The Franchises page: a trilogy with two of three films in the library](docs/screenshots/franchises.webp)

**People** - a person's profile and best-known work:

![The People page: a director's profile](docs/screenshots/people.webp)

## Features

- **Library** - Nest (your personal collection) and Planned (to watch), with
  a separate Watchlist mark for what to watch next.
- **Discover** - search TMDB by title and year, add a title to Nest or
  Planned, see what is trending.
- **Title details** - tagline, credits, budget and revenue, trailer, where to
  watch in your region, posters and backdrops to choose from, similar titles.
- **Filters and Random Pick** - by type, director or writer, star, genre and
  year; Random Pick chooses one title from the filtered view.
- **Bulk edit** - multi-select editing of the Watchlist and bulk moves
  between Nest and Planned, with keyboard navigation.
- **Top** - all-time, per-year (movies) and per-decade (series) rankings - by
  rating, votes, revenue, profit or return on the budget -, as a Top 10 poster
  grid or the whole list.
- **People** - search and browse actors and directors, with a filmography
  that shows what is already in your library.
- **Franchises** - film series with your progress through each.
- **Transfer** (built, not offered in the interface yet) - bulk import of a
  library from a folder of films: the
  titles and years are read from the file and folder names and matched
  against TMDB. (Export is planned, not built yet.)
- **Account** - passwordless sign-in (a code or link sent by email, or
  Google), a list of active sessions that can be ended one by one or all at
  once, and account deletion confirmed by an emailed link.
- **User Guide** - an illustrated guide to the app in 12 sections, on a page of
  its own.

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router, server components), started through the app's own HTTP server `server.js` |
| UI | React 19, TypeScript 6, Tailwind CSS 4, Radix UI primitives |
| Auth | NextAuth 4 (JWT strategy) plus a server-side session registry |
| Database | PostgreSQL 16 through Prisma 6 |
| External API | TMDB |
| Mail | Nodemailer (SMTP, TLS only) |
| Tests | Vitest and Testing Library |

## What is worth looking at in the code

- **Passwordless sign-in and sessions** - `lib/auth.ts` and `lib/auth/`.
  Every sign-in has a row in a session registry that is asked on every
  read, so a session can be ended on the server. A plain-language tour:
  [`docs/authentication-explained.md`](docs/authentication-explained.md).
- **Request limits** - `lib/rate-limit.ts` and `lib/rate-limit-postgres.ts`:
  counters in PostgreSQL, keys stored only as HMACs, and a request is
  refused when a limit cannot be checked.
- **Shared catalog, per-user state** - one `MediaItem` row per TMDB title
  for everyone, per-user rows only in user-owned tables. Identity is always
  the pair `(tmdbId, mediaType)`: TMDB's movie and series ids overlap.
  See [`docs/project-context/DATABASE.md`](docs/project-context/DATABASE.md).
- **A resilient TMDB client** - `lib/tmdb.ts`: a process-wide concurrency
  limit, retries with exponential backoff and jitter, `Retry-After`
  support. Why it is built this way:
  [`docs/ARCHITECTURE_DECISIONS.md`](docs/ARCHITECTURE_DECISIONS.md).
- **Database-first search** - `lib/media-search.ts` queries the local
  catalog through a trigram index before falling back to TMDB.
- **One details dialog with a navigation stack** - `contexts/deep-dive-context.tsx`
  and `components/deep-dive/`: drill from a ranking to a title to its
  franchise and back, with the data cached on each stack entry.
  See [`docs/architecture/deep-dive-navigation.md`](docs/architecture/deep-dive-navigation.md).
- **Tests** - among them guards that walk every API route and fail on a
  handler that answers without a session or accepts a request from another
  origin (`__tests__/integration/api-auth-guard.test.ts`).

## Getting started

You need Node.js 24 (24.24.0 or newer), npm 12.2.3 (the version the project
is checked with), Docker (for the local PostgreSQL) and a TMDB v4 read access
token. `.nvmrc` holds the Node.js version the project is developed on; it
comes with npm 11, so npm is installed on its own:
`npm install -g npm@12.2.3`. To leave the npm of the computer as it is, run
the install below as `npx -y npm@12.2.3 install`. An older npm is not
supported: it does not apply the project's rule for install scripts in full.

1. Install the dependencies (this also generates the Prisma client):

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and set at least:

   - `DATABASE_URL`, `DIRECT_URL` and `POSTGRES_PASSWORD` - the local
     database; the exact form is in `.env.postgresql.example`
   - `NEXTAUTH_SECRET` - any random string locally
   - `TMDB_API_TOKEN` - needed to search and add titles

3. Start the database and create the tables:

   ```bash
   npm run db:start
   npm run db:migrate
   ```

4. Start the app and open http://localhost:3000:

   ```bash
   npm run dev
   ```

Notes:

- Start the app with `npm run dev` (or `npm run build` and `npm start`), not
  with a bare `next dev` or `next start`. `server.js` gives the app the
  network address of each connection, which the request limits need.
- You can sign in locally without a mail server: in development the sign-in
  code is also printed to the server console. The SMTP and Google variables
  are optional locally and required in production.
- A new database has an empty catalog. Titles are fetched from TMDB as you
  search and add them; the Top pages read ranking snapshots that are built
  by scripts (see "Ranking snapshot architecture" in
  [`docs/project-context/PROJECT_OVERVIEW.md`](docs/project-context/PROJECT_OVERVIEW.md)).

Every setting is listed and explained in `.env.example`. The database
variables must be in `.env` (the Prisma CLI and Docker Compose read only
that file); the others may be in `.env` or `.env.local`. Neither file is
tracked by Git.

### Google sign-in (optional locally)

1. In the Google Cloud Console (APIs & Services → Credentials) create an
   **OAuth 2.0 Client ID** of the type **Web application**.
2. Add the authorized redirect URI
   `http://localhost:3000/api/auth/callback/google` (for a deployment:
   the same path on its own domain).
3. Put the client id and the client secret into `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`.

While the consent screen is in Testing mode, only the Google accounts
added there can sign in. A Google account on an address that Google does
not host (neither Gmail nor Google Workspace) is asked once to confirm
the address with an emailed code, so for those accounts Google sign-in
needs working mail too.

### Mail (optional locally)

Any SMTP service works (`SMTP_*`, `FROM_EMAIL`); mail is sent over TLS
only. Without it you can still sign in locally, because the code is
printed to the server console; deleting an account cannot be tried,
because its confirmation link is only ever emailed.

### What a production start needs

`lib/env.ts` checks the settings when the server starts. With a required
one missing or wrong, a production server serves nothing: every request
is answered `500` and the reason is in the log.

- The database of its own, with the migrations applied by
  `npm run db:migrate` before the app starts - a build does not apply
  them, and without the tables nobody can sign in.
- `NEXTAUTH_SECRET` - a random value (`openssl rand -base64 32`);
  `NEXTAUTH_URL` and `NEXT_PUBLIC_APP_URL` - the public address, with
  `https://` and nothing after the host.
- Working mail: sign-in by code and account deletion depend on it.
- `MAIL_DAILY_LIMIT` - how many emails the site may send in 24 hours,
  chosen from the mail provider's allowance as `.env.example` says.
- `RATE_LIMIT_STORE=postgres` and a `RATE_LIMIT_KEY_SECRET` of at least
  32 characters that is not the value of `NEXTAUTH_SECRET`.
- `CLIENT_IP_TRUST` and what its mode needs, matching what stands in
  front of the app.
- The start command `npm start` (`node server.js`), never `next start`.

## Checks

```bash
npm run check             # the next six, one after another
npm run typecheck         # type check of the application
npm run typecheck:tests   # type check of the tests (tsconfig.tests.json)
npm run typecheck:scripts # type check of scripts/ (tsconfig.scripts.json)
npm run lint              # ESLint, zero errors and zero warnings
npm run knip              # unused files, exports and packages, undeclared packages, import cycles (knip.jsonc)
npm test                  # Vitest, the fast group; the other groups: docs/agent-operations/TESTING_STRATEGY.md
npm run build             # production build
```

One group of tests runs against a real PostgreSQL database
(`npm run test:postgres`). It needs a dedicated, marked test database
(`lib/test-database-guard.ts`) and does not start without one. The browser
tests (`npm run test:e2e`, Playwright) need the same database server and
`npx playwright install chromium`. In Firefox and WebKit they are run by hand
(`npm run test:e2e:cross-browser`).

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs all of this
but the run in Firefox and WebKit, and a secret scan, on every pull request, and
all but the browser tests again on every push to `main`. When only
documentation has changed, the tests, the other code checks and the build are
left out.

Which of these a change needs is decided by its risk:
[`AGENTS.md`](AGENTS.md), "Checks".

## Project structure

```
app/          routes: pages and API handlers (App Router)
components/   React components
contexts/     React contexts (details dialog stack, library status store)
lib/          business logic: auth, catalog, TMDB client, request limits
prisma/       schema and migrations
scripts/      maintenance scripts (ranking snapshots, catalog refresh)
__tests__/    unit and integration tests
docs/         architecture, security and feature documentation
server.js     the HTTP server the app is started with
proxy.ts      route protection (Next.js 16's name for middleware)
```

## Documentation

| Topic | Document |
|---|---|
| Architecture overview | [`docs/project-context/PROJECT_OVERVIEW.md`](docs/project-context/PROJECT_OVERVIEW.md) |
| Sign-in and sessions | [`docs/authentication-explained.md`](docs/authentication-explained.md) |
| Database | [`docs/project-context/DATABASE.md`](docs/project-context/DATABASE.md) |
| API | [`docs/project-context/API_FLOW.md`](docs/project-context/API_FLOW.md) |
| Features | [`docs/project-context/FEATURES.md`](docs/project-context/FEATURES.md) |
| Errors and the log of the server | [`docs/MONITORING.md`](docs/MONITORING.md) |
| Architecture decisions | [`docs/ARCHITECTURE_DECISIONS.md`](docs/ARCHITECTURE_DECISIONS.md) |

## How it is built

The project is developed by one developer working with AI coding agents. The
rules the agents follow are part of the repository:
[`AGENTS.md`](AGENTS.md) holds the rules of the work, and
[`docs/project-context/AI_DEVELOPMENT_GUIDELINES.md`](docs/project-context/AI_DEVELOPMENT_GUIDELINES.md)
the rules of the code.

## Data and attribution

This product uses TMDB and the TMDB APIs but is not endorsed, certified, or
otherwise approved by TMDB.

Where-to-watch data is powered by JustWatch and comes through TMDB.

## License

Copyright (c) 2024-2026 Dmytro Yasynskyi. All rights reserved. The source code
is public so that it can be read; it is not open source. The terms are in
[`LICENSE`](LICENSE). Third-party code and material stay under their own
licences: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
