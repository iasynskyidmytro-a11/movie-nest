# Movie Nest - architecture overview

> A map of the system: the layers, what each one is responsible for, and
> how the subsystems reach each other. What the product does is in
> `README.md` and `FEATURES.md`; what the data means is in `DATABASE.md`;
> the reasons behind the decisions are in
> `docs/ARCHITECTURE_DECISIONS.md`.

## The layers

```
Browser (React client components)
   │
server.js    the app's own HTTP server
   │
proxy.ts     redirects; 401 for an API call without a session cookie
   │
app/         pages (server components)  and  API routes (app/api/*)
   │
lib/         services: catalog, sign-in and sessions, request limits, mail
   │
PostgreSQL (Prisma)   TMDb API   SMTP server   Telegram and Healthchecks.io (notices)
   ▲
scripts/     offline jobs: ranking snapshots, catalog refresh, backfills
```

| Layer | Responsible for | Never |
|---|---|---|
| `server.js` | Starts Next.js and gives it the network address of every connection, which the request limits need. The app is started through it only (`npm run dev`, `npm start`); `next start` serves nothing in production | - |
| `proxy.ts` | Redirects between the public and the signed-in part; `401` for an API request without a session cookie. It only decodes the cookie (`getToken()`) | Decides access to data - every page and every handler asks the session registry itself |
| Pages (`app/(app)`, `app/(public)`) | Server components: `requireUserId()` first, then reads through Prisma | Write to the database |
| API routes (`app/api`) | Orchestration: session, same origin, request limit, validation. They write the user-owned rows | Create or change a shared catalog row themselves |
| Services (`lib/`) | Everything that has rules: catalog ingestion and its caches, sign-in and sessions, request limits, mail, the TMDb client | Put per-user state into a shared catalog row |
| Client components | Call the API and keep the state of the interface | Use Prisma |
| Scripts (`scripts/`) | Offline work through the same services: ranking snapshots, catalog refresh, backfills | - |

## Shared catalog, per-user state

PostgreSQL holds a shared catalog and each user's own state, nothing
else: TMDb is the source of the metadata. `MediaItem` is global (one row
per TMDb title); `UserMedia` is the per-user row that carries
`inWatchList` / `inWishList`. Two users adding the same film share its
metadata. People, filmographies, franchises and ranking snapshots are
shared in the same way.

Single canonical write path for a title:

```
TMDb → lib/media-item-service.ts (getOrCreateMediaItem) → MediaItem
                                                            ↓
                                    UserMedia (only on an add to the library)
```

Routes never construct a `MediaItem` themselves; `Person` and
`PersonCredit` follow the same shape through `lib/person-cache.ts`.
Which module may write which table, and what deleting a user removes:
`DATABASE.md`, "Write authority".

## Sessions and sign-in

The session cookie is a NextAuth JWT; every sign-in also has a row in
`UserSession`, and every `getServerSession()` asks that registry - so a
session can be ended on the server and expires there. Sign-in is by an
emailed code or link, or by Google; there are no passwords. State-changing
routes enforce the same origin (`lib/request-security.ts`,
`NEXT_PUBLIC_APP_URL`). The flow: `docs/authentication-explained.md`.

## TMDb

- **One client.** `lib/tmdb.ts` wraps every outbound call with a
  429-aware retry, exponential backoff with jitter, a process-wide
  semaphore (`TMDB_MAX_CONCURRENCY`, default 4) and a time limit, so a
  transient TMDb problem does not reach the user as an error, and a TMDb
  that does not answer does not keep them waiting. The limits and their
  reasons: `docs/ARCHITECTURE_DECISIONS.md`, "TMDb client".
- **One process.** That semaphore, the sharing of requests already in
  flight and the in-memory caches (trending, the people leaderboard)
  assume one long-lived instance - the reason for the
  hosting decision in `docs/ARCHITECTURE_DECISIONS.md`.
- **Database first.** What was read from TMDb is stored and refreshed by
  a rule per field, and the search asks the local catalog before TMDb:
  `DATABASE.md`, "Cache TTL policy" and "The catalog as a search corpus".

## Ranking snapshot architecture

The Top pages do not depend on TMDb to answer a request.

- **Top Rated and Top Grossing by year (movies) and Top Rated by decade
  (series)** are materialized: an
  offline script collects the candidates from TMDb `/discover`, ingests
  them through the catalog services and stores the titles of the top in
  `TopMovieRanking`. A request reads the snapshot, joins `MediaItem`
  for the display fields and adds the caller's library status. The titles
  stay the same until the next rebuild; the order of a top by rating
  follows the ratings in `MediaItem`.
- **A missing snapshot.** The per-year route answers an empty list and
  logs it. The per-decade route answers `404`: there a missing snapshot
  is a gap in the backfill.
- **All-time lists, and every list of Most Voted, Top Profit and Top ROI**, are
  not snapshots: they are computed from `MediaItem` on every request.
- **Filling** is done by scripts: `npm run load:ranking-titles` brings the titles
  that the computed lists need into the catalog, `backfill:rankings`,
  `backfill:tv-rankings` and `refresh:rankings` build the snapshots. Nothing
  schedules them yet; lifecycle and refresh policy: `DATABASE.md`,
  "`TopMovieRanking`".

## Request limits and mail

Request limits are counted in memory in development and in the
application's own PostgreSQL in production, where that store is
required; a limit that cannot be checked refuses the request. How often
an account may ask TMDb: `API_FLOW.md`, "Asking TMDb". Mail
(the sign-in code, the account-deletion link) leaves through SMTP in
`lib/mailer.ts` and never without TLS.

## Errors and the log

For a failure on the server the app writes a line into the log: what kind of error
it was, what that means and where in our source it arose, without the text of the
error. The same line has the code that the page of an error showed:
`docs/MONITORING.md`.

## The interface

- **Library status** of a title is kept in one client store and
  published to every surface that shows it:
  `docs/architecture/media-status-architecture.md`.
- **A title, a franchise, a ranking and a list of similar titles** open
  in one dialog with a stack of levels:
  `docs/architecture/deep-dive-navigation.md`.
- **Three error boundaries**: `app/(app)/error.tsx` (signed-in routes,
  keeps the navigation usable), `app/(public)/error.tsx` (the sign-in
  flow, recovery leads to `/login`) and `app/global-error.tsx` (a failure
  of the root layout; styled inline). Each shows Next.js's `error.digest`
  as an "Error code".
