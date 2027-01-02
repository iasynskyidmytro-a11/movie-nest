# Architecture decisions

The decisions that shape the system, with the reason for each and what
follows from it. A structural change that goes against one of them is a
new decision, to be made first. How the pieces fit together:
`docs/project-context/PROJECT_OVERVIEW.md`.

---

## Shared catalog model

**Decision.** `MediaItem`, `Person`, `PersonCredit`, `MovieCollection`
and the ranking snapshots are shared by all users. Per-user state lives
only in user-owned tables: `UserMedia`, and `UserMovieCollection` for a
per-user franchise poster.

**Why.** No metadata is duplicated per user, TMDb is asked once per
title, and what one user's action fetched serves everybody.

**Implications.** A catalog row never carries a per-user field. Rules
and write authority: `docs/project-context/DATABASE.md`.

## Service-layer ingestion authority

**Decision.** `MediaItem` rows are created only by
`lib/media-item-service.ts`; `Person` and `PersonCredit` rows only by
`lib/person-cache.ts` and the people sync of the media service.

**Why.** One writer keeps the cache consistent, prevents duplicate
catalog rows and keeps enrichment in one place.

**Implications.** API routes, pages and components never construct or
update a catalog row.

## Composite identity for MediaItem

**Decision.** A title is `(tmdbId, mediaType)`.

**Why.** TMDb uses the same numeric ids for movies and for series.

**Implications.** Every query names `mediaType`; nothing is keyed by
`tmdbId` alone.

## Synthetic library ids on the wire

**Decision.** The client sees and sends library ids of the form
`tmdb-{mediaType}-{tmdbId}` (`lib/library-id.ts`), not the id of the
`UserMedia` row.

**Why.**

- Stable and readable in the browser's tools.
- It carries the composite identity, so a movie and a series cannot be
  confused.
- It survives a delete and a re-add of the row: the client's identity of
  a title stays the same.

**Implications.** Every route that takes ids from the client translates
them to rows before any database filter; a forgotten translation matches
nothing and the route silently does nothing. The bulk routes join all the
ids with the titles in the statement that makes the change
(`API_FLOW.md`, "Bulk operations") - one predicate per id is planned badly
by PostgreSQL.

## Opening a title is not adding it

**Decision.** Opening a title may create its `MediaItem`; it never
creates a `UserMedia` row. Only the library routes create `UserMedia`.

**Why.** Browsing the catalog and changing one's library are different
acts: a library must not change because something was looked at, and the
catalog should still fill up from what is looked at.

**Implications.** `GET /api/media/[mediaType]/[tmdbId]` may create a
catalog row; `POST /api/movies` and the folder import create library
rows.

## TMDb cache lifecycle

**Decision.** What is read from TMDb is stored, and each kind of data is
refreshed by a rule of its own:

- the core fields of a title - only by the refresh scripts, never by a
  read;
- the pieces that only some titles ever need - posters, frames,
  recommendations, "where to watch", a franchise, a person - when they
  are read and past their time limit;
- a title, person or franchise that TMDb has removed is marked, never
  deleted, and comes back when TMDb has it again.

**Why.**

- A read of the library must not depend on TMDb or wait for it: the
  core fields are what every list shows.
- The pieces are opened for a small part of the catalog only, so
  fetching them for every title would spend the TMDb budget on data
  nobody looks at; and "where to watch" changes weekly, so a backfill
  would be stale before it is used.
- TMDb's terms forbid keeping their data for more than six months, so
  every stored field needs a way to be refreshed within that time.
- A hard delete would cascade into users' libraries.
- Asking TMDb's `/changes` for what changed is the refresh TMDb's own
  staff recommended for this use. It names only what TMDb touched
  lately, so a second, rare sweep over the rows it did not name is
  needed as well.

**Implications.** A route does not fetch from TMDb what the database
already holds within its time limit. TMDb's terms for the API itself:
non-commercial use is free as long as the attribution requirements are
met, and commercial use requires a licence agreed with TMDb
(https://developer.themoviedb.org/docs/faq). Movie Nest is
non-commercial and shows the attribution. The limits and their owners:
`DATABASE.md`, "Cache TTL policy".

## TMDb client: retries, time limits and one concurrency cap

**Decision.** Every TMDb request goes through `lib/tmdb.ts`, which
retries a refused or failed request with a growing, jittered wait and
lets only a few requests be in flight at once in the whole process
(`TMDB_MAX_CONCURRENCY`, default 4). One HTTP attempt may take 10 s, its
body included. One call of the client - the wait for a slot, every
attempt and the pauses between them - may take 15 s on the site and 60 s
in a maintenance script, which says so by `runTmdbInBackground`. Next.js
does not cache the answers of TMDb.

**Why.**

- All users share one TMDb budget. Without a cap a few people searching
  at once, or a folder import beside any other activity, run into
  TMDb's refusals, and those surface as errors.
- The jitter keeps requests that were refused together from waking at
  the same instant and saturating TMDb again.
- More API keys are not the way to more throughput: TMDb limits by the
  source address, and spreading one application over many keys breaks
  its terms.
- TMDb normally answers within a fraction of a second, so 10 s of
  silence is a failure and not slowness. 15 s leave room for a second
  attempt after one that hung. A script puts whole batches into the queue
  and nobody waits for it: with 15 s the end of a batch would fail in the
  queue.
- What the site does in the background - a person or a franchise
  refreshed on the side - keeps the 15 s. It shares the slots with the
  people who wait: with a longer limit a few hanging requests of its own
  would let theirs run out of time in the queue.
- The limit follows the async context and is not a parameter, because the
  calls are made deep inside the services. Without the mark the short
  limit holds, so a forgotten one never makes a person wait for a minute.
- `Retry-After`, in seconds or as a date, is never shortened: a request
  sent earlier is refused again. A pause that does not fit into the time
  left is not begun, and the caller gets the refusal at once.
- The data cache of Next.js renews an old entry in the background without
  the abort signal and past the queue: such a request has no limit and no
  slot. Little is lost without it: the images are stored in the catalog.

**Implications.** No code calls TMDb around this module, and none retries
around it: that would multiply the limit. Out of time is
`TmdbTimeoutError`, which has no status and never means "deleted at
TMDb". The limit is that of one call: an operation made of several can
take several times as long. That a request out of time is really closed
is the work of Node's own `fetch`; after an update of Node.js
`__tests__/infrastructure/tmdb-connections.test.ts` shows whether it still
does so. The cap is per process (see "Single-process runtime
assumption"). Demand is lowered by asking the database first, not by
raising the cap.

## Asking TMDb is limited per account

**Decision.** A request that is about to ask TMDb takes a place in one of two
counters of the account, 20 and 40 in 10 seconds, through the request limiter
that is there already (`lib/tmdb-request-limit.ts`). What is counted where, and
what a refusal answers: `API_FLOW.md`, "Asking TMDb".

**Why.**

- The few slots for TMDb are shared by everybody. Without a limit one account
  could fill the queue, and the requests of the others would run out of their
  15 s in it.
- Two counters: the details load backdrops, "where to watch" and the franchise
  by themselves, title after title. With one counter, moving through a list would
  block the search and the adding of a title.
- The database is asked first and only a miss is counted, so what is stored opens
  at any speed.
- The numbers: a place costs three calls at most. Where two windows meet, one
  account comes to 260 calls, its recommendations included, and the queue lets
  about 20 to 28 a second through: 9 to 13 s, less than the 15 s of a call. This is
  worked out, not measured.

**Implications.**

- The client keeps below the limit by itself: the details ask for one title a
  second at most (`FEATURES.md`, "Title details").
- Whatever sends a request for every title of a group does not fit into 20 places:
  the closed "Add all missing" of a franchise needs an answer to that before it
  is opened again.

## Database-first search with a trigram index

**Decision.** `/api/search` asks the local catalog first, through a
`pg_trgm` index with `unaccent`, and goes to TMDb only when the catalog
has too few hits.

**Why.**

- Search is the most frequent action and the one that would otherwise
  cost a TMDb request for every query.
- Trigram matching over full-text search: titles are typed partially
  and with mistakes, and full-text search matches whole word stems
  only. Stemming, its strength, adds little for titles.
- `unaccent` makes the match independent of diacritics inside the
  index, so it stays fast on the whole catalog.

**Implications.** The database needs the `pg_trgm` and `unaccent`
extensions (`DATABASE.md`). Every catalog row is searchable as soon as
it exists; there is no separate search store to keep in step. If TMDb
fails, the search answers with the local hits, marked as incomplete, and
with an error when there are none.

## Ranking snapshots

**Decision.** Top Rated and Top Grossing by year (movies) and Top Rated by
decade (series) are materialized in `TopMovieRanking` and rebuilt only by offline
scripts. Requests read the snapshot. Everything else is computed from `MediaItem`
on request: the all-time tops, and Most Voted, Top Profit and Top ROI of any
period.

**Why.**

- A request does not wait for TMDb, and a TMDb outage does not take the
  Top page down.
- The titles of a top are the same on every request until the next
  rebuild; TMDb's own lists shift from day to day.
- The TMDb requests of a rebuild happen in a window we choose.
- An all-time top is one global order with nothing to key a snapshot
  by; materializing it would copy `MediaItem` without making it more
  stable.
- Most Voted, Top Profit and Top ROI follow from numbers that the catalog holds
  for each title, and one query over it takes some tens of milliseconds. TMDb can
  sort by neither of the last two, so their snapshot could only be built from the
  catalog itself. Stored in the same table they would also give points in the
  people leaderboard, which counts every row.

**Implications.**

- Request handlers never write `TopMovieRanking`.
- A top that is computed from `MediaItem` is complete only when the catalog holds
  its titles. A script loads them (`DATABASE.md`, "The titles that the tops
  need"); nothing on the page shows that one is missing.
- No request asks TMDb for a top. A year without a snapshot is an empty list,
  and logged: a new or a future year has none until it is built. A decade
  without a snapshot is `404` - a gap in the backfill, not something to
  cover up.
- The table stores the titles of a top and their places; the display fields come from a join
  with `MediaItem` on `(tmdbId, mediaType)`, a soft reference with no
  foreign key. The builder ingests every title before it writes a place.

## A list of TMDb names candidates for a top, not its members

**Decision.** What an outside API lists for a top is a candidate. Before a title is
put into the catalog for the sake of a top, and before the top is published, the title
is checked against every criterion approved for that top (`FEATURES.md` § 7). Each
rebuild checks all candidates alike, those of the previous snapshot among them. A title
that meets the criteria no more leaves the top and stays in the catalog.

**Why.**

- The order of a list is not a filter. TMDb fills a list by revenue with films that
  have none when a year has too few others, and with films that are not released
  yet, whose revenue somebody has made up.
- A title that is stored before it is checked stays: it takes part in every refresh of
  the catalog, with its people, although no page needs it.
- The data of TMDb is entered by its users and changes. What was true at the last
  build says nothing about the next one.

**Implications.**

- A criterion that the list does not carry is read from the details of the title, before
  the title is stored.
- "No candidate belongs here" and "no answer" are two things: after the first the top is
  empty, after the second the previous one stays.
- This holds for everything that builds a top or loads titles for one, also when it is
  started by a schedule: such a job calls `buildYearSnapshot` and has no way of its own.
- Nothing is removed from the catalog by a top. A title can be in a library, in another
  top or in a franchise.

## A rating top goes by TMDb's rating as it stands

**Decision.** The tops by rating are sorted by TMDb's rating, then by the votes.
A vote floor decides who enters. Nothing else changes a place: no weighting by
votes, no comparison with the era of a film, no waiting time for a new one. The
rule with its numbers: `FEATURES.md` § 7.

**Why.**

- **A list has to explain itself.** Under a weighted score a title with 9.0
  stands below one with 8.1, next to both numbers, and no name of the list
  cures that. The score shown as a number of its own gives a second rating to
  explain, and one title has another score in every list.
- **The floor does most of what the weighting was for.** A weighting guards
  against a high rating from a few enthusiastic votes. A floor that follows the
  year keeps such a title out of the years that have many well-known ones, in a
  way that one sentence can tell.

**Implications.**

- A new film with enough votes may enter high and sink as its rating settles.
  That is accepted.
- **The floor of a year or a decade is checked when its top is built, the order is
  worked out at every read.** A refresh of the catalogue changes a rating and the
  votes after a snapshot was built, and a stored order would disagree with the
  numbers beside it. The floor only chooses the members. A check of it at every read
  would repeat the rule in each query and read the votes of all the years for one
  list. The price is that a title whose votes have fallen since stays until the next
  rebuild, and that after a change of the rule the old members stay until then.
- **The same order exists twice**: in `RATING_ORDER` for the lists and in the SQL of
  `TOP_PLACES` for the people leaderboard. They change together;
  `rankings-postgres.test.ts` holds them to each other.

## Series tops reuse `TopMovieRanking`, by decade

**Decision.** Series tops live in the same table as movie tops, told
apart by `mediaType`, and are grouped by **decade**: for a series row
`year` holds the first year of the decade.

**Why.**

- A second table would duplicate the schema, the builder and every
  reader.
- A long-running series belongs to one premiere year only, so tops by
  year would show it once and leave the following years without it.
  Decades are how series are thought of ("80s sitcoms"), and a few
  decades are easier to move through than sixty years.
- One TMDb query covers a decade.

**Implications.**

- The same number means two things (1990: a movie year and the 1990s),
  so every query and every rebuild names `mediaType` - a series rebuild
  must never wipe the movie snapshot of the same number.
- Series are ranked by rating only: TMDb has no revenue for them.
- The table's name is historical. A rename is worth doing only together
  with another migration of the table.

## A person is not hidden by TMDb's flag alone

**Decision.** TMDb's flag `adult` of a person hides them only together with a
second condition: no ordinary work of theirs is known. A title is hidden by its
mark alone. What is hidden stays in the database.

**Why.**

- **The flag says what somebody has also worked in.** TMDb sets it for actors
  and directors of ordinary films too. By the flag alone they would vanish from
  the search, and their films would name people who cannot be opened.
- **For a title there is nothing to weigh**: the mark describes the title itself.
- **TMDb corrects its marks in both directions.** A deletion could not be taken
  back, and a title would take the rows of users with it.

**Implications.**

- Who is visible depends on the works, so it is worked out on every read from the
  stored filmography, not stored beside the flag. A flagged person whose
  filmography was never loaded counts as one without an ordinary work, which is why
  the import leaves it to be loaded and a stale one is refreshed before the answer.
- TMDb's own filter of the people search (`include_adult=false`) goes by the flag
  alone. So TMDb is asked for everybody there, and the app filters.
- About a work the row of its title decides, and the mark in the filmography only
  for a title that is not in the catalogue: the title is the row that is refreshed.

The rule in full: `DATABASE.md`, "Adult content".

## Sessions: a JWT cookie with a server-side registry

**Decision.** The session cookie is a NextAuth JWT, and every sign-in
also has a row in `UserSession`. The registry decides: every read of the
session asks it, so a session can be ended on the server, expires 30
days after the sign-in and after 14 days without activity.

**Why.**

- A JWT alone stays valid until it expires: a stolen cookie, a lost
  device or "sign out everywhere" could not be acted on.
- NextAuth's own database sessions are not an option: they do not work
  with the Credentials provider behind the emailed code.
- A registry of our own keeps one small table and one module
  (`lib/auth/sessions.ts`) instead of a second session system.

**Implications.**

- `getSessionUserId()` / `requireUserId()` is the only way to learn who
  is signed in. The proxy only decodes the cookie: it decides
  redirects, never access to data.
- A registry that cannot be asked is not a sign-out: the request is
  answered "temporarily unavailable" and the cookie stays.
- The flow: `docs/authentication-explained.md`.

## Layout groups for public and protected pages

**Decision.** `app/(public)/` holds the pages for everybody,
`app/(app)/` the signed-in part. The layout of `(app)` checks the
session and draws the header and footer; every page under it checks the
session again through `requireUserId()`.

**Why.**

- Where a page lies decides its protection and its chrome. A list of
  protected paths kept by hand had to be remembered for every new page.
- Layout groups add no segment to the address, so no link changed.
- The second check is not redundant: a layout is not rendered again on
  a navigation inside the app, so a page reached that way would
  otherwise be served to a session that has ended since.

**Implications.** A new protected page is a `page.tsx` under
`app/(app)/` that calls `requireUserId()` first. The proxy stays the
perimeter for requests without a cookie.

## The pages after sign-in are made for a desktop

**Decision.** The signed-in part adapts to windows from 1280 CSS pixels wide
up to 4K. Below that it keeps the layout of 1280, but for the Guide and People
(below): a narrower window scrolls sideways, a phone shows the whole width scaled
down. The pages before sign-in adapt to every width.

**Why.**

- The library is a list with a pane beside it, and a wall of ten tiles: they
  need the width. A layout of their own for tablets and phones is work for
  after the first release.
- 1280 is what a 1920x1080 laptop has at a scale of 150%.
- Most of the narrow layouts stay in the classes of the components, where the
  shell switches them off, for the adaptation that comes later.

**Implications.**

- `components/app-shell.tsx` holds the width, `styles/theme.css` makes `sm:` to
  `xl:` apply inside the shell in every window, and the `viewport` of
  `app/(app)/layout.tsx` tells a phone the width. The three go together.
- The Guide and People still change below 1280, on a page that stays 1280 wide:
  their own breakpoints are written out in px and go by the window. In the Guide
  the steps stand in one column below 900 and the line of sections becomes a list
  that opens below 1100; in People the blocks of the Information tab stand under
  each other below 1200.
- A layout for narrow screens takes more than undoing those three. Three places
  have the desktop form alone and need a narrow one again: the two columns of
  `.list-and-details` (`app/globals.css`); the frames of #3 and #4 in the Top 10
  (`components/top-movies/top-movies-mosaic.tsx`), whose tiles are as tall as a
  poster on a narrow page; the raised poster column (`components/media-details.tsx`,
  `components/dashboard-skeleton.tsx`), which is right only beside the text.
- Dialogs, menus and messages stand outside the shell and go by the window, so
  that they are whole in a narrow one. The same class in a component that is
  shown in both places can mean two things.
- Low windows have the compact mode (`app/globals.css`), which goes by the
  height alone.

## The pages before sign-in: one layout, no database

**Decision.** The home page and the sign-in page stand in one layout,
`app/(public)/(entry)/`, which holds the sky and the wall of posters. A page gives
the first screen its text or its form; the parallel route `@below` gives
what follows under it. Both are rendered on request. Where TMDB keeps
their images stands in the environment variable `LANDING_IMAGES`.

**Why.**

- The router keeps a layout on a navigation and makes a page anew. With
  a wall in each page the posters would jump back to the start of their
  drift and load again on the way to the form.
- The lower sections of the home page belong under the wall and not on
  the sign-in page. Without `@below` they would have to stay there
  hidden, with their text, their pictures and their links.
- A static page is kept by the browser for minutes. A click on "Sign in"
  by a visitor who has signed in meanwhile in another tab would not reach
  `proxy.ts`, which sends them to their library.
- Which images these are changes only when the owner chooses others. Read
  from the catalogue, a decoration made the first page of every visitor
  depend on the database: after a start without it there were no posters,
  and one that did not answer held the page up.
- The paths do not stand in the code: TMDB allows its data to be kept for
  six months, and the history of a public repository keeps it for good.

**Implications.**

- No check of the session belongs in this layout: it is not rendered
  again on the way between the two pages.
- The variable is renewed by hand (`docs/project-context/FEATURES.md`,
  "The images of the home page and the sign-in page").
- The sky and the wall go by the height of the text of the home page also
  where that text is not: `styles/landing.css` counts it (`--landing-text`),
  and it is corrected when the text changes. No test compares the two: after such
  a change both pages are looked at in a narrow, an upright and a wide window.

## Single-process runtime assumption

**Decision.** The app runs as **one long-lived Node process**, and
several mechanisms depend on that. They share in-process memory and are
NOT safe across multiple instances or a serverless fan-out:

- the process-wide TMDb concurrency cap (`lib/tmdb.ts`);
- the map that collapses concurrent refreshes of one person into one
  fetch (`lib/person-cache.ts`);
- the in-memory caches: the people leaderboard, trending;
- whose turn it is to read the list of a library (`lib/library-list.ts`): the
  memory it saves is that of one process, so each instance has queues of its own;
- which lines of the log are repetitions, and the time spent on source maps
  (`lib/monitoring/repetitions.ts`, `lib/source-position.ts`): each instance
  counts its own. The counters and the incidents of the monitoring are not part
  of this, they are made for several writers;
- the notices of the monitoring (`lib/monitoring/notices.ts`): how PostgreSQL,
  TMDb and the mail are, what was told of them last, since when Telegram takes
  nothing, and which incidents are still to be marked as told. Two instances tell
  the owner the same thing twice, so before a second one that stays, one of them
  has to take the right to send.

**Why.** The TMDb budget is shared by everything the process does, and
one semaphore is the simplest correct throttle. Sharing a fetch and
caching in memory only help when the callers share a heap.

**Implications.**

- **Scaling out is not free.** A second instance silently weakens the
  TMDb throttle and the sharing of fetches. Before it, these move to a
  shared backend, or per-instance budgets are accepted.
- Any new process-global state - a counter, a cache, a lock - inherits
  the constraint and is added to the list above.
- The request limiter is NOT part of this: its counters are shared (the
  next decision).

## Request limits are counted in PostgreSQL

**Decision.** The counters of the request limiter live in the
application's own PostgreSQL: table `RateLimitCounter`,
`lib/rate-limit-postgres.ts`. Production accepts no other store. Redis
is not used.

**Why.**

- PostgreSQL is already there, and the expected load on sign-in is
  small.
- No second service to run, secure, update and pay for.
- No new point of failure: sign-in by email, the session registry and
  account deletion need PostgreSQL anyway. With a separate store and
  the rule "a limit that cannot be checked refuses the request", an
  outage of that store alone would switch sign-in by email off.
- One atomic statement per decision counts exactly across instances,
  with the database's clock as the one source of time.

**Implications.**

- The limiter shares the database and its connection pool with
  everything else: a flood on the limited routes is load on the
  database the sessions need. A refusal of a closed key is one index
  lookup; a new key is one insert.
- If PostgreSQL is gone, sessions cannot be checked either - the
  limiter adds no outage of its own, and hides none.
- The table grows with the number of different keys, so the caller's
  address must be trustworthy (the next decision).
- The table must exist before the code starts wherever the PostgreSQL
  store is selected.
- Do not bring Redis back for this without a new decision.

## One limit on emails for the whole site

**Decision.** Every email takes a place in one counter of the request
limiter before it is sent (`lib/mail-budget.ts`). The limit is
`MAIL_DAILY_LIMIT` in 24 hours, and production does not start to serve
without it; `0` stops all mail. All kinds of email share the counter.

**Why.**

- The mail provider's quota belongs to the site, not to an address, and a
  provider that finds it exceeded can stop all mail for a day.
- The limiter already counts exactly across instances and gives a place
  back safely. A second mechanism, or a store of its own, would add nothing.
- No default in production: the number follows the provider, and a guess
  would be either too high to protect or too low to sign in with.

**Implications.**

- The number is at most `(daily quota - reserve) / 2`. Half, because a
  window starts with its first email, so two of them can meet inside one day
  of the provider. The reserve is for what the counter does not see: a place
  is taken shortly before its email leaves, and other mail of the same mail
  account is not counted. This keeps a distance from the quota and does not
  guarantee it.
- With the limit used up, or its store silent, there is no sign-in by code
  and no new deletion link. A code or link already sent still works, a
  deletion already confirmed goes through without its notice, and Google
  sign-in works where the address needs no code.

## Statements of the web app have a time limit

**Decision.** PostgreSQL cancels a statement of the web app that runs longer
than 8 seconds, its wait for a lock included (`statement_timeout`). The limit
travels in the `options` of the address the app's client connects with
(`lib/prisma.ts`, `lib/create-prisma-client.ts`), and only in the process that
`server.js` has started. Migrations, backups and scripts have no limit, also
the scripts that use the app's client. There is no `socket_timeout` and no
time limit of our own around the calls of Prisma.

The monitoring has a client of its own with shorter limits: 2 seconds for a statement
and 1 second for its wait for a lock (`lib/monitoring/start.ts`).

**Why the server cancels.** Its answer is true. The statement has ended, its
transaction is rolled back as a whole, the connection can be used again, and
the same action can simply be repeated.

**Why not `socket_timeout` of Prisma** (tried on 6.8.2):

- It does not cover the preparation of a statement or the reading of rows.
- When it runs out on `BEGIN`, the connection goes back to the pool as a good
  one. The database then opens the transaction after all, and the next request
  writes into it: the app reports success, no other connection sees the row,
  and it is lost when the connection closes.

**Why no time limit in the app** (a race around a call, a Prisma extension).
It ends the wait and not the statement, and Prisma 6 cannot cancel one:

- A write reported as failed was stored later: a single one, a list of
  operations, and an interactive transaction that was waiting for its `COMMIT`.
- A second try with another value was overwritten by the first one arriving
  late.
- An import that would have sat a pause of the database out reported titles as
  failed.
- Connections do not become free any sooner.

The session registry and the request limiter do have such limits, 3 and 2
seconds: what they write does no harm when it arrives late
(`lib/auth/sessions.ts`, `lib/rate-limit-postgres.ts`). So does the monitoring, 3 seconds
for a query and 6 for its one transaction, for a database that does not answer at all: a
repeated or late write of its changes nothing (`lib/monitoring/collector.ts`). The list of
a library has one as well (the next decision).

The health check (`app/api/health/route.ts`) answers after 2 seconds and writes
nothing. It is asked again and again, also during an outage, so it keeps its one
query until that has ended and sends no second one beside it. Tried on Prisma
6.8.2: a connection that is never answered fails after 5 seconds and a wait for a
free one after 10, but a query sent into a connection that then goes silent has
no limit of its own. The health check says `503` at least until that connection
breaks or the process is restarted, also when other connections work again.

**Why 8 seconds.** More than the 5 s of an interactive transaction, less than
the 10 s a query waits for a free connection, and well above the slowest
statement of the app, measured one at a time on a large made-up library.

**Implications.**

- The limit is one of a statement. A transaction, a request or an import can
  take longer than 8 seconds.
- It counts on a server that works. A database that has stopped answering, or
  a network that has gone silent, is not covered: a query already sent waits.
- The value depends on the machine and is measured again on the one that is to
  serve the app.
- An `options` that the address has itself comes later and wins.
- A pooler in front of the database has to accept `options`. With one that
  refuses them the app cannot connect, and no setting leaves them out: the code
  has to change. The limit then belongs in the pooler or on a database role that
  only the web app uses, as migrations and scripts under the same role would get
  it too.
- While blocked statements hold every connection, a request with a session is
  refused after 3 s by the check of the session, not after 8.

## The list of a library is read in parts, one list at a time

**Decision.** `/nest` and `/wishlist` take their list from one function
(`lib/library-list.ts`). It reads 1,000 rows at a time, each part going on after
the last row of the part before, by `createdAt` and `id`. All the parts are one
`RepeatableRead` transaction. Of all the lists that are asked for, of both pages
and of everybody, one is read at a time. Each person has a queue of their own in
front of the common one, so at most one read of a person waits there, and it is
removed from memory when nobody waits in it.

**Why.** The page needs the whole list: its filters, its search and "Select all"
work on all of it. Most of the memory of such a page is the read, and most of that
is taken by the engine of Prisma, outside the JavaScript heap, where no setting of
Node limits it. Measured on a production build with 512 MB and half a processor, a
library of about 16,000 titles and ten pages at once: one query for each page ended the
process; the parts and the turns together take less than 300 MB. The parts alone
do not do it, ten of them at once took more than 600 MB.

**Why `createdAt` and `id`.** The first is written once, with the row, so a title
does not change its place while the list is read. It is not unique: an import
writes many rows at one moment. `id` is, so no row is read twice or passed over.

**Why one transaction.** A bulk move saved between two parts would otherwise leave
a list that never existed: the first thousand titles still in Nest, the others
gone.

**Implications.**

- The turn ends with the read. What the page makes of the list afterwards is not
  counted.
- A list has 30 seconds from its turn, and then the page fails and the next one is
  read. The limit is one of our own around the call: on a connection that has gone
  silent between two parts, the time limit of Prisma for a transaction does not end
  the wait (tried on 6.8.2).
- The limit does not stop what runs in PostgreSQL. What a read leaves behind ends by
  itself: its transaction has 20 seconds, and each statement the 8 of the decision
  above. Tried with a slow database, one old statement ran beside the next read and
  was gone within seconds.
- A page or a route that reads a whole library takes its list from this function
  or has PostgreSQL do the work in one statement, as the bulk changes do.

## The app runs behind its own HTTP server

**Decision.** Movie Nest is started through `server.js`, a Next.js
custom server: `npm run dev` is `node server.js --dev`, `npm start` is
`node server.js`. The file owns the HTTP server and writes the address
of each connection onto the request before Next.js sees it. Whose word
about a client's address is believed beyond that is a setting with
three values (`CLIENT_IP_TRUST`: `none`, `proxy-address`,
`entry-secret`), read in one module, `lib/client-ip.ts`.

**Why.**

- Code inside Next.js sees only headers, and every header can be sent
  by the client. The address of the connection is the one fact a client
  cannot choose, and only the owner of the HTTP server has it.
- A custom server is the supported way to get there. Ruled out:
  patching the internals of Node.js or Next.js, and Node's experimental
  diagnostics channel.
- No new infrastructure service: the same process, one more file.
- One command for development and production, so that what is tried
  locally is what runs.
- Trust is declared, never guessed. A private address range is not a
  trust boundary on a platform whose private network other services
  share. Where the entry point cannot be recognised by its address it
  proves itself with a secret, and a request without the secret gets
  no address - not a fallback to the connection's.

**Implications.**

- `next start` is not a way to run production: such a server serves
  nothing. `next dev` works except for what is limited per address.
- `output: "standalone"` is ruled out - Next.js cannot combine it with
  a custom server. A deployment ships `node_modules` and runs `node
  server.js`.
- `server.js` stays small and on public APIs; a test reads it to keep
  it so.
- A request whose address cannot be established is refused where a
  limit counts per address, and nowhere else. Sessions and Google
  sign-in do not depend on the address.
- The address is used for the limits only: never logged, stored or
  attached to a session.
- `request.url` is still the server's own address; public links come
  from `appBaseUrl()`, and redirects inside the site are relative.

## The log has the kind of an error, not its text

**Decision.** The app writes down what kind an error was, what that means, the
query that failed and the places in our own source that the error came through.
In development alone its lines hold the text of an error, its other fields and
its stack; the one exception is a `SettingError`, whose text is written for the
log. This is a small module of our own, `lib/log-error.ts`, and the decision is
about what the app writes itself: a message that Next.js or a library prints on
its own does not pass through it. The build of the server stays minified. What a
line holds, how it is made and where its limits are: `docs/MONITORING.md`.

**Why.**

- The text of an error is written by others around our data. Prisma puts the
  address of the database or the values of a query into it, a mail server the
  address of the recipient, the parser of JSON a piece of the answer.
- A list of what may be printed also holds for an error nobody has thought of.
  A list of what has to be hidden would have to know it beforehand.

**Why not a logging library** (such as `pino`). It formats lines, sets levels
and hides fields that are named in advance. What is confidential here stands in
the middle of a free text and has no name to hide it by. The part that decides
what may be printed would be our own with a library as well, and the library one
more dependency beside it. The module is small, and its callers know one
function, `logError`: a library that is needed for another reason, such as
sending the log elsewhere, can be put behind it.

**Why not `node --enable-source-maps`.** It changes the stack of every error of
the process, and keeps the maps in memory. Here a map is read when the place is
needed, within a limit of time, and only the place that was found is kept.

**What an update of Next.js or Prisma has to check.** Five things rest on how
the installed version behaves, and its documentation does not fix them:

- which request Next.js takes for a call of a Server Action:
  `isServerActionCall` in `server.js` repeats its rule;
- which errors of a request Next.js still prints itself with `quiet`, and which
  it gives to `onRequestError` in `instrumentation.ts`;
- the words by which a failed connection and a state of PostgreSQL are
  recognised in an error of Prisma without a code. With other words the line
  loses the code; the text does not get into it;
- the words by which Prisma names the failed query, "Invalid
  `prisma.user.findMany()` invocation": without them the line loses the query;
- the source maps of the server's files: each beside its file as `<file>.map`,
  with paths that begin at that file. Without them a place is one in `.next/`.

The tests run the real client of Prisma against a database that is not there.
None reads what a production build of Next.js prints when its requests fail. So
after an update of either the log is looked through by hand: `npm run build`,
then `npm start` with a throwaway database and made-up secrets. Let a route, a
page, a query and the connection to the database fail, let TMDb refuse and
answer with something unreadable, call a Server Action, and start with a wrong
setting. The lines have to name the files and the lines of the source. Ask
`/_next/image` for a made-up address as well: it has to answer
`404`. Neither stream may show one of the secrets, a value of a request, an
address, a stack or a path of the server outside `.next/`.

**Implications.**

- The log can tell less apart: an unknown class is "Error", and an answer of
  TMDb that cannot be read is named without the reason. The rest is found by
  repeating the failure in development (`DEBUGGING_GUIDE.md`, "The log does not
  have the text of an error").
- The rules for a new line: `INVARIANTS_AND_GOTCHAS.md`, "Runtime assumptions".

## Errors and counters are kept in PostgreSQL

**Decision.** The app counts what happens to it and stores the errors of its own
code in two tables of its own database, `MonitoringCounter` and `Incident`. The code
is ours, `lib/monitoring/`; the rest of the app knows `lib/monitoring.ts` alone. It
is read with one command. How it works and where its limits are: `docs/MONITORING.md`.

**Why not a ready service or library.** An error service with its SDK (such as
Sentry) collects requests, texts of errors and stacks by itself. Those hold our data,
so the part that decides what may leave the app would be ours all the same, and a
second party would get what is left. Its open-source forms, and Prometheus with
Grafana, are services to run, secure and pay for beside an app that is one process.
A metrics library (`prom-client`, OpenTelemetry) counts in memory and needs something
that collects and stores. PostgreSQL is there already.

**What is ours, and what is left to PostgreSQL.** Ours: which words may be stored, what
belongs together, how much is kept in memory, when it is written. PostgreSQL's: the
truth about several processes. Its clock decides about limits and ages, a lock of
its own (`pg_advisory_xact_lock`) lets one process after the other create incidents,
and a larger value wins where two writes meet.

**How a mistake in it is kept from the app.** A call from a request only changes memory.
`lib/monitoring.ts`, and `server.js` for its own calls, catch whatever the monitoring throws:
the request goes on as if there were none, and the line of the log is written. The writing
has a client with one connection of its own, a time limit on every statement and a fixed
number of them in a minute, and as many once more for the last write of a process that ends:
the pool of the app is never waited for or used up. Without the tables or the database the
app works on. Nothing of the app reads these tables.

**How it can be taken out.** Without the start in `instrumentation.ts` every call of
`lib/monitoring.ts` does nothing and every line of the log is written. The tables have no
relation to any other. A service can be put behind the same interface.

**The notices.** The app itself tells the owner, over HTTP, with `fetch`: one call to Telegram and
one to Healthchecks.io (`lib/monitoring/channels.ts`).

- *Why no library:* each is a single request. A client of the Telegram API brings a bot that
  receives messages, a queue and dependencies for it; the one thing that matters here, when and
  in which words something is told, would be ours with it too.
- *Why two services:* an app that stands still cannot say so, and a channel that is broken cannot
  tell of itself. Healthchecks.io notices the missing signal and writes a mail that does not go
  through our mail provider. So each failure, that of the provider too, has a way that does not
  depend on what has failed.
- *Why no queue:* the database already knows which incident nobody was told of, and a service is
  told of as it is now. A list of waiting messages would need a limit, an order and a way
  to throw away what is no longer true. The price: what a service did while nobody could be told
  is not told later.
- *How it is replaced:* another service for the messages is another function in `channels.ts` that
  takes a text and says whether it was taken. An update of Node.js or Next.js is tried with
  `npm run monitoring test`; what both services have to answer stands in
  `monitoring-channels.test.ts`.

**Why running totals and not increments.** The outcome of a write is sometimes not known:
the answer is lost, or the statement arrives late. An increment that is sent again would
count twice; a total that is sent again changes nothing. The price is that what an hour
brought has to be worked out from two rows, and that the last old row of a counter cannot be
deleted while its process runs.

**Implications.**

- The migration comes first where the monitoring is wanted, but the code does not need it to
  serve.
- A counter gets its name in `lib/monitoring/counter-names.ts`. A name that is changed
  begins a new counter; the old one stays readable under its old name until it is deleted.
- The operation of an incident is fixed words. A new `logError` whose words hold a value
  needs the third argument; a test asks for it.
- The numbers of the two locks in `lib/monitoring/store.ts` never change: two versions
  that run at once have to see each other.

## Hosting: Railway over Vercel

**Decision.** Railway - a long-lived container - is the planned
production platform, chosen over serverless functions (Vercel). No
production deployment exists yet.

**Why.**

- **Long-running work exceeds serverless time limits.** A folder import
  on a cold catalog and a refresh sweep over the whole catalog run for
  minutes to tens of minutes; a persistent process has no per-request
  hard stop.
- **Scheduled jobs on the same platform**, with the same environment as
  the web service, for the catalog refresh and the ranking snapshots.
- **The single-process assumption** needs one shared heap, which one
  container provides and a serverless fan-out does not.

**Implications.**

- The platform has no edge cache built in, and none is part of the
  architecture: every answer comes from the app.
- Scaling out conflicts with the single-process assumption: scale up
  first, or move the throttling to a shared backend.
- No scheduled job is wired yet; setting them up is part of going live.
- The health check of the platform (`GET /api/health`) does not end with the
  deployment: by Railway's documentation it goes on, and an instance that fails
  it can be restarted; services in the Serverless mode are the exception. Not
  tried yet. An outage of PostgreSQL fails it on every instance, and a restart of
  the app does not bring the database back. So the restart policy and the maximum
  number of restarts are chosen with that in mind when the hosting is set up.

## Account deletion is final

**Decision.** Deleting an account is a hard delete with no recovery
period: the account row goes, and the library, the Google link and
every session go with it. No "soft delete" is planned.

**Why.**

- **As little personal data as possible is kept.** When a person asks
  for their account to be deleted, it is deleted - not kept for a
  recovery period.
- **No additional state of an account.** A recovery period would add an
  account that is neither alive nor gone, which every way of signing in
  has to refuse.
- **No recovery mechanism and no background cleanup**: no restore link
  that stays valid for weeks, no scheduled job that completes a
  deletion and has to be watched.
- **Less to secure.** Each of those is one more thing that can be
  attacked or can fail.

**Implications.**

- The person is told before the deletion and after it that it cannot be
  undone: on the confirmation page, in the notice email when it is sent,
  in the Privacy Policy and the Terms.
- Deletion is deliberately hard to do by accident: it is confirmed
  through an emailed link and then a button (`FEATURES.md` § 10).
- The only way back is a database backup, and a restore brings back
  everything else of that moment as well.

## TypeScript 6, not 7 yet

**Decision.** The project uses TypeScript 6, pinned to an exact version.
TypeScript 7, the native compiler, is adopted once typescript-eslint
supports it in a stable release.

**Why.**

- **Typed lint needs the compiler API of TypeScript 6.** The rules about
  promises and about `any` (`eslint.config.mjs`) read types through
  typescript-eslint, which accepts TypeScript below 6.1. The API of
  TypeScript 7 is a different one, and typescript-eslint reaches it only
  through an experimental backend.
- **Two compilers side by side** - 6 for lint, 7 for the type check -
  could disagree about the same code.
- **Lint is the only obstacle.** `next build` runs the project's own
  `tsc` and accepts TypeScript 7; Vitest, tsx and Knip do not use the
  compiler.

**Implications.**

- The move waits for two things: a stable typescript-eslint whose
  supported range includes TypeScript 7 without the experimental
  backend, and a version of `eslint-config-next` that allows it.
- No option that TypeScript 6 deprecates, and no `ignoreDeprecations`:
  TypeScript 7 refuses them.
- `target` in `tsconfig.json` stays below `ES2022`. The compiler emits
  nothing, but the tools that compile the application code for the tests
  (Oxc, in Vitest) and for the scripts (esbuild, in tsx) read it: from
  `ES2022` on they build class fields in another way than the production
  build, which looks only at `useDefineForClassFields`.

## Tailwind CSS 4 with the look of version 3

**Decision.** The styles are built by Tailwind CSS 4, and `styles/theme.css`
pins the palette and the scales of version 3: colours in hex, line heights,
the small shadow and blur, breakpoints in px. `hover:` also answers to a tap.

**Why.**

- **The design was drawn with version 3.** Version 4 gives another colour,
  shadow or line height to the same class. The values are pinned in one place,
  so the components keep their classes.
- **A tap has to reach what hover shows.** The buttons over a poster appear on
  hover, and version 4 gives `hover:` to a mouse only.

**Implications.**

- The oldest browsers that show the app correctly are Chrome and Edge 111,
  Safari 16.4 and Firefox 128: version 4 relies on cascade layers,
  `@property` and `color-mix()`.
- A gradient names its colour space (`bg-linear-to-r/srgb`): without it
  version 4 mixes the colours in another one, and the middle looks different.
- A Tailwind class is weaker than any rule outside a cascade layer, whatever
  the selector of that rule (`app/globals.css`).

## Next.js and React features that are left out

**Decision.** Of what Next.js 16.5, React 19 and Motion 15 offer, the
features below are not used. They were weighed against the code of the
app, and a new feature is not a reason by itself.

| Left out | Why |
|---|---|
| `LazyMotion` with features loaded later | It would take about 41 KB gzip off the first JavaScript of a page (342 KB on `/nest`). When the file with the features does not arrive, everything that starts at opacity 0 stays invisible for good: the sign-in form, the rows of the list, the panel of details |
| `LazyMotion` with features loaded at once | About 5 KB less, for a change in every component that animates |
| `framer-motion/async` in place of `framer-motion` | About 15 KB less. The documentation of Motion does not name this entry, and until the code of `layout` has arrived a row that is removed makes the list jump |
| The package `motion` in place of `framer-motion` | About 14 KB less. It is a new dependency, and it loads `layout` later as well, with the same jump |
| View Transitions | They do not run on browser Back and Forward, by default clicks are lost while one plays, and framer-motion already does this work |
| `Activity` for the tabs of a person | It would keep the filters and the scroll of a hidden tab, which nobody has missed |
| `useOptimistic`, `useActionState`, `ref` as a prop | A rewrite of working, tested code that a person using the app would not notice |
| Pages without `loading.tsx` | React keeps a skeleton for about 300 ms once it is shown, but on a slow network it is what answers a click at once |
| The image optimizer, `/_next/image` (off by `images.unoptimized` in `next.config.js`) | Nothing went through it: the browser takes posters straight from TMDb's image host, the pictures of the app are prepared files, and the logo is an SVG. Switched on, the route answers without a session, and Next.js prints the address that a visitor gives it. `next/image` works without it and passes the file on as it is |
| Experimental flags (`inlineCss`, `turbopackChunking` and others) | Their gain does not pay for a build that can change with any update |

**Implications.** `motion` is imported from `framer-motion`, which loads all
of its features at once. A feature of this list is taken up again when a
measured problem asks for it, or when the reason beside it no longer holds.
