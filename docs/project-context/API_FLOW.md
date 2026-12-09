# API Flow

```
Source of truth: app/api/*
```

> All routes live under `app/api/`. Auth/CORS middleware in `proxy.ts`
> rejects unauthenticated requests for non-public endpoints with `401`
> *before* the handler runs. Every handler also checks the session
> itself, and every state-changing handler enforces `isSameOrigin`
> (both verified for all routes by
> `__tests__/integration/api-auth-guard.test.ts`). Rate limits are
> applied in the handlers that list them.

Common conventions:

- **Identifier convention**: outward library ids use the format
  `tmdb-{mediaType}-{tmdbId}` (e.g. `tmdb-movie-550`, `tmdb-tv-87108`;
  `buildLibraryId` / `parseLibraryId` in `lib/library-id.ts`). TMDb's
  movie and TV ids overlap, so the media type is part of the id.
  Internally everything keys off `(tmdbId, mediaType)`. (This document
  originally gave `tmdb-{tmdbId}`, e.g. `tmdb-550`; corrected to match
  the code.)
- **Currency / BigInt**: `budget`, `revenue` are stored as `BigInt` in
  Prisma but serialized as `number` in JSON.
- **Response shapes for media**: `formatMediaItem` in
  `lib/media-item-service.ts`; `formatUserMedia` and
  `formatUserMediaSlim` in `lib/format-user-media.ts` - the single home
  of the `UserMedia + MediaItem` projection (the routes import it; it
  is not duplicated in them). Any new field added to `MediaItem` must
  be added to all three.
- **Cache headers** - decided by what an answer contains, for every
  exported method of every route (see "Cache headers" below).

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
  watch": it carries the account's region and is cut to it. (Originally
  `private, max-age=86400` - the browser then kept answering with the
  old region for up to a day after the region had changed. The server's
  own cache of providers, all regions, 7 days, is unchanged.)
- **The streamed imports** (`/api/movies/bulk-import` and its preview)
  say `no-store, no-transform` - on the stream and on the JSON answers
  that come before a stream exists (`noStore(..., { noTransform: true })`).
- **Answers built from the shared catalog alone** are not wrapped and
  keep what they declare themselves: the posters and the backdrops of a
  title and the posters of a franchise `private, max-age=86400, must-revalidate`; search
  `private, max-age=30, must-revalidate`; the catalog card of a title,
  trending, the people leaderboard, people search and import - no
  header.
- **NextAuth's endpoints** set their own (`/api/auth/session`:
  `private, no-cache, no-store`). The `401` the proxy gives a request
  without a session cookie has no header and nothing of an account in it.

Every exported method is either wrapped or listed as shared, with the
reason, in `__tests__/integration/api-cache-guard.test.ts`. A new route,
or a new method in an old file, fails there until the choice is made;
the same test asks every wrapped handler without a session and expects
the header on the refusal.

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
  code reads the answer to its end even when only the status matters -
  the region update that runs when a title is first opened does
  (`components/media-details.tsx`; originally it did not, and the Nest
  page never went quiet). A few calls that follow a click still look at
  the status alone.

(Originally only the session list sent `no-store`; every other per-user
answer left with no `Cache-Control` at all; changed on 2026-11-28.)

## API responsibility model

Routes are orchestration layers. They must never:

- overwrite shared `MediaItem` fields unless the field is empty
  (use `enrichExistingMediaItem` whitelist; never blanket-update on read paths)
- modify `PersonCredit` outside the sync layer
  (`syncPeopleCreditsForMediaItem` in `lib/media-item-service.ts` and
  `refreshPersonCache` in `lib/person-cache.ts` are the only writers)
- mutate `UserMedia` outside an authenticated context
  (every route that writes `UserMedia` must call `getServerSession` first)
- call TMDB if cached data exists unless TTL has expired
  (read paths must hit `MediaItem` / `Person` / `PersonCredit` first;
  see `DATABASE.md → Cache TTL policy`)

These four constraints are checked in code review. A route that violates
any of them must be flagged in the PR description.

## Shared catalog mutation rules

Routes must never:

- create `MediaItem` directly
- update `MediaItem` fields unless empty
- modify `PersonCredit` outside the sync layer
- modify `Person` outside cache sync logic
- delete `MediaItem` from API routes

Only service-layer ingestion pipelines may mutate shared catalog tables
(`lib/media-item-service.ts` and `lib/person-cache.ts`).

## UserMedia mutation boundary

`UserMedia` edges are created in exactly two places: `POST /api/movies`
(one title) and `POST /api/movies/bulk-import` (many).

`DELETE /api/movies/[id]`:

- removes `UserMedia` only
- never deletes `MediaItem`
- never deletes `Person`
- never deletes `PersonCredit`

`PATCH /api/movies/[id]` mutates flags on an existing `UserMedia` row;
it never creates one.

## Catalog ingestion safety guarantees

- Routes must check the cache before calling TMDB.
- TMDB must never be called when cached data exists unless the TTL has
  expired (see `DATABASE.md → Cache TTL policy`).
- Catalog writes must occur only inside service-layer helpers
  (`getOrCreateMediaItem`, `enrichExistingMediaItem`,
  `syncPeopleCreditsForMediaItem`, `refreshPersonCache`).

## API error contract

- All API routes return JSON.
- Authentication failure returns **401**.
- Authorization failure returns **403**.
- Validation errors return **400**.
- Missing resources return **404**.
- Upstream (TMDB, SMTP) failures return **502**.
- Rate-limited requests return **429**.
- A request whose limit could not be checked (the limiter's store did
  not answer, or - for a limit counted per network address - the
  caller's address could not be established) returns **503** - never
  429, and it is never let through unchecked. `{ "error": "Temporarily unavailable. Please try again
  later." }`; the sign-in email route has its own sentence (below).
  Details: `AUTH_AND_SECURITY.md → Rate limiting`.
- Unexpected errors return **500**.

Error envelope: `{ "error": "<short message>" }`. Don't introduce a new
shape. Don't surface internals (stack traces, raw upstream payloads,
DB error messages) — log them server-side instead.

## Auth

### `GET|POST /api/auth/[...nextauth]`

NextAuth-managed (`app/api/auth/[...nextauth]/route.ts` exports a
handler from `lib/auth.ts`). Handles `signIn`, `signOut`, `session`,
`callback/google`, `callback/email-code`, etc. **Public**. The app
never calls its sign-out on its own: `lib/log-out.ts` ends the session
first (`DELETE /api/account/sessions/current`, under "Account" below).

One action is not handed to NextAuth as it comes: `POST
/api/auth/signout` first passes `lib/auth/sign-out-gate.ts`. A session
that is still valid gets `409`, a session that could not be checked
gets `503`, and only an ended or absent one reaches NextAuth. The
built-in `GET /api/auth/signout` page is switched off (redirect to
`/nest`). See `AUTH_AND_SECURITY.md → Log out`.

Sign-in is by emailed code / link or by Google; there is no password
and no sign-up route. Originally this section also documented
`POST /api/signup`, `POST /api/verify-email`,
`POST /api/verify-email/resend`, `POST /api/forgot-password` and
`POST /api/reset-password`; removed in stage 2 of the passwordless work
(2026-11-23).

### `POST /api/email-signin/request` — public

Step 1 of passwordless sign-in. Emails a 6-digit code and a link; signs
nobody in.

| | |
|---|---|
| Body | `{ email: string, callbackUrl?: string }` — `callbackUrl` is kept only if it is a path on this site; it rides in the emailed link |
| Same-origin | yes |
| Rate limit | 10 / hour / network address (an IPv4 address or an IPv6 /64, established by `lib/client-ip.ts` - never taken from a header the caller can send) and 5 / hour / mailbox (`name+tag@` counts as `name@` for Gmail, Proton and Fastmail - `lib/email-limit-key.ts`) |
| Errors | 400 invalid email, 403, 429 (see below), 500, 502 email could not be sent (the same answer for every kind of failure; when the mail server was certainly never told the address, the request is given back to the mailbox's limit - never to the network address's), 503 the limits could not be checked (see below) |
| Success | 200 `{ ok: true }` — identical whether or not the address has an account |

**The 429** says how long it lasts: header `Retry-After: <seconds>`
(whole seconds, rounded up) and body

```json
{ "error": "Too many sign-in emails were requested. You can request another one in 23 minutes.",
  "code": "too_many_emails",
  "retryAfterSeconds": 1380 }
```

- `code`: `too_many_emails` - one of the two request limits, not said
  which; `too_many_wrong_codes` - 15 wrong codes were entered for the
  address within the hour, no new code is issued until that hour
  passes ("... You can request a new code in 23 minutes.").
- The time is the moment a request really goes through: when the
  per-IP and the per-address limit are both closed, the later of the
  two.
- When the time is not known, `Retry-After` and `retryAfterSeconds`
  are absent and `error` ends in "Please try again later." - a client
  must not make up a number.
- The same for an address with an account and for one without.

(Originally: `429 { error: "Too many requests. Please try again
later." }` with no time. The other routes with a rate limit still
answer that way.) Details: `AUTH_AND_SECURITY.md → Passwordless sign-in
by email → Limits`.

**The 503**: a limit could not be checked - the limiter's store did
not answer, or the caller's network address could not be established
(`AUTH_AND_SECURITY.md → Client address`). Nothing was sent, and
nothing was counted.

```json
{ "error": "Sign-in by email is temporarily unavailable. Please try again later.",
  "code": "sign_in_unavailable" }
```

No `Retry-After` - no time is known. The same request can simply be
repeated later. (The matching refusal of step 2, the code or the link,
arrives through NextAuth as the error name `SignInUnavailable` with
status 401.)

Step 2 is not a route of ours: the code or the link token is redeemed by
NextAuth's own callback, `POST /api/auth/callback/email-code`, reached
through `signIn("email-code", { email, code })` or
`signIn("email-code", { token })`. Either call may add
`googleLink: <token>` — a Google sign-in waiting for this mailbox to be
confirmed, which is then linked to the account
(`AUTH_AND_SECURITY.md → Google sign-in and the email address`). On
failure `signIn` returns one of
`EmailCodeInvalid`, `EmailCodeExpired`, `EmailCodeLocked`,
`EmailLinkInvalid`, `EmailLinkExpired`, `RateLimit` in `error`.

## Account

All require a session; every state-changing one also checks
same-origin (the session list, a `GET`, does not). Implementation in
`app/api/account/...`.

### Session management - `/api/account/sessions`

Three routes over the session registry (`lib/auth/sessions.ts`). They do
not use `getServerSession` but `readSessionState()`
(`lib/auth/session-state.ts`), so they can answer `503` instead of
`401` when the session could not be checked. Common to all of them:

- who the caller is, and which session is the current one, come from
  the caller's own session cookie. A user id or session id in the
  address or the body is never read for that;
- `401` - no valid session; `503` + `Retry-After` - the registry could
  not be asked or could not confirm the change (nothing was changed);
- the `DELETE` routes check `isSameOrigin` first (`403`);
- none of them touches the cookie.

Callers: `components/active-sessions.tsx` (the list, ending one
session) and `logOutEverywhere()` in `lib/log-out.ts` (ending all). How
the interface reads each answer - a `503` or no answer is "unknown",
never "still active" - is in `AUTH_AND_SECURITY.md → Managing sessions
→ In the interface`.

#### `GET /api/account/sessions`

```json
{
  "count": 2,
  "sessions": [
    { "id": "...", "os": "Windows", "browser": "Chrome",
      "createdAt": "2026-11-20T10:00:00.000Z",
      "lastActiveAt": "2026-11-26T18:00:00.000Z", "isCurrent": true }
  ]
}
```

The caller's sessions that are still good, most recently active first.
Sessions past the 30 days or the 14 days are left out whether or not
their rows were cleaned up. `count` is the length of the list (one
query). `Cache-Control: no-store`. Asking for the list is activity
like any other request. An `id` is only a handle for the route below;
it opens nothing by itself.

#### `DELETE /api/account/sessions/[id]`

Ends one of the caller's OTHER sessions.

| Answer | When |
|---|---|
| `200 { ok: true }` | that session is over |
| `404 { error: "Not found" }` | no such session of this user. Somebody else's id and an id that does not exist get the very same answer |
| `409` | the id is the caller's current session - that one ends through Log out (`.../current`), which also clears the cookie |

Ending the same session twice: the second call is a `404`.

#### `DELETE /api/account/sessions`

"Sign out from all devices": ends every session of the caller, the
current one included. `200 { ok: true }`. Every one of those browsers
is refused from its next request on. Called again with the same cookie
it answers `401` (there is no session left to act for).

The browser's part after a `200` (`logOutEverywhere()` in
`lib/log-out.ts`, behind the "Sign out from all devices" button in
Settings): NextAuth's sign-out to clear the cookie - it passes the gate
now, because the session has ended - with `/login` as the address to
land on. Before the `200` that sign-out is refused (`409`), so the
cookie cannot be cleared first. On anything but a `200` the function
clears nothing: `401` hands the page to `/session-expired`, everything
else is reported as unconfirmed.

### `DELETE /api/account/sessions/current` — session cookie

Step 1 of "Log out": ends the caller's own current session in the
registry (`lib/auth/sessions.ts`). Called by `lib/log-out.ts` and by
nothing else.

- `isSameOrigin` first (403 for another origin).
- The session is the one named in the caller's cookie. The request
  carries no id, and one put there is ignored.
- `200 { ok: true }` - the session is over (ended now, or it already
  was). `401` - no session cookie that decodes. `503` + `Retry-After` -
  the registry could not confirm it; the session may still be valid.
- It never touches the cookie. Clearing it is NextAuth's `signOut`,
  which the client calls only after a 200.
- Unlike the other protected routes it does not go through
  `getServerSession` but through `readSessionState()`
  (`lib/auth/session-state.ts`), because it has to tell "ended" (fine,
  200) from "could not be checked" (503).

See `AUTH_AND_SECURITY.md → Log out`.

### `POST /api/account/delete` — session

| | |
|---|---|
| Body | `{ token: string }` — the token from the confirmation email. The same for every account |
| Errors | 400 `Invalid request body` / `Email confirmation required` (no token) / `Confirmation link invalid` / `Confirmation link expired` / `Confirmation link is for another account`; 401 no session / user already deleted; 403; 500 deletion failed |
| Success | 200 `{ success: true }`. Hard-deletes the user (cascades to `Account`, `UserMedia`, `UserMovieCollection`, `UserSession` - every session of the account ends). The answer also removes the session cookie of this browser (`Set-Cookie`, every form of the cookie), so the page has no sign-out step. Best-effort "account deleted" email |

The cookie is removed only by that success answer. Every error leaves
the session and its cookie as they were, including `500 Deletion
failed`. `503 Service temporarily unavailable` (instead of `401`) when
the session could not be checked because the database did not answer.

Nothing but the emailed token is accepted. Originally a password account
sent `{ password: string }` instead, and before that an account without
a password sent `{ confirmation: "DELETE" }`; both were removed (the
password in stage 2 of the passwordless work, 2026-11-23) and now get
`Email confirmation required`.

> A hard delete, final by decision (`KNOWN_ISSUES.md → Account deletion is
> final`). `500 Deletion failed` does not prove that nothing was deleted - a
> failure at the very last step can leave the deletion done; the next call
> then answers `401`.

### `POST /api/account/delete/request` — session

Emails the deletion confirmation link. The same for every account.
Deletes nothing.

| | |
|---|---|
| Body | none |
| Rate limit | 3 / hour / user (limit `delete-request:user`) and 3 / hour / mailbox (limit `delete-request:email` - the same address under another account id shares it) |
| Errors | 401 no session / user gone, 403, 429, 502 `Email failed` (when the mail server was certainly never told the address, the request is given back to the mailbox's limit; the account's limit keeps it), 503 the limit could not be checked (nothing is sent) |
| Success | 200 `{ ok: true }`. Sends `emails/delete-account-confirm.html` with `${NEXTAUTH_URL}/settings/delete-account?token=…` (30-minute signed token, `lib/auth/delete-token.ts`) |

Full flow and token rules: `AUTH_AND_SECURITY.md → Account deletion`.

Google is not linked or unlinked through an API route: a Google account
is linked the first time it is used to sign in
(`AUTH_AND_SECURITY.md → Account linking`). Originally there were
`GET /api/account/link/google`, `GET /api/account/link/google/callback`
and `POST /api/account/unlink/google`; removed in stage 2 of the
passwordless work (2026-11-23).

### `PATCH /api/account/nickname` - session

Sets or clears the display nickname (`User.nickname`). Caller:
`components/nickname-form.tsx`. `Cache-Control: no-store` (`noStore`).

| | |
|---|---|
| Body | `{ nickname: string \| null }`. The string is trimmed; `null` or an empty / whitespace-only string clears the nickname. At most 30 characters; only letters, digits (any script), spaces, `.`, `_` and `-` (`/^[\p{L}\p{N} ._-]+$/u`). A disallowed character is refused, never stripped |
| Same-origin | yes, checked after the session (`401` comes first) |
| Rate limit | 10 / 15 minutes / network address (limit `nickname:update`, address from `lib/client-ip.ts`), counted before the body is read |
| Errors | 400 `Invalid JSON` / `Nickname too long - max 30 characters` / `Nickname contains disallowed characters - ...` / `Invalid body - expected { nickname: string \| null }` (field missing or of another type); 401; 403; 429; 500 `Failed to update nickname`; 503 the limit could not be checked or the caller's address could not be established |
| Success | 200 `{ ok: true, nickname: string \| null }` - the value now stored |

### `PATCH /api/account/region` - session

Stores the account's region (`User.region`, default `"UA"`), which
`GET /api/media/[mediaType]/[tmdbId]/watch-providers` cuts its answer to.
Caller: `components/media-details.tsx`, which derives the region from the
browser's time zone and sends it when a title is opened, once per browser
session (a `sessionStorage` flag, set only after a successful answer).
`Cache-Control: no-store` (`noStore`).

| | |
|---|---|
| Body | `{ region: string }` - two upper-case Latin letters (`/^[A-Z]{2}$/`, the shape of an ISO 3166-1 alpha-2 code; the code itself is not looked up in a list) |
| Same-origin | yes, checked after the session (`401` comes first) |
| Errors | 400 `Invalid JSON` / `Invalid region - expected ISO-3166-1 alpha-2 code (e.g., "UA", "US")`; 401; 403 |
| Success | 200 `{ region }` |

The database write is not wrapped in a `try` / `catch`: a failure there
is not answered by the handler with the JSON error envelope.

## Library (movies)

### `GET /api/movies` — session

Two response modes, picked by query string:

**Default (no query)** — returns the user's full library: every
`UserMedia` joined with `MediaItem`, ordered by `createdAt` desc.

- Adds bulk-fetched clickable people via `fetchPeopleForMediaBatch` (no N+1).
- Empty array on Prisma failure (logs + 500).
- Returned shape (per item, condensed): see `formatUserMedia`.

**`?summary=1`** — returns a slim `{ id, inWishList }[]`. Skips the
`MediaItem` table fetch entirely (selects only `tmdbId, mediaType` for
the id) and skips `fetchPeopleForMediaBatch`. Used by /discover to mark
"already in library" badges on TMDB search results — payload drops
~10× on a 16k-row library, response time ~100-200 ms instead of
1.5-2 s. Anything that needs more than `id`/`inWishList` must use the
default mode.

### `POST /api/movies` — session

Add a TMDB title to the user's library.

| | |
|---|---|
| Body | `{ id: "tmdb-{movie\|tv}-{n}", inWishList?: boolean }` - the media type is read from the id; these two are the only fields read |
| Errors | 400 `Invalid id format - expected tmdb-{mediaType}-{tmdbId}`, 401, 403, 500 `Failed to add to library` (any other failure, a body that is not JSON and a failing TMDB call included) |
| Success | 200 `formatUserMedia(...)`, plus `created: true` when THIS request made the row |

> `created` is absent when the title was already in the library (the
> "already there" answer and the lost create race return the existing
> row). The client's "Undo" deletes the row only when the flag is
> present - otherwise it would delete a row the click did not make.

Flow:

1. Parse `tmdbId` from `id`.
2. `mediaType` is the media type in `id` (`parseLibraryId`); there is no
   default and no `mediaType` / `type` field.
3. `getOrCreateMediaItem(tmdbId, mediaType)` — creates the catalog row
   if needed (one TMDB roundtrip on miss); on hit, no TMDB call.
4. Idempotent: if a `UserMedia` already exists, returns the current
   state instead of erroring.
5. Otherwise create `UserMedia { inWatchList: true, inWishList }`.
6. Returns formatted row + clickable-people projection.

> All client surfaces (movie-search, people-explorer, top-movie-card,
> the Top 10 mosaic, the Top 100 details pane, the DeepDive window, the
> franchise pane) call this
> route through `lib/library-actions.tsx → performLibraryAction`, which
> picks POST vs PATCH based on whether the row already exists and
> emits unified success/error toasts. Pre-centralization, six near-
> identical inline copies of this logic drifted on toast wording and
> Move-side-effects; the helper unifies both.

### `GET /api/movies/[id]` - session

One title of the caller's library with every field: `formatUserMedia`
plus the clickable-people projection, the same shape as one item of the
default `GET /api/movies`. Used by `components/dashboard.tsx` to load
the detail-only fields of the selected row. `Cache-Control: no-store`
(`noStore`).

| | |
|---|---|
| Param | `id` = `tmdb-{movie\|tv}-{n}` |
| Errors | 401, 404 `Not found` (a malformed id, or no such title in the caller's library), 500 `Failed to fetch` |
| Success | 200 `formatUserMedia(...)` |

### `PATCH /api/movies/[id]` — session

Update flags on an existing `UserMedia`.

| | |
|---|---|
| Param | `id` = `tmdb-{movie\|tv}-{n}` - the media type is part of the id, so it is never ambiguous; no query parameter is read |
| Body | `{ inWatchList?: boolean, inWishList?: boolean, bucketEnteredAt?: string \| null, posterPathOverride?: string \| null, backdropPathOverride?: string \| null, backdropHidden?: boolean }` |
| Errors | 401, 403, 404 `Not found` (a malformed id, or no such title in the caller's library), 500 `Failed to update` (also a body that is not JSON) |
| Success | 200 `formatUserMedia(...)`, plus `previousBucketEnteredAt: string \| null` when `inWishList` actually flipped |

> `previousBucketEnteredAt` is the date the row had before the flip. Its
> presence is how the client knows a move really happened (no flip -
> nothing to undo); its value is what "Undo" sends back.
>
> `bucketEnteredAt` in the body is for **undoing a move** (the "Undo"
> button of the "Moved to ..." toasts - on `/nest` and `/wishlist`, and
> of `performLibraryAction` on every add surface): the
> date the row had before the move, an ISO string or `null` for a legacy
> row without one. It is read only when `inWishList` actually flips in
> the same request, and replaces the usual "now" stamp. Without a flip it
> is ignored; a value that is not a date or lies in the future is ignored
> too and the row is stamped "now". It concerns only the caller's own row.
>
> `posterPathOverride` (the poster picker, `components/poster-picker-modal.tsx`)
> and `backdropPathOverride` (the frame behind the details pane) take a TMDB
> file path (`/^\/[A-Za-z0-9._-]+$/`) to set, or `null` to go back to the
> title's own image; any other value is ignored, so no arbitrary URL is
> stored. `backdropHidden` (no frame behind the pane) is taken only when it
> is a boolean. All three write the caller's `UserMedia` row, never
> `MediaItem`.

> Single-row Move (Wishlist↔Nest) issued by `performLibraryAction`
> sends only `{ inWishList }`. The `inWatchList` marker is left as it
> is: the handler changes it only when the field is present. Bulk Move
> (`POST /api/movies/move/bulk`) behaves the same way. (Originally both
> paths also set `inWatchList: true`; that stopped in commit `c08a983`,
> see `KNOWN_ISSUES.md → Move preserves inWatchList`.)

### `DELETE /api/movies/[id]` — session

Remove a `UserMedia` row. Same param/error semantics as PATCH (the 500
says `Failed to delete`). Success: 200 `{ ok: true }`. Doesn't
touch `MediaItem`.

### `PATCH /api/movies/watchlist` — session

Bulk-toggle the `inWatchList` flag across **all** the user's library
rows on the active page (Nest or Wishlist). One DB roundtrip via
`updateMany`. Used by no-selection paths only — selective subsets go
through `/api/movies/watchlist/sync` instead.

| | |
|---|---|
| Body | `{ inWatchList: boolean, inWishList: boolean }` |
| Filter | `userId, inWishList = body.inWishList, inWatchList != body.inWatchList` |
| Errors | 400 invalid body, 401, 500 |
| Success | 200 `{ count: number }` (rows actually flipped) |

### `POST /api/movies/watchlist/sync` — session

Atomic Watchlist diff apply for the multi-select edit mode. Both
add and remove subsets fly in one request and run inside one Prisma
transaction so a half-applied state on partial failure is impossible.

| | |
|---|---|
| Body | `{ inWishList: boolean, add: string[], remove: string[] }` |
| Constraints | combined `add+remove ≤ 50000`, sets disjoint, ids non-empty strings |
| Filter | `userId, inWishList = body.inWishList`; `add` flips rows where `inWatchList=false`, `remove` flips rows where `inWatchList=true` |
| ID translation | client sends synthetic library ids (`tmdb-{type}-{id}`); endpoint groups them by `mediaType`, then resolves both groups in a single `findMany` whose `mediaItem` filter is `{ OR: [{ mediaType: 'movie', tmdbId: { in: movieIds } }, { mediaType: 'tv', tmdbId: { in: tvIds } }] }`. Two index-friendly lookups against the `(tmdbId, mediaType)` composite unique on `MediaItem` — drastically cheaper than a flat OR over N relation predicates (the older shape stalled ~5 s on 500 ids). |
| Errors | 400 invalid body / overlap / size, 401, 500 |
| Success | 200 `{ added: number, removed: number }` (server-reported actual flips) |

### `POST /api/movies/move/bulk` — session

Bulk relocate library rows between Nest and Wishlist. Direction is
implied by `fromWishList` — the inverse is the destination. Mirrors
the single-row move (`PATCH /api/movies/[id]`): only the bucket changes,
`inWatchList` is left untouched.

| | |
|---|---|
| Body | `{ fromWishList: boolean, ids: string[] }` |
| Constraints | `ids` length 1..50000, strings |
| Filter | `userId, inWishList = body.fromWishList`; rows flipped via `updateMany` to `inWishList: !fromWishList` plus a fresh `bucketEnteredAt`; `inWatchList` is not written |
| ID translation | same as `/sync` — synthetic library ids parsed, grouped by `mediaType`, resolved via two `tmdbId IN (...)` lookups against the `(tmdbId, mediaType)` composite unique on `MediaItem` |
| Errors | 400 invalid body / size, 401, 500 |
| Success | 200 `{ moved: number }` |

### `POST /api/movies/bulk-import/preview` - session

The dry run of "Import from folder" on `/transfer`
(`components/bulk-import-dialog.tsx`): resolves each parsed
`{ title, year }` to a TMDB movie and says whether the caller already has
it, before anything is imported. Movie-only. It writes no `MediaItem` and
no `UserMedia` row; a TMDB lookup stores its outcome in the search cache
(`TmdbSearchCache`, through `findTmdbMovieMatch`). Matching rules and the
dialog: `BULK_IMPORT.md`.

| | |
|---|---|
| Body | `{ items: { title: string, year: number }[] }` - 1..500 items; `title` non-empty after trimming; `year` an integer 1888..2100 (required). A `mediaType` field is ignored |
| Same-origin | yes, checked after the session (`401` comes first) |
| Rate limit | 3 / minute / user (limit `bulk-import-preview` - separate from the import's, so a preview does not use up the import) |
| Errors (before the stream) | 400 `Invalid JSON body` / `Body.items must be an array` / `No items to preview` / `Too many items: max 500, got N` / `Invalid item at index N`; 401; 403 `Forbidden`; 429; 503 the limit could not be checked |
| Success | 200 `text/event-stream`. Items are processed 5 at a time; one `data:` event per item as it finishes (within a group of 5 not necessarily in input order; `index` says which): `{ index, status: "matched" \| "no-match" \| "ambiguous" \| "failed", tmdbId?, matchedTitle?, alreadyIn?: "nest" \| "wishlist" \| null, matchConfidence?: "high" \| "medium" \| "low", matchedYear?, matchReason?: "year mismatch" \| "title mismatch" \| "ambiguous" \| "tv fallback", candidates?: { tmdbId, title, year }[], error? }`. Last: `event: done` with `{ matched, alreadyInNest, alreadyInWishlist, noMatch, ambiguous, failed }` |

Headers of the stream: `Cache-Control: no-store, no-transform`,
`X-Accel-Buffering: no` (see "Cache headers").

### `POST /api/movies/bulk-import` - session

Adds many movies to the caller's library - one of the two places that
create `UserMedia` (see "UserMedia mutation boundary"). Called by
`components/bulk-import-dialog.tsx` with the rows picked after the
preview. Movie-only: every title is `(tmdbId, "movie")`.

| | |
|---|---|
| Body | `{ items: { title: string, destination: "nest" \| "wishlist", year?: number, tmdbId?: number, matchedTitle?: string, matchedYear?: number }[] }` - 1..500 items; `title` non-empty after trimming; `year` an integer 1888..2100, required unless `tmdbId` (a positive integer, the preview's match) is given; `matchedTitle` non-empty and `matchedYear` an integer 1888..2100 when present (shown in the progress log only). A `mediaType` field is ignored |
| Same-origin | yes, checked after the session (`401` comes first) |
| Rate limit | 1 / minute / user (limit `bulk-import`) |
| Errors (before the stream) | 400 `Invalid JSON body` / `Body.items must be an array` / `No items to import` / `Too many items: max 500, got N` / `Invalid item at index N`; 401; 403 `Forbidden`; 429; 503 the limit could not be checked |
| Success | 200 `text/event-stream`. Items are processed 5 at a time; one `data:` event per item as it finishes: `{ index, status: "added" \| "already-in-library" \| "no-match" \| "failed", tmdbId?, matchedTitle?, matchedYear?, error? }`. Last: `event: done` with `{ added, alreadyInLibrary, noMatch, failed }` |

Per item: the given `tmdbId` is used as it is; without one the title is
resolved like in the preview (local catalog first, then TMDB). A title
with several equally good matches and no `tmdbId` is `failed` ("Multiple
possible matches - open preview to pick one."), never a guess. The
catalog row comes from `getOrCreateMediaItem`; a soft-delete mark on it
(`tmdbDeletedAt`) is cleared by the route. A title already in
the library is `already-in-library` and is not moved between Nest and
Wishlist, whatever `destination` says. Otherwise the row is created with
`inWatchList: true`, `inWishList: destination === "wishlist"` and
`bucketEnteredAt` now. The `error` of a failed item is a short fixed
sentence, never the raw database or TMDB message. When the client goes
away, items already started still finish and stay written; a repeated
import adds no duplicates. Same stream headers as the preview.

### `GET /api/movies/top-by-year` — session

Top movies for a year. **DB-first**: reads from the `TopMovieRanking`
snapshot table, joins `MediaItem`, attaches per-user library flags.
Strictly read-only — no `MediaItem` or `UserMedia` rows are mutated.

| | |
|---|---|
| Query | `year=YYYY` (1920..currentYear+5), `sort=rating\|revenue`, `limit=10\|100` (optional, default 10) |
| Errors | 400 invalid year/sort/limit, 401, 502 TMDB error (fallback only), 500 |
| Success | 200 `{ year, sort, items: TopMovieItem[] }` |

`limit` is a strict allowlist (`{10, 100}`) — anything else returns
400. The UI surfaces only those two sizes (Top 10 poster grid /
Top 100 vertical list).

Runtime flow:

```
Request
  ↓
TopMovieRanking (read snapshot for (year, sort), ORDER BY rank ASC)
  ↓
MediaItem (batch IN(tmdbIds…) — single query, no N+1)
  ↓
getLibraryStatusByTmdbIds (per-user flags, single query)
  ↓
Response
```

Per-item shape (preserved unchanged from pre-Phase-4):

- `tmdbId`, `mediaType`, `title`, `year`, `posterPath`, `backdropPath`,
  `voteAverage`, `voteCount`, `overview` — sourced from `MediaItem`
- `ratingRank` / `revenueRank` — set per active tab from
  `TopMovieRanking.rank`; the inactive one is `null`
- `revenue` — populated **only** on the revenue tab from
  `MediaItem.revenue` (BigInt → Number); `null` otherwise
- `inLibrary`, `inWatchList`, `inWishList`, `userMediaId` — via
  `getLibraryStatusByTmdbIds` (one batched join)

**TMDB fallback**: when no snapshot exists for `(year, sort)` (e.g., a
future year not yet covered by backfill), the endpoint falls back to
`discoverMoviesByYear` and emits `console.warn("Fallback to TMDB
discover:", year, sort)`. **TMDB is no longer the primary source** —
fallback-only, expected to be rare. On snapshot hit the endpoint emits
`console.log("TopMovieRanking snapshot used:", year, sort)`.

Snapshot lifecycle, refresh policy, and the snapshot builder helper
(`lib/ranking-service.ts → getTopMoviesByYear`) are documented in
`DATABASE.md → TopMovieRanking` and the `ARCHITECTURE_DECISIONS.md`
ADR "DB-first ranking pipeline".

### `GET /api/movies/top-all-time` — session

All-time top movies, by rating or revenue. **Strictly DB-only**:
derived from `MediaItem` with no snapshot table involvement and no
TMDB calls. Rank is positional (1..N) from a deterministic SQL sort
with explicit tiebreakers (see `lib/ranking-service.ts → getTopMoviesAllTime`).

| | |
|---|---|
| Query | `sort=rating\|revenue`, `limit=10\|100\|500` (optional, default 100) |
| Errors | 400 invalid sort/limit, 401, 500 |
| Success | 200 `{ sort, items: TopMovieItem[] }` |

Response shape mirrors `top-by-year` minus the top-level `year` field.
Each `TopMovieItem.year` is still populated — extracted from
`MediaItem.releaseDate`. UI components consume the same item shape
across both endpoints.

`limit` allowlist on this endpoint is `{10, 100, 500}`. The 10/100
sizes mirror `top-by-year` (poster grid / vertical list); 500 is a
historical buffer-pool size kept on the contract — it was used by an
earlier Discover-page suggestions feature (since replaced by
`/api/trending`) and is preserved here so any future deeper-list need
(e.g. paginated Top 100+) doesn't require a new contract change.

No fallback path exists — empty `MediaItem` (or unmet vote-count floor)
returns `{ sort, items: [] }` rather than an error.

### `GET /api/series/top-by-decade` — session

Top TV series whose `first_air_date` falls within a decade, ranked by
rating. Reads `TopMovieRanking` rows where `mediaType='tv'` (the
historical movie-named table now also stores TV rankings) and joins
`MediaItem` for display fields. Strictly read-only — no `MediaItem` or
`UserMedia` rows are mutated.

| | |
|---|---|
| Query | `decade=YYYY` (must be in SUPPORTED_DECADES: 1950, 1960, …, 2020), `limit=10\|100` (optional, default 10) |
| Errors | 400 invalid/missing decade or limit, 401, **404 — no snapshot for the decade**, 500 |
| Success | 200 `{ decade: number, sort: 'rating', items: TopMovieItem[] }` |

Unlike `/api/movies/top-by-year`, there is **no TMDB fallback path** —
TV rankings are built upfront via `npm run backfill:tv-rankings`, and a
snapshot miss for a valid decade indicates a backfill gap rather than
an "unsupported year". The 404 response includes a hint to re-run the
backfill so operators don't paper over the gap with TMDB at runtime.

TV is rating-only (TMDB has no revenue data for series), so this
endpoint does not accept a `sort` query parameter.

`limit` allowlist `{10, 100}` mirrors `/api/movies/top-by-year`.

### `GET /api/series/top-all-time` — session

All-time top TV series by rating. **Strictly DB-only**: derived from
`MediaItem` where `mediaType='tv'` with no snapshot table involvement
and no TMDB calls. Rank is positional (1..N) from a deterministic SQL
sort with explicit tiebreakers.

| | |
|---|---|
| Query | `limit=10\|100\|500` (optional, default 100) |
| Errors | 400 invalid limit, 401, 500 |
| Success | 200 `{ sort: 'rating', items: TopMovieItem[] }` |

No `sort` query — TV is rating-only, so the parameter is implicit
server-side. `sort: 'rating'` is included in the response for symmetry
with the movie endpoint so UI components consume the same shape.

Per-mediaType vote-count floor: TV uses 1000 (vs movies' 5000) — the
TV corpus is ~16× smaller (one decade-bucket per decade vs one year ×
100+ years for movies), so a proportionally tighter cutoff still
excludes obscure series without emptying the list.

Empty corpus returns `{ sort: 'rating', items: [] }` rather than an
error.

## Media (catalog read-only)

### `GET /api/media/[mediaType]/[tmdbId]` — session

Read/preview endpoint that returns a `formatMediaItem` payload for any
TMDB title. Backed by `getOrCreateMediaItem`, so the catalog row gets
cached on first preview. Never creates `UserMedia`.

| | |
|---|---|
| Params | `mediaType ∈ {movie, tv}`, `tmdbId > 0` |
| Errors | 400 invalid params, 401, 404 (TMDB 404), 502 (any other failure - TMDB or the database; the handler has no 500) |
| Success | 200 `formatMediaItem(mediaItem, people)` — same field set as `formatUserMedia` but `inWatchList`, `inWishList`, `createdAt` are `false`/`null` |

The four routes below take the same two path parameters, checked after
the session (and, for recommendations, after the rate limit): `mediaType`
must be `movie` or `tv`, `tmdbId` a positive integer, otherwise `400`.
None of them creates a `MediaItem`: their caches are columns of an
existing row, and for a title with no row the data is fetched from TMDB
and not stored.

### `GET /api/media/[mediaType]/[tmdbId]/posters` - session

The posters TMDB has for a title, for the poster picker on `/nest` and
`/wishlist` (`components/poster-picker-modal.tsx`). Shared catalog data:
not wrapped in `noStore`; a `200` carries
`Cache-Control: private, max-age=86400, must-revalidate`.

| | |
|---|---|
| Source | `getPostersForMediaItem` (`lib/media-item-service.ts`): `MediaItem.postersJson`, served from the database for 150 days after `postersSyncedAt`; past that, or never filled, TMDB `/{movie\|tv}/{id}/images` and the list is written back. A TMDB 404 is stored as an empty list. Each poster of a stored list gets a fingerprint (`hash`, `rgb`) on the first open, by which the picker hides re-uploads |
| Errors | 400 `Invalid mediaType` / `Invalid tmdbId`, 401, 502 `Failed to fetch posters` (any other failure) |
| Success | 200 `{ posters: SlimPoster[] }` - `{ filePath, iso639_1, width, height, voteAverage, voteCount, hash?, rgb? }`, highest `voteAverage` first, then `voteCount`; may be empty |

### `GET /api/media/[mediaType]/[tmdbId]/backdrops` - session

The frames (backdrops without a language) TMDB has for a title, for
leafing through behind the details pane on `/nest` and `/wishlist`
(`components/backdrop-frames.tsx`). Shared catalog data: not wrapped in
`noStore`; a `200` carries
`Cache-Control: private, max-age=86400, must-revalidate`.

| | |
|---|---|
| Source | `getBackdropsForMediaItem`: `MediaItem.backdropsJson`, the same 150-day rule, TMDB call, empty list on a TMDB 404 and fingerprints (from `w300` thumbnails) as the posters |
| Errors | 400 `Invalid mediaType` / `Invalid tmdbId`, 401, 502 `Failed to fetch backdrops` (any other failure) |
| Success | 200 `{ backdrops: SlimPoster[] }` - only entries with `iso639_1: null`, in the posters' order; may be empty |

### `GET /api/media/[mediaType]/[tmdbId]/recommendations` - session

TMDB's "more like this" list for a title, with the caller's library
status on every item; behind the `recommendations` entry of the
DeepDive window (`components/deep-dive/deep-dive-modal.tsx`).
`Cache-Control: no-store` (`noStore`) - the items carry the account's
marks.

| | |
|---|---|
| Rate limit | 30 / minute / user (limit `recommendations`), checked before the parameters - every cache miss is a TMDB request |
| Source | `getRecommendationsForMediaItem`: `MediaItem.recommendationsJson`, 30-day TTL; past it, or never filled, TMDB `/{movie\|tv}/{id}/recommendations` (first page) and the list is written back. A TMDB 404 is stored as an empty list |
| Errors | 400 `Invalid mediaType - expected "movie" or "tv"` / `Invalid tmdbId - expected positive integer`; 401; 429; 502 `Failed to load recommendations` (any other failure); 503 the limit could not be checked |
| Success | 200 `{ sourceTmdbId, sourceMediaType, sourceTitle, items }` (`types/recommendations.ts`). `sourceTitle` is the catalog title, or `""` when the title has no `MediaItem` row. `items` keep TMDB's order: `{ tmdbId, mediaType, title, releaseDate, posterPath, voteAverage, voteCount, libraryStatus: { mediaItemId, userMediaId, inLibrary, inWatchList, inWishList } }` |

- Each item's own `mediaType` (from TMDB) decides its library status, so
  a movie and a series with the same TMDB id are never confused.
- Items whose `MediaItem` is soft-deleted are left out. `mediaItemId` is
  always `null`; `inLibrary` means "in the library and not in Wishlist".
- The handler maps a TMDB 404 to `404 "<mediaType> <tmdbId> not found on
  TMDb"`, but the helper already turns a TMDB 404 into an empty list, so
  a title TMDB does not know is answered `200` with `items: []`.
- No same-origin check: it is a `GET`.

### `GET /api/media/[mediaType]/[tmdbId]/watch-providers` - session

Where to watch a title (stream / rent / buy) in the caller's region;
read by `components/media-details.tsx`. `Cache-Control: no-store`
(`noStore`) - the answer is cut to the account's region (see "Cache
headers").

| | |
|---|---|
| Region | `User.region` (set by `PATCH /api/account/region`; `"UA"` if the user row is not found) |
| Source | `getWatchProvidersForMediaItem`: the full TMDB `/{movie\|tv}/{id}/watch/providers` answer for every region, in `MediaItem.watchProvidersJson`, 7-day TTL. A TMDB 404 is stored as `{ results: {} }` |
| Errors | 400 `Invalid mediaType` / `Invalid tmdbId`, 401, 502 `Failed to fetch watch providers` (the providers could not be loaded) |
| Success | 200 `{ region, providers }`. `providers` is the region's block cut to `{ link, flatrate?, rent?, buy? }` (TMDB's `ads` is dropped), or `null` when the region has no block or the block has no `link` - the page then hides the row |

The user's region is read before the `try` block: a database failure
there is not answered with the JSON error envelope.

## Collections (franchises)

TMDB collections ("franchises"), cached in the shared `MovieCollection`
table (`lib/movie-collection-service.ts`); the caller's own poster choice
is a `UserMovieCollection` row. Ids are TMDB collection ids.

### `GET /api/collections/[id]` - session

One franchise with its films and the caller's library status on each.
Read by the DeepDive window (`components/deep-dive/deep-dive-modal.tsx`),
the `/franchises` detail pane (`components/franchises/franchises-detail-pane.tsx`)
and `components/media-details.tsx` (only to decide whether to show the
franchise chip). `Cache-Control: no-store` (`noStore`).

| | |
|---|---|
| Param | `id` - a positive integer (`parseInt`) |
| Source | `getCollectionWithRefresh(id)`: the cached row, 30-day TTL; past it, or with no row, TMDB `/collection/{id}` and the row is written. A TMDB 404 soft-deletes a cached row |
| Errors | 400 `Invalid collection id`; 401; 404 `Collection <id> not found on TMDb` (TMDB 404, or the row is soft-deleted); 404 `Collection <id> is not available` (the row is hidden on purpose, `MovieCollection.hiddenReason`); 502 `Failed to fetch collection` (the fetch or the cache read failed) |
| Success | 200 `{ id, name, overview, posterPath, backdropPath, parts, upcomingParts }` |

- `parts` are the released films (a well-formed release date of today or
  earlier), `upcomingParts` the rest (a future, missing or malformed
  date). Each is `{ tmdbId, title, releaseDate, posterPath, voteAverage,
  libraryStatus: { mediaItemId, userMediaId, inLibrary, inWatchList,
  inWishList } }`; a film whose `MediaItem` is soft-deleted is left out,
  a film never imported has all-empty status. `inLibrary` means "in the
  library and not in Wishlist".
- A franchise with fewer than two released films is still a `200`;
  callers decide by `parts.length >= 2` whether to show it.
- `posterPath` is the caller's override when there is one, otherwise the
  cached default.
- The library-status and override reads after the fetch are not inside a
  `try` block: a database failure there is not answered with the JSON
  error envelope.

### `GET /api/collections/[id]/posters` - session

The posters TMDB has for a franchise, for the franchise poster picker
(`components/franchises/franchise-poster-picker-modal.tsx`). Shared
catalog data: not wrapped in `noStore`; a `200` carries
`Cache-Control: private, max-age=86400, must-revalidate`.

| | |
|---|---|
| Param | `id` - a positive integer |
| Source | `MovieCollection.postersJson`. A non-empty list is returned as it is. An empty list (TMDB has no other posters) is not refetched. A row never filled (`NULL`) is refetched from TMDB once (`getCollectionWithRefresh(id, { forceRefresh: true })`). When the list is empty, one entry is made from the franchise's cached `posterPath` (`iso639_1: null`), so the picker shows the current poster |
| Errors | 400 `Invalid collection id`; 401; 404 `Collection not found` (no cached row, a soft-deleted row, or TMDB answers 404 on the refetch - a franchise is not fetched from TMDB here for the first time); 502 `Failed to fetch posters` (any other failure) |
| Success | 200 `{ posters: SlimPoster[] }` - may be empty only when the franchise has no poster at all |

### `PATCH /api/collections/[id]/poster-override` - session

Sets or resets the caller's own poster for a franchise
(`UserMovieCollection.posterPathOverride`) - the franchise twin of
`posterPathOverride` in `PATCH /api/movies/[id]`. Caller:
`components/franchises/franchise-poster-picker-modal.tsx`.
`Cache-Control: no-store` (`noStore`).

| | |
|---|---|
| Body | `{ posterPath: string \| null }` - a TMDB file path (`/^\/[A-Za-z0-9._-]+$/`), or `null` to go back to the default. Anything else, a body that is not JSON included, is a 400 |
| Same-origin | yes, checked after the session (`401` comes first) |
| Errors | 400 `Invalid collection id` / `Invalid posterPath`; 401; 403; 404 `Collection not found` (no cached row, or a soft-deleted one); 500 `Failed to update` |
| Success | 200 `{ posterPath }` - the poster now in effect: the override, or after a reset the cached default |

A string upserts the caller's row; `null` deletes it (repeating a reset
is harmless). Only the caller's own row is touched, never
`MovieCollection`.

## People

### `GET /api/people/[id]` — session

Returns person + filmography for a TMDB person id.

- DB hit branch:
  - If `detailsSyncedAt === null` (prefilled / partial), **awaits**
    `refreshPersonCache` and re-reads. The first open of a prefilled
    row is therefore slower; concurrent first-opens share the in-flight
    promise.
  - If aged but complete (TTL exceeded), serves cached and triggers
    background refresh.
  - Credits: served from `PersonCredit` if `creditsSyncedAt` is set
    and rows exist; otherwise live-fetched from TMDB.
- TMDB fallback branch (no DB row): returns `source: "tmdb"`. Caller
  must `POST /api/people/import` to persist.

Each cast/crew item carries a `libraryStatus` object resolved against
the user's `UserMedia` (joined via `(mediaType, tmdbId)`).

| | |
|---|---|
| Errors | 400 invalid id, 401, 404 `Person not found` (the cached row is soft-deleted; a background refresh is started, so a person TMDB restores comes back) or `Person <id> not found on TMDb` (TMDB answers 404), 502 any other failure |
| Cache TTL | details 90 d; credits 30 d hot / 90 d cold (`lib/person-cache.ts`) |

### `POST /api/people/import` — session

Persist a TMDB person + their filmography into `Person`/`PersonCredit`.

- Body: `{ tmdbPersonId: number }` (a positive integer). Same-origin
  check (403).
- Idempotent: if `Person` exists, returns it without TMDB call
  (200 `{ person }`). A soft-deleted row is not returned as it is: it
  goes through the fetch below, and the upsert clears the mark.
- Cache miss: fetches `/person/{id}` and `/person/{id}/combined_credits`.
  Currently only the Person row is written; credits are populated by
  `refreshPersonCache` (called from `/api/people/[id]` flow).
  201 `{ person }`.
- Errors: 400 `Invalid tmdbPersonId`, 401, 403, 502 any failure (TMDB
  or the database).

> **Partially implemented**: the import route fetches credits but
> doesn't persist them in the same transaction — that responsibility
> currently sits with `refreshPersonCache`. The comment in
> `app/api/people/import/route.ts` says so: credits are fetched only to
> confirm they exist upstream, none are stored, and `creditsSyncedAt` is
> stamped now.

### `POST /api/people/search` — session

Hybrid search: local `Person` catalog first (diacritics-insensitive via
`normalizeSearchText`), TMDB fallback if local empty.

- Returns `{ source: "db"|"tmdb", results: [...] }`.
- Does **not** auto-import TMDB results — caller must hit `/import`.

### `POST /api/people/search-tmdb` — session

TMDB-only search. Used when the user wants a fresh remote query (e.g.
to find someone not yet in the local catalog). Returns up to 20
results with `popularity` and `knownFor` info.

### `GET /api/people/top` — session

Top Directors / Top Actors leaderboard. Computes the ranking from
`TopMovieRanking` × `PersonCredit` at request time, then caches the
result in process memory for 1 hour. **Strictly read-only** — no
catalog or `UserMedia` mutations.

| | |
|---|---|
| Query | `role=director\|actor` (required), `limit=1..50` (optional, default 20) |
| Errors | 400 invalid role / out-of-range limit, 401, 500 |
| Success | 200 `{ role, results: TopPerson[] }` |

`TopPerson` shape (from `lib/people-leaderboard.ts`):

- `id` — `Person.id` (cuid)
- `tmdbPersonId` — TMDB person id
- `name`, `profilePath`, `knownForDept`
- `score` — `SUM(101 - rank)` across all of the person's
  `TopMovieRanking` rows (rank 1 → 100 pts, rank 100 → 1 pt)
- `topAppearances` — distinct `(year, sort)` buckets the person
  appears in
- `bestRank` — minimum rank across all their ranked credits

Role semantics:

- `director` — strict `PersonCredit.job = 'Director'` (avoids
  Co-Director / 1st AD false positives that `department='Directing'`
  would catch)
- `actor` — `department='Acting'` OR the import-route variant
  (`department IS NULL AND character IS NOT NULL AND job IS NULL`)
  needed to match credits ingested via `/api/people/import` which
  store `department=NULL` but always carry a `character`

Cache: keyed by `${role}-${limit}`, 1-hour TTL, in-memory only. Cleared
naturally on hot-reload / server restart. Tests reset via
`_resetLeaderboardCacheForTests` (not a stable public API).

Used by `components/people-explorer.tsx` to render the default
leaderboard view when the search box is empty.

## Search

### `GET /api/search` — session

DB-first hybrid search. Local Postgres `pg_trgm`/`unaccent` index over
`MediaItem` is queried first; TMDB `/search/multi` is consulted only
when the local catalog returns fewer than `SUFFICIENT_LOCAL_HITS` (10).
Results from both sources are merged, deduped by `(mediaType, tmdbId)`,
and capped at `DESIRED_TOTAL` (24; originally 20). Logic lives in
`lib/media-search.ts` (`searchWithFallback`); the route is a thin
wrapper.

| | |
|---|---|
| Query | `query` (required, trimmed), `year` (optional 4-digit, malformed silently dropped) |
| Errors | 400 missing/whitespace query, 500 unexpected |
| Success | `{ source: 'db' \| 'mixed' \| 'tmdb', results: MediaSearchHit[] }` — up to 24 entries; local hits always first; `actors` field always `''` (preserves legacy slim shape) |

`source` indicator semantics:
- `db` — local results were sufficient, no TMDB call made (or TMDB failed and we fell back to local)
- `mixed` — local had some hits + TMDB called to fill in
- `tmdb` — local was empty, TMDB-only response

If TMDB throws (Step 1 retry budget exhausted, network down, etc.)
the handler returns whatever local hits exist with `source: 'db'`
rather than failing the whole request — graceful degradation over
hard 502.

> The handler checks the session itself (`getServerSession`, 401 on
> miss), like every other protected route. Originally it relied on the
> middleware JWT check alone - the one route that did; fixed 2026-11-23.

### `GET /api/trending` — session

Server-side proxy for TMDB's `/trending/all/week`. Powers the
"Trending this week" panel on `/discover` (`components/discover-trending.tsx`).
The client owns refresh cadence — the response is cached in
browser-local `localStorage` and re-fetched only when the user clicks
**Update** (locked to once per 12 h on the client). The server keeps the
list in process memory for 6 hours (`lib/trending-cache.ts`; requests
that miss at the same time share one TMDB call, a failed call is not
kept); `fetchedAt` is set on every answer, cached or not. No scheduled
job, no cron.

| | |
|---|---|
| Query | (none) |
| Errors | 401, 502 (TMDB failure) |
| Success | 200 `{ fetchedAt: number, items: Trending[] }` — up to 24 mixed movies + TV (the first two TMDB pages, deduped; originally one page and 20), slimmed to the fields `MovieCard` consumes; person results from TMDB are filtered out, missing `id`/`media_type` rows skipped. If either page fails the whole request is a 502 - a short list is never returned as complete |

`Trending[]` shape is a subset of `MovieFromSearch` — `id`, `tmdbId`,
`mediaType`, `title`, `overview`, `releaseDate`, `posterPath`, `poster`,
`tmdbRating`, `tmdbVoteCount`, `imdbRating`, `year`, `type`, `actors`,
`inWatchList`, `inWishList`. Library-status flags are returned as
`false` placeholders; the rendering surface decorates per-card status
from `existingIds`/`wishlistIds` it already holds.

## Error response shape

All handlers return `NextResponse.json({ error: string }, { status })`.
A few endpoints (`GET /api/movies` on Prisma failure) return `[]` with
500 to keep the client UI from breaking on render.

## Internal services

- `lib/tmdb.ts` — typed TMDB fetch helpers + `pickBestTrailer`.
- `lib/tmdb-enrichment.ts` — shared TMDB → MediaItem field extractors
  (revenue/budget/runtime/seasons/etc).
- `lib/people-names.ts` — format of the `director` / `writer` / `actors`
  strings in every `MovieFromSearch` / `formatMediaItem` payload: names
  joined with ` * ` (was `, ` before 2026-10-24; TMDb names contain
  commas). Clients split with `splitPeopleNames`, never on a comma.
- `lib/media-item-service.ts` — `getOrCreateMediaItem`,
  `enrichExistingMediaItem`, `syncPeopleCreditsForMediaItem`,
  `fetchPeopleForMedia[Batch]`, `formatMediaItem`,
  `getLibraryStatusByTmdbIds`.
- `lib/person-cache.ts` — `refreshPersonCache`, TTL helpers,
  `isRelevantCredit` (noise filter).
- `lib/rate-limit.ts` — the request limiter: keys (HMAC), verdicts,
  the `503` for a limit that cannot be checked, the cleanup timer;
  `lib/rate-limit-postgres.ts` — its PostgreSQL store (production).
- `lib/request-security.ts` — `isSameOrigin`, `forbiddenResponse`.
- `lib/mailer.ts` — SMTP wrapper used by the sign-in email and the account-deletion emails.

## Safe mutation boundary reference

- `UserMedia` mutation flows: `docs/agent-operations/TASK_PLAYBOOK.md`
- Shared catalog rules: `docs/agent-operations/CATALOG_MODEL.md`
