# API contracts

> **Source of truth: `app/api/*`.** This document is not a list of
> routes. It holds the conventions every route follows and the contracts
> that cannot be read from one handler alone: what a status means, who
> may keep a copy of an answer, and what the client relies on.

## Conventions

- **Every handler checks the session itself**, and every state-changing
  handler enforces the same origin (`isSameOrigin`, `403`). The proxy
  already answers `401` to an API request without a session cookie, but
  it only decodes the cookie. Both checks are verified for all routes by
  `__tests__/integration/api-auth-guard.test.ts`: a new route is picked
  up by itself, and a deliberately public route or a read-only `POST`
  has to be added to its lists, with the reason.
- **Order of the checks in a handler**: the session first (`401`), then the
  origin (`403`), then the body or the parameters (`400`). The session routes
  check the origin first. A request limit is counted before the input is
  read: a malformed request counts too. The limits on asking TMDb come last,
  after the database ("Asking TMDb"). The two routes of the folder
  import are closed and answer `404` before any of these checks
  (`BULK_IMPORT.md`). A `POST` with a `Next-Action` header or a
  `multipart/form-data` body reaches neither the proxy nor a handler:
  `server.js` answers it with `400`
  (`INVARIANTS_AND_GOTCHAS.md`, "The app has no Server Actions").
- **A JSON body is fields nobody has checked**: the handler gives it a
  type whose fields are `unknown`
  (`as { inWishList?: unknown } | null`) and checks each field it uses.
  A body that is not a JSON object is a `400` like any other wrong
  input; only the two people searches answer it like an empty query.
- **Public routes** are only NextAuth's own (`/api/auth/*`),
  `POST /api/email-signin/request` and `GET /api/health`
  (`PUBLIC_API_ROUTES` in `proxy.ts`).
- **Routes are orchestration.** They write the caller's own rows and
  never a shared catalog row; a read path asks the database first and
  calls TMDb only when a cached value is missing or past its TTL
  (`DATABASE.md`, "Write authority" and "Cache TTL policy").
- **Who the caller is** comes from the session, never from the request:
  a user id or a session id in the address or the body is not read for
  that.

## Identifiers

- **A library id is `tmdb-{mediaType}-{tmdbId}`** (`tmdb-movie-550`,
  `tmdb-tv-87108`; `buildLibraryId` / `parseLibraryId` in
  `lib/library-id.ts`). TMDb's movie and series ids overlap, so the
  media type is part of the id and is never sent as a separate field.
  Internally everything keys off `(tmdbId, mediaType)`.
- Catalog routes take the pair in the path
  (`/api/media/[mediaType]/[tmdbId]/...`); a collection id is the TMDb
  collection id, a person id the TMDb person id.
- The id of a session in the session list is only a handle for ending
  that session; it opens nothing by itself.
- `budget` and `revenue` are `BigInt` in the database and `number` in
  JSON. The `director` / `writer` / `actors` strings are joined with
  ` * `: clients split them with `splitPeopleNames`, never on a comma.

## API error contract

- All API routes return JSON.
- Authentication failure returns **401**.
- Authorization failure returns **403**.
- Validation errors return **400**.
- Missing resources return **404**. A resource of another user and one
  that does not exist get the very same answer.
- Upstream (TMDB, SMTP) failures return **502**. When TMDb fails and the
  data is stored, the stored data is answered instead ("Catalog reads").
- Rate-limited requests return **429**.
- A request whose limit could not be checked (the limiter's store did
  not answer, or - for a limit counted per network address - the
  caller's address could not be established) returns **503** - never
  429, and it is never let through unchecked. The same **503** answers a
  request for an email when the site sends no more emails for now
  (`lib/mail-budget.ts`): the caller exceeded nothing.
- A session that could not be checked returns **503** on the routes
  that must tell "ended" from "unknown" (the session routes, with
  `Retry-After`; account deletion) - never 401, never success.
- **409** is a refused order of steps: NextAuth's sign-out for a session
  that is still valid, and ending one's own current session by its id.
- Unexpected errors return **500**.

### Error response shape

`{ "error": "<short message>" }`. Don't introduce a new shape. Don't
surface internals (stack traces, raw upstream payloads, DB error
messages); our line in the server log (`logError`) has the kind of the
error, not its text either (`docs/MONITORING.md`). A failed item of an import
carries a short fixed sentence, never the raw database or TMDb message.

Two answers add fields, and clients rely on them:

- **The `429` of `POST /api/email-signin/request`** says how long it
  lasts: header `Retry-After: <seconds>` and body `{ error, code,
  retryAfterSeconds }`. `code` is `too_many_emails` (one of the two
  request limits, not said which) or `too_many_wrong_codes` (15 wrong
  codes for the address within the hour). The time is the moment a
  request really goes through - with both limits closed, the later one.
  When the time is not known the header and `retryAfterSeconds` are
  absent: a client must not make up a number. Every other limited route
  answers `{ "error": "Too many requests. Please try again later." }`.
- **Its `503`** is `{ error, code: "sign_in_unavailable" }` with no
  `Retry-After`: a limit could not be checked, or the site sends no more
  emails for now - the answer does not say which. Nothing was sent, and a
  code or a link from an earlier email still works. What a limit had
  counted before it could not be checked stays counted - stricter, never
  looser.

Where the code departs from the contract today (behaviour, not a rule to
copy): `GET /api/movies` answers `[]` with status 500; `GET
/api/media/[mediaType]/[tmdbId]` has no 500 and answers 502 for any
failure; a database read outside the handler's `try` block (the region
update, "where to watch", the status reads of a collection) is not
answered with the JSON envelope.

## Cache headers

Who may keep a copy of an answer depends on its content, not on whether
the route needs a session.

- **An answer that says something about the account** - its library, its
  marks on catalog rows ("in my library"), its settings, its sessions -
  leaves with `Cache-Control: no-store`: neither the browser nor
  anything between it and the server keeps a copy. The handler is
  wrapped: `export const GET = noStore(async function GET(...) { ... })`
  (`lib/no-store.ts`). The wrapper sets the header on **every** answer
  of the handler - a list, an empty list, `404`, `400`, `401`, `500` -
  and touches nothing else: status, body and the other headers are the
  handler's.
- **Mixed answers count as personal.** A top list, recommendations, a
  franchise or a person's filmography is catalog data with the account's
  marks layered on, so it is `no-store` as a whole. So is "where to
  watch": it carries the account's region and is cut to it.
- **The streamed imports** (`/api/movies/bulk-import` and its preview)
  say `no-store, no-transform` - on the stream and on the JSON answers
  that come before a stream exists (`noStore(..., { noTransform: true })`);
  the stream also sends `X-Accel-Buffering: no`.
- **The health check** is wrapped although it says nothing about an
  account: its answer is true for the moment only.
- **Answers built from the shared catalog alone** are not wrapped and
  keep what they declare themselves: the posters and the backdrops of a
  title and the posters of a franchise `private, max-age=86400,
  must-revalidate`; search `private, max-age=30, must-revalidate`; the
  catalog card of a title, trending, the people leaderboard, people
  search and import - no header. What is answered in place of an answer of
  TMDb - posters and backdrops past their time limit, an incomplete search -
  is `no-store`: the browser would keep it after TMDb is back.
- **NextAuth's endpoints** set their own (`/api/auth/session`:
  `private, no-cache, no-store`). The `401` the proxy gives a request
  without a session cookie has no header and nothing of an account in it.

Every exported method is either wrapped or listed as shared, with the
reason, in `__tests__/integration/api-cache-guard.test.ts`. A new route,
or a new method in an old file, fails there until the choice is made;
the same test asks every wrapped handler without a session and expects
the header on the refusal - for the health check, which needs no session,
on its `503`.

Two things the header does not do:

- The page keeps a copy of "where to watch" of its own, in memory
  (`watchProvidersCache` in `components/media-details.tsx`). After a
  change of region the same tab shows the old answer until a reload, and
  asks the server nothing. Nothing in the interface changes the region
  after the first title has been opened, so it cannot be reached today;
  a region picker will have to empty that copy.
- Chrome reports a request as unfinished while the body of a `no-store`
  answer has not been read. No connection is held, but a browser test
  or a monitor that waits for "network idle" never gets there. So client
  code reads the answer to its end even when only the status matters; a
  few calls that follow a click still look at the status alone.

## Health check

`GET /api/health` tells a host or an outside monitor whether this instance
of the app reaches PostgreSQL: `200 { "status": "ok" }`, or `503` with the
usual error envelope. It is public and always `no-store`. The answer names no
version, no address and no reason; the log has the kind of the error
(`[health]`), one line for a check and not one for everybody who waited.

- **Only the database is asked**, with `SELECT 1` through the app's own
  connections, so a pool with none free is a `503` as well. TMDb, mail and the
  background jobs are left out: the app serves without them.
- **The answer comes within 2 seconds, and one query runs at a time.** The
  limit does not end the query. Until it has ended, everybody is answered from
  that one check, after the limit at once with `503`; the first request after
  its end asks anew. Why: `ARCHITECTURE_DECISIONS.md`, "Statements of the web
  app have a time limit".
- **It has no request limit.** The limiter needs the same database, and a
  request of the host itself may carry no client address that can be trusted.
- **A server with wrong settings** answers `500` here as everywhere.

## Sign-in, sessions and the account

The detailed reference is `AUTH_AND_SECURITY.md`; these are the
contracts between the client and the server.

- **Asking for a sign-in email** (`POST /api/email-signin/request`)
  signs nobody in and answers `200 { ok: true }` identically whether or
  not the address has an account. `email` is ONE plain address, in any
  script; a list, a display name, a comment or anything else a mail header
  may hold is a `400`, like a body over 16 KB. `callbackUrl` is kept only
  if it is a path on this site. A mail failure is `502`, the same answer for every
  kind of failure.
- **Redeeming the code or the link** is not a route of ours: it is
  NextAuth's callback, reached through `signIn("email-code", ...)`. On
  failure `signIn` returns one name of a closed list in `error`:
  `EmailCodeInvalid`, `EmailCodeExpired`, `EmailCodeLocked`,
  `EmailLinkInvalid`, `EmailLinkExpired`, `RateLimit`,
  `SignInUnavailable`.
- **Sign-out is two steps and the order is enforced.** `DELETE
  /api/account/sessions/current` ends the session in the registry; only
  after its `200` does the client call NextAuth's sign-out to clear the
  cookie. `POST /api/auth/signout` answers `409` for a session that is
  still valid and `503` for one that could not be checked
  (`lib/auth/sign-out-gate.ts`); the built-in `GET /api/auth/signout`
  page is switched off. The app's only callers are in `lib/log-out.ts`.
- **The session routes** (`/api/account/sessions`, `.../[id]`,
  `.../current`) use `readSessionState()` instead of `getSessionUserId()`,
  because they must tell "ended" from "could not be checked". None of
  them touches the cookie. Ending the current session by its id is `409`
  (that one ends through Log out); ending a session twice is `404` the
  second time; "sign out from all devices" ends the current one too, and
  repeated with the same cookie it answers `401`. A `503` or no answer
  means "unknown", never "still active".
- **Account deletion** (`POST /api/account/delete`) accepts nothing but
  the emailed token. The session cookie is removed only by the success
  answer; every error leaves the cookie alone. The session behind it may
  be gone all the same: it is deleted together with the account, and an
  error can follow a deletion that was carried out.
  When the transaction ends in an error, the answer still follows the
  database: the route asks whether the account is there and what became
  of its own transaction (`pg_xact_status`). `200` needs that
  transaction to have deleted the account and to be committed. `401`:
  the account is gone, but another request deleted it - the second of two
  confirmations at the same moment gets this. `500 Deletion failed` is
  everything else: the account is still there, or the database could not
  say, so it does not prove that nothing was deleted. Once the database
  answers again, a second attempt shows the outcome: `401` when the
  account is gone, otherwise it deletes the account, as long as the link
  is still valid. While the failure lasts, it may end in an error as
  well. The deletion is a hard delete and final.
- **An email request that the mail server was certainly never told the
  address of** is given back to the mailbox's limit and to the site's,
  never to the limit per network address or per account.
- **The notice after an account deletion decides nothing.** The deletion is
  answered `200` also when the site sends no more emails. Only the request
  that is answered `200` sends it, so there is never a second one - and
  none at all when a deletion that was done could not be confirmed, or
  when the process stops after the deletion and before the sending.
- **A nickname** with a disallowed character is refused, never stripped.
  The rule is `lib/nickname.ts`; the session token takes a nickname from
  the browser by the same rule.

## The library: add, move, delete and Undo

Every surface that adds or moves a title goes through
`lib/library-actions.tsx → performLibraryAction`, which picks `POST` or
`PATCH` by whether the row exists and shows the same toasts everywhere.

- **`POST /api/movies` is idempotent.** A title already in the library
  is answered with its current row, not an error. The answer carries
  `created: true` only when THIS request made the row; the client's
  "Undo" deletes the row only when the flag is present - otherwise it
  would delete a row the click did not make. A new row starts with
  `inWatchList: true`.
- **`PATCH /api/movies/[id]` never creates a row** and changes only the
  fields that are present. `inWishList` or `inWatchList` that is not
  true or false is a `400`, here and for the `inWishList` of an add.
  When `inWishList` really flips, the answer
  carries `previousBucketEnteredAt`: its presence tells the client that
  a move happened (no flip - nothing to undo), its value is what "Undo"
  sends back.
- **Undo of a move** is the same `PATCH` with `bucketEnteredAt`: the
  date the row had before, an ISO string or `null`. It is read only when
  `inWishList` flips in the same request and replaces the "now" stamp; a
  value that is not a date or lies in the future is ignored.
- **A move leaves `inWatchList` as it is**, single or bulk.
- **`posterPathOverride` / `backdropPathOverride`** take a TMDb file
  path (`/^\/[A-Za-z0-9._-]+$/`) or `null`; any other value is ignored,
  so no arbitrary URL is stored. They write the caller's row, never
  `MediaItem`. The franchise poster override follows the same rule but
  answers `400` for anything else.
- **`DELETE /api/movies/[id]`** removes the caller's row and nothing of
  the catalog. There is no restore route.
- **A malformed id is `404`**, like a title that is not in the caller's
  library.
- **A row whose title is hidden** (`DATABASE.md`, "Adult content") is not
  there for any route of the library: not in the lists, `404` for one id,
  passed over and not counted by the bulk routes. Adding an adult title is
  `404 Title is not available`.
- **`GET /api/movies` answers `?summary=1` alone**: the whole library as
  `{ id, inWishList }[]`, for marking search results. Any other query is
  `400`, and the library is not read. A library has no limit of size, and
  one answer with every field of all its titles can take more memory than
  the server has. The fields of one title: `GET /api/movies/[id]`.

## Bulk operations

| Route | What it does | Limit |
|---|---|---|
| `PATCH /api/movies/watchlist` | Sets the watchlist flag on ALL rows of one page (Nest or Wishlist) in one statement; answers the number of rows really changed | - |
| `POST /api/movies/watchlist/sync` | Applies a diff (`add`, `remove`) of the multi-select mode in ONE statement, so a half-applied state is impossible; the two sets must be disjoint; answers the real counts | `add` + `remove` ≤ 50 000 ids |
| `POST /api/movies/move/bulk` | Moves rows between Nest and Wishlist; the direction is implied by `fromWishList` | 1..50 000 ids |
| `POST /api/movies/bulk-import/preview` | **Closed, answers `404`.** Dry run of the folder import: writes no `MediaItem` and no `UserMedia` | 500 items; 3 / minute / user |
| `POST /api/movies/bulk-import` | **Closed, answers `404`.** Adds movies to the library | 500 items; 1 / minute / user |

- The first three are one SQL statement each, and no row of the library is read
  into the memory of the server. The ids go to it as arrays and meet the titles by
  the composite key. The rows are locked in one order
  (`INVARIANTS_AND_GOTCHAS.md`, "Several rows of a library are locked in the
  order of their ids").
- The two imports, while they are open, answer a stream of events, 5
  items at a time, and are movie-only. An ambiguous title without a
  chosen match fails - it is never guessed; a title already in the
  library is not moved, whatever destination was asked. When the client
  goes away, items already started still finish; a repeated import adds
  no duplicates. The preview has a limit of its own, so it does not use
  up the import's. Events and matching rules: `BULK_IMPORT.md`.

## Asking TMDb

A request that is about to ask TMDb takes a place in one of two counters of the
account (`lib/tmdb-request-limit.ts`):

| Counter | Places | What takes one |
|---|---|---|
| `tmdb:actions` | 20 in 10 seconds | The searches, a person, trending, the posters of a title or a franchise, and every request about a title that has no row: its details, an add, and the first question of its sub-resources |
| `tmdb:reads` | 40 in 10 seconds | Backdrops, "where to watch" and the franchise, which the details load by themselves |

- **An answer from the database or the cache is neither counted nor refused.** A
  request takes one place in a counter, however many calls it makes.
- **Refused, TMDb is not asked**: `429`, or `503` when the limit could not be
  checked. Backdrops, "where to watch" and a franchise that are stored but out of
  date are answered as they are stored, with the old date, so that a later
  request asks again. An aged person is answered and the refresh in the
  background is left out. The search is refused although it has local hits: a
  short list would pass for the whole one.
- **Recommendations** have a limit of their own, 30 a minute, and every request
  counts.
- Scripts, and the thumbnails from TMDb's image server, are not counted.

## Catalog reads

- **While TMDb fails, what is stored is answered.** A failure is no connection,
  no answer in time, every error status but `404` - a 429 and the 401 for a wrong
  token as well - and an answer that cannot be read (`DATABASE.md`, "An
  answer that does not tell never takes the place of what is stored"); a `404` is
  an answer. It holds for the sub-resources of a title, a franchise and a person
  that TMDb had to be asked for. Nothing is written, so the old date stays and
  the next request asks again; the same request does not. With nothing stored
  the request is a `502`. Only for a person whose details are out of date and
  whose works are not stored is TMDb asked for the works twice, at the same
  moment: for the answer and by the refresh in the background. The user waits for
  the time limit of one call at most (`docs/ARCHITECTURE_DECISIONS.md`, "TMDb
  client"), and of two for a title without a row, whose details are asked for
  first (below).
- **Opening a title never adds it to the library.** `GET
  /api/media/[mediaType]/[tmdbId]` creates the catalog row when it is
  missing and returns the same field set as a library row, with the
  library flags empty.
- **What is hidden as adult content does not exist for the API**: a direct
  request does not get round the filter, and the mark itself is in no answer.
  `GET /api/media/[mediaType]/[tmdbId]` and its four sub-resources answer
  `404` for an adult title, with a row or without one. For a title without a
  row the sub-resources ask TMDb for its details first; when TMDb cannot tell,
  they answer `502`. The rule: `DATABASE.md`, "Adult content".
- **The sub-resources of a title** (posters, backdrops, recommendations,
  "where to watch") never create a `MediaItem`: their caches are columns
  of an existing row, and for a title with no row the data is fetched
  from TMDb and not stored. A TMDb 404 is cached as an empty answer. The
  posters of a franchise are read from its row, and TMDb is asked only when they
  were never read: then a failure is a `502`.
- **Library status on catalog items.** Lists that carry it use each
  item's own media type, drop items whose `MediaItem` is soft-deleted or
  adult, and `inLibrary` means "in the library and not in Wishlist".
- **Media payloads have three mappers**: `formatMediaItem`
  (`lib/media-item-service.ts`), `formatUserMedia` and
  `formatUserMediaSlim` (`lib/format-user-media.ts`). A new field of
  `MediaItem` must be added to all three.
- **Search** (`GET /api/search`) answers `{ source, results }`: `db` -
  the local catalog was enough; `mixed`; `tmdb`. Local hits come first;
  duplicates are removed by `(mediaType, tmdbId)`. When TMDb fails, the local
  hits are answered with `incomplete: true`; without one the search is a `502`,
  since an empty list would say that no such title exists.
- **Rankings** take `sort` and `limit` from closed lists; anything else is
  `400`. `sort`: `rating`, `votes`, `revenue`, `profit` or `roi` for movies,
  where it is required; `rating` (also without the parameter) or `votes` for
  series. `limit`: 10, 30 or 100 by year and by decade; 10, 100 or 500
  all-time. A period without a top is `400` as well: a year before 1950, or before
  1920 by revenue, a decade before the 1960s. A list is as long as its top, so 100
  places by rating in a year bring 30 at most, while by revenue they are all that
  is stored. An item carries its `revenue` in the tops by revenue, by profit and by
  ROI, its `budget` in the last two, and `null` elsewhere. TMDb is never asked. By
  year
  (`GET /api/movies/top-by-year`): without `year` the answer is the top of the
  latest filled year (`FEATURES.md` § 7, "The year that opens by itself"), and
  its `year` says which one that is; a `year` that is sent and is empty, no
  four-digit number or out of range is `400`, never that default. A missing
  snapshot is an empty list. By decade: it is
  `404`. All-time: an empty catalog is an empty list, not an error.
- **A person** (`GET /api/people/[id]`): a row whose details were never
  fetched is refreshed before the answer; an aged one is served and
  refreshed in the background. A person not in the database is answered
  from TMDb with `source: "tmdb"` and is NOT stored - the caller has to
  `POST /api/people/import`, and the people search does not store the
  TMDb results it returns either. The import writes the `Person` row
  only; the credits are filled by the next read. A hidden person is `404` for
  both; when the stored filmography is stale, TMDb is asked before the answer.
  When TMDb fails, a stored person is answered as they are stored: with
  `incomplete: true` when their details or their filmography were never read, or
  when no work of theirs is stored. An answer
  about somebody else, or without an id, is such a failure, for the details and
  for the filmography alike.
- **A search for people** takes at most 200 characters (`lib/people-query.ts`);
  a longer one is `400`, and nobody is asked.
- **The people search at TMDb** (`POST /api/people/search` when the catalog has
  nobody, `POST /api/people/search-tmdb`) asks with `include_adult=true` and
  filters by itself: TMDb would also leave out flagged people who play in
  ordinary films. So a page can hold fewer people than TMDb sent, or none.
- **A franchise** (`GET /api/collections/[id]`): `parts` are the
  released films, `upcomingParts` the rest. One with fewer than two
  released films is still a `200` - callers decide by `parts.length >=
  2`. A part that is hidden is in neither list. A hidden
  collection is `404`, and so is one without a visible part - also for its
  poster list and for `PATCH .../poster-override`, which then neither writes nor
  resets the user's choice - and a soft-deleted one; only when TMDb is asked for it again (30 days after its
  404) and gives no usable answer, it is `502`. Its poster list is never
  fetched from TMDb for a collection that is not cached.
- **Trending**: the client owns the refresh - it keeps the answer in
  `localStorage` and asks again only when the user presses Update (at
  most once per 12 h); the server keeps the list in memory for 6 hours. If one of the two TMDb pages fails the request is
  a `502` - a short list is never returned as complete.
