# Routing

```
Source of truth: proxy.ts
```

```
This file does NOT define behavior handled by the other routing/page document.

ROUTING.md defines access control and redirects only.

PAGES.md defines UI logic and data loading only.
```

> Source: `app/` (Next.js App Router with `(public)` and `(app)` layout
> groups), `proxy.ts`, `components/app-shell.tsx`, `app/(app)/layout.tsx`.
> Auth/protection rules live in `proxy.ts` and the `(app)` layout
> guard — see `AUTH_AND_SECURITY.md` for details.

## Route classification

### Public (no auth required)

| Path | File | Purpose |
|---|---|---|
| `/` | `app/(public)/page.tsx` | Landing page, hero, "how it works" (rendered on request; the other public pages are static) |
| `/login` | `app/(public)/login/page.tsx` | The single sign-in page: emailed code or Google. A new address gets an account on its first sign-in. Also finishes a Google sign-in on an address Google does not host (`?email=…&googleLink=…`) |
| `/login/link` | `app/(public)/login/link/page.tsx` | Landing page of the link in the sign-in email (`?token=…`); a button finishes the sign-in |
| `/terms` | `app/(public)/terms/page.tsx` | Terms of Service |
| `/privacy` | `app/(public)/privacy/page.tsx` | Privacy Policy |

Retired paths: `/signup`, `/forgot-password`, `/reset-password`,
`/verify-email` and `/login/code` have no page any more.
`next.config.js → redirects()` sends each of them to `/login` (temporary
redirect, query string kept) before the middleware runs. Originally they
were the password sign-up, password reset, email confirmation and
emailed-code pages; removed in stage 2 of the passwordless work
(2026-11-23).

### Public-but-redirect-if-authed

`/` and `/login` redirect authenticated users to `/auth/redirect`
(see middleware `authOnlyPublicPaths`). The other public paths stay
accessible while logged in. The rule is a prefix match, so `/login/link`
is public and bounces signed-in visitors the same way
without its own middleware entry.

### Protected (session required)

| Path | File | Purpose |
|---|---|---|
| `/auth/redirect` | `app/(app)/auth/redirect/page.tsx` | Post-login landing: always redirects to `/nest` |
| `/session-expired` | `app/session-expired/route.ts` (route handler, no UI) | Where a session cookie the server did not accept is dealt with. A session that has ended: the cookie is deleted, then `/login`. A session that could not be checked because the database did not answer: `503` with a short notice, the cookie is left alone. A still-valid session is sent to `/auth/redirect` untouched. **The proxy lets this address through in every case** (it is in `allPublicPaths`, since 2026-11-27): gated, a cookie that does not decode would never reach the handler that removes it. A visitor without any cookie is sent to `/login` by the handler itself. Both redirects are a relative `Location` (`/login`, `/auth/redirect`): the handler builds no address, so they stay on the address the visitor uses, also behind a proxy (since 2026-12-05; originally absolute, from the server's own origin - `KNOWN_ISSUES.md`) |
| `/nest` | `app/(app)/nest/page.tsx` | Nest (UserMedia where `inWishList: false`) |
| `/wishlist` | `app/(app)/wishlist/page.tsx` | Wishlist (UserMedia where `inWishList: true`) |
| `/discover` | `app/(app)/discover/page.tsx` | TMDB search, add to library |
| `/people` | `app/(app)/people/page.tsx` | People search & filmography |
| `/top-movies` | `app/(app)/top-movies/page.tsx` | Top movies by year (rating/revenue) |
| `/franchises` | `app/(app)/franchises/page.tsx` | Franchises (movie collections): list + details of the selected one |
| `/guide` | `app/(app)/guide/page.tsx` | In-app feature guide |
| `/settings` | `app/(app)/settings/page.tsx` | Account settings, danger zone |
| `/settings/delete-account` | `app/(app)/settings/delete-account/page.tsx` | Landing page of the emailed "confirm account deletion" link (`?token=…`); every account deletes through it |
| `/transfer` | `app/(app)/transfer/page.tsx` | Import/Export workspace — **not offered in the interface yet** (see below). |

Authentication for all protected URLs is enforced twice. The layout
`app/(app)/layout.tsx` runs `getServerSession(authOptions)` before any
child page renders, and a miss redirects to `/session-expired`. But a
layout is not rendered again on a navigation inside the app, so **every
page under `app/(app)` also calls `requireUserId()`**
(`lib/auth/require-user.ts`) as its first statement - the pages that
need the user id (`nest`, `wishlist`, `franchises`, `settings`,
`settings/delete-account`) and the ones that do not (`discover`,
`guide`, `people`, `top-movies`, `transfer`).
`__tests__/integration/app-pages-session-guard.test.ts` fails for a page
without it. (Originally the second group had no check of its own and was
served to a session revoked a minute earlier; it shows no account data,
but it had no business answering.)

### 404

`app/not-found.tsx` — no special routing logic; falls through Next.js's
default not-found mechanism.

## API routes

All under `app/api/`. See `API_FLOW.md` for full request/response details.

### Public API (no JWT required)

| Path | File |
|---|---|
| `/api/auth/[...nextauth]` | `app/api/auth/[...nextauth]/route.ts` |
| `/api/email-signin/request` | `app/api/email-signin/request/route.ts` |

> Listed in `PUBLIC_API_ROUTES` constant in `proxy.ts` as the
> prefixes `/api/auth` and `/api/email-signin`.

### Protected API (JWT enforced by middleware)

| Path | File | Methods |
|---|---|---|
| `/api/account/delete` | `app/api/account/delete/route.ts` | POST |
| `/api/account/sessions` | `app/api/account/sessions/route.ts` | GET (the caller's active sessions), DELETE ("sign out from all devices") |
| `/api/account/sessions/[id]` | `app/api/account/sessions/[id]/route.ts` | DELETE (one other session of the caller) |
| `/api/account/sessions/current` | `app/api/account/sessions/current/route.ts` | DELETE (step 1 of Log out) |
| `/api/account/nickname` | `app/api/account/nickname/route.ts` | PATCH |
| `/api/account/region` | `app/api/account/region/route.ts` | PATCH (country used for "where to watch") |
| `/api/collections/[id]` | `app/api/collections/[id]/route.ts` | GET (franchise details) |
| `/api/collections/[id]/posters` | `app/api/collections/[id]/posters/route.ts` | GET |
| `/api/collections/[id]/poster-override` | `app/api/collections/[id]/poster-override/route.ts` | PATCH (per-user poster choice) |
| `/api/media/[mediaType]/[tmdbId]/posters` | `app/api/media/[mediaType]/[tmdbId]/posters/route.ts` | GET |
| `/api/media/[mediaType]/[tmdbId]/backdrops` | `app/api/media/[mediaType]/[tmdbId]/backdrops/route.ts` | GET (frames for leafing behind the details pane) |
| `/api/media/[mediaType]/[tmdbId]/recommendations` | `app/api/media/[mediaType]/[tmdbId]/recommendations/route.ts` | GET ("More like this") |
| `/api/media/[mediaType]/[tmdbId]/watch-providers` | `app/api/media/[mediaType]/[tmdbId]/watch-providers/route.ts` | GET |
| `/api/movies/bulk-import/preview` | `app/api/movies/bulk-import/preview/route.ts` | POST (Transfer page, see `BULK_IMPORT.md`) |
| `/api/movies/bulk-import` | `app/api/movies/bulk-import/route.ts` | POST (Transfer page, see `BULK_IMPORT.md`) |
| `/api/account/delete/request` | `app/api/account/delete/request/route.ts` | POST (emails the deletion confirmation link; the same for every account) |
| `/api/movies` | `app/api/movies/route.ts` | GET (default returns full library; `?summary=1` returns slim `{id, inWishList}[]` for surfaces that only need library-status badges, e.g. /discover), POST |
| `/api/movies/[id]` | `app/api/movies/[id]/route.ts` | GET (full row for the details pane), PATCH, DELETE |
| `/api/movies/watchlist` | `app/api/movies/watchlist/route.ts` | PATCH (bulk-toggle `inWatchList` across all rows of a page; no `ids` — selective subsets go through `/sync`) |
| `/api/movies/watchlist/sync` | `app/api/movies/watchlist/sync/route.ts` | POST (atomic add+remove diff for multi-select Edit Watchlist; library ids translated to `UserMedia.id` server-side via two `tmdbId IN (...)` lookups split by `mediaType`; `MAX_TOTAL = 50000`) |
| `/api/movies/move/bulk` | `app/api/movies/move/bulk/route.ts` | POST (Bulk Move between Nest ↔ Wishlist; flips `inWishList` only, `inWatchList` is left untouched; same id-translation pattern as `/sync`; `MAX_IDS = 50000`) |
| `/api/movies/top-by-year` | `app/api/movies/top-by-year/route.ts` | GET (DB-first via `getTopMoviesByYear`; TMDB discover only on snapshot miss) |
| `/api/movies/top-all-time` | `app/api/movies/top-all-time/route.ts` | GET (DB-only via `getTopMoviesAllTime`; `limit ∈ {10, 100, 500}`) |
| `/api/series/top-by-decade` | `app/api/series/top-by-decade/route.ts` | GET (DB-only via `getTopMoviesByYear` with `mediaType='tv'`; no TMDB fallback; `decade` must be in `SUPPORTED_DECADES`) |
| `/api/series/top-all-time` | `app/api/series/top-all-time/route.ts` | GET (DB-only via `getTopMoviesAllTime` with `mediaType='tv'`; rating-only, no `sort` param; `limit ∈ {10, 100, 500}`) |
| `/api/media/[mediaType]/[tmdbId]` | `app/api/media/[mediaType]/[tmdbId]/route.ts` | GET |
| `/api/people/import` | `app/api/people/import/route.ts` | POST |
| `/api/people/[id]` | `app/api/people/[id]/route.ts` | GET |
| `/api/people/search` | `app/api/people/search/route.ts` | POST |
| `/api/people/search-tmdb` | `app/api/people/search-tmdb/route.ts` | POST |
| `/api/people/top` | `app/api/people/top/route.ts` | GET (Top Directors / Top Actors leaderboard; 1 h in-memory cache via `lib/people-leaderboard.ts`) |
| `/api/search` | `app/api/search/route.ts` | GET — DB-first via `lib/media-search.ts` (`pg_trgm`/`unaccent` index); TMDB `/search/multi` only as fallback when local hits < `SUFFICIENT_LOCAL_HITS`. Returns `{ source, results }` envelope, up to 24 deduped hits |
| `/api/trending` | `app/api/trending/route.ts` | GET (TMDB `/trending/all/week` proxy; mixed movie+TV, up to 24 items; client owns refresh cadence via localStorage in `components/discover-trending.tsx`) |

> Originally the public list also had `/api/signup`,
> `/api/forgot-password`, `/api/reset-password`, `/api/verify-email` and
> `/api/verify-email/resend`, and the protected list had
> `/api/account/link/google` (with its `/callback`) and
> `/api/account/unlink/google`. Removed in stage 2 of the passwordless
> work (2026-11-23).

## Middleware logic (`proxy.ts`)

> Next.js 16 renamed the "middleware" file convention to "proxy": the file
> is `proxy.ts` and exports `proxy()`. It was `middleware.ts` /
> `middleware()` until the upgrade on 2026-11-23; only the names changed,
> the logic below is the same. A proxy runs on the Node.js runtime. This
> document keeps saying "middleware" for the concept.

Matcher:

```ts
matcher: [
  '/api/:path*',
  '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
]
```

Decision tree:

```
request
  │
  ├── /api/...
  │     ├── OPTIONS → 204 + CORS
  │     ├── public API (allowlisted) → next() + CORS
  │     └── otherwise → require JWT
  │             ├── JWT present → next() + CORS
  │             └── missing → 401 JSON
  │
  └── page request
        ├── public path + has token → redirect to /auth/redirect
        ├── private path + no token → redirect to /login?callbackUrl=...
        └── otherwise → next()
```

`ALLOWED_ORIGIN` for CORS comes from `NEXT_PUBLIC_APP_URL`. In production
this is required (the env validator throws otherwise).

## Redirect logic

| Trigger | From | To |
|---|---|---|
| Login success | `/login` (`signIn` returns) | `callbackUrl` if same-origin path, else `/auth/redirect` |
| Authed visits `/`, `/login` (or `/login/link`) | middleware | `/auth/redirect` |
| Anyone visits `/signup`, `/forgot-password`, `/reset-password`, `/verify-email`, `/login/code` | `next.config.js → redirects()`, before the middleware | `/login`, query string kept (temporary redirect) |
| Google sign-in on an address Google does not host | Google `signIn` callback in `lib/auth.ts` | `/login?email=…&googleLink=…` - the address is confirmed with the emailed code first |
| `/auth/redirect` | `app/(app)/auth/redirect/page.tsx` | `/nest`, always |
| Anyone visits `/transfer` (or `/transfer/*`) | middleware | `/nest` - the Import/Export page is not offered in the interface yet: it has no nav item and no empty-state "Bulk import" link. |
| Unauthed visits any protected path | middleware | `/login?callbackUrl=<original>` |
| Session cookie present but not accepted | `app/(app)/layout.tsx` and `requireUserId()` → `redirect()` | `/session-expired`. An ended session (revoked, expired, account deleted): the cookie is deleted, then `/login`. A session that could not be checked (database down): `503`, cookie kept. (Originally straight to `/login`; with a revoked-but-decodable cookie that loops, because the proxy sends "signed-in" visitors away from `/login`.) |
| Logout (`logOut()` from `Header`) | `lib/log-out.ts`: the server ends the session, then NextAuth clears the cookie | `/` (homepage). When the server step is not confirmed (`503`, no answer): no redirect, nothing cleared, a "couldn't confirm the sign-out" message with "Try again" |
| Sign out from all devices (`logOutEverywhere()` from Settings → Security) | `lib/log-out.ts`: the server ends every session of the account, then NextAuth clears this browser's cookie | `/login`. Not confirmed (`503`, no answer): no redirect, nothing cleared, a "couldn't confirm" message. This browser's session already over (`401`): `/session-expired`, which removes the dead cookie → `/login` |
| `401` from the session list or from ending a session (Settings → Security) | `leaveThroughSessionExpired()` in `lib/log-out.ts` | `/session-expired` - it decides: ended → cookie deleted, `/login`; could not be checked → `503`, cookie kept |
| "Continue with Google" in a browser that carries a session cookie | the `signIn` callback in `lib/auth.ts` returns the address instead of processing the return from Google | `/session-expired` - a valid session ends in the app, an ended one loses its cookie and lands on `/login`, an uncheckable one gets `503`. Nothing is linked or signed in (`AUTH_AND_SECURITY.md → Account linking (Google)`) |
| Account deletion | `delete-account-confirm.tsx` (after the emailed link) | `/?deleted=true`, by a full page load once `POST /api/account/delete` succeeded. That answer has already removed the session cookie; there is no sign-out call |
| Anonymous visitor opens the emailed deletion link | middleware | `/login?callbackUrl=/settings/delete-account?token=…` → back to the confirmation page after sign-in |

Login `callbackUrl` is sanitized by `lib/safe-callback-url.ts` (used by
the code form, the `/login/link` page and the sign-in email route; the
Google button applies the same rule inline) —
must start with `/` and not `//` to prevent open-redirect to off-site URLs.

## Layout structure

The `app/` tree uses **layout groups** (`(public)` and `(app)`) to
encode the public/protected boundary in the file system. Layout groups
don't add URL segments — the parens are filesystem-only — so all URLs
remain at their original paths.

```
app/
├── layout.tsx              # ROOT: <html>, <body>, <Providers>, <Toaster>, {children}
├── not-found.tsx           # global 404
├── globals.css
├── providers.tsx           # SessionProvider + ThemeProvider + AnimationProvider
├── api/                    # all API routes (untouched by layout grouping)
├── session-expired/route.ts # /session-expired (deletes a dead session cookie)
│
├── (public)/               # public route group
│   ├── layout.tsx          # passthrough: return <>{children}</>
│   ├── page.tsx            # /
│   ├── login/page.tsx      # /login       (emailed code + Google)
│   ├── login/link/page.tsx # /login/link  (emailed link)
│   ├── terms/page.tsx
│   └── privacy/page.tsx
│
└── (app)/                  # protected route group
    ├── layout.tsx          # SERVER guard: getServerSession → redirect("/session-expired"); renders <AppShell>
    ├── auth/redirect/page.tsx
    ├── nest/page.tsx (+ loading.tsx)
    ├── wishlist/page.tsx (+ loading.tsx)
    ├── discover/page.tsx (+ loading.tsx)
    ├── people/page.tsx (+ loading.tsx)
    ├── top-movies/page.tsx
    ├── franchises/page.tsx
    ├── guide/page.tsx (+ loading.tsx)
    ├── settings/page.tsx
    └── settings/delete-account/page.tsx
```

### Render chains

**Public URL** (e.g. `/login`):

```
app/layout.tsx
  └ app/(public)/layout.tsx        # passthrough — bare children
      └ <page>.tsx                  # page-managed chrome (or none)
```

**Protected URL** (e.g. `/nest`):

```
app/layout.tsx
  └ app/(app)/layout.tsx            # async: getServerSession guard, then <AppShell>
      └ <page>.tsx                  # rendered inside the shell
```

### `<AppShell>` (`components/app-shell.tsx`)

Client component owning the app-mode chrome:

- `<Header />` at top (navigation, theme toggle, user dropdown)
- Theme-aware background gradient over `/backgrounds/option10.avif`
  (light vs dark variants via `useTheme()`, gated on `mounted` to
  avoid SSR/CSR overlay flash)
- Content slot: `<div className="flex-1 overflow-hidden">{children}</div>`
- `<Footer />` at bottom

Lives outside the route tree on purpose so it can be a pure client
component (uses `useState`, `useEffect`, `useTheme`). The `(app)`
layout is server-side (handles auth), then renders `<AppShell>` as
its single child.

There is no path allowlist anymore — chrome decision is encoded in
the file system. Adding a new protected page = drop a `page.tsx`
under `app/(app)/<route>/`. It automatically inherits the auth guard
+ chrome.

## Loading states

`loading.tsx` files are present for: `nest`, `wishlist`, `discover`,
`guide`, `people`. Used by Next.js streaming to show a skeleton while
the server component fetches.

## Login & logout behavior

**Login** (`app/(public)/login/page.tsx`):

- Email code: `<EmailCodeSignIn />` calls
  `signIn("email-code", { redirect: false, email, code })`. On success
  it does a full navigation (`window.location.assign`) to `callbackUrl`
  or `/auth/redirect`, so the new session cookie reaches the server.
  `/login/link` does the same with `{ token }`. Errors of this flow are
  shown inline in the form.
- Google: `<GoogleAuthButton />` calls
  `signIn("google", { callbackUrl })` with the sanitized `callbackUrl`
  from the query, else `/auth/redirect`.
- A sign-in that NextAuth refuses with a redirect (e.g. Google did not
  confirm the email) lands back at `/login?error=<code>` and surfaces
  via toast. The page has texts for `AccessDenied`,
  `OAuthAccountNotLinked` and `RateLimit`, and a generic one for
  anything else. Error param is wiped from URL after toast fires.

**Logout** (`components/header.tsx → handleLogout`):

- `logOut("/")` from `lib/log-out.ts`: first `DELETE
  /api/account/sessions/current`, and only after its 200 NextAuth's
  `signOut({ callbackUrl: "/" })`. On a `503` or no answer nothing is
  cleared and a "couldn't confirm the sign-out" message with "Try again"
  is shown (`AUTH_AND_SECURITY.md → Log out`).
- `setTheme("dark")` (forces dark mode for the public homepage) - once
  the server has ended the session, before the page is left

## Path constants worth knowing

| Constant | Where | Value |
|---|---|---|
| `routes` (header nav) | `components/header.tsx` | Navbar entries shown to authed users |
| `PUBLIC_API_ROUTES` | `proxy.ts` | API allowlist |
| `authOnlyPublicPaths` | `proxy.ts` | `['/', '/login']` — redirect authed away |
| `allPublicPaths` | `proxy.ts` | All paths anonymous can reach: `['/', '/login', '/terms', '/privacy']` |
| `redirects()` | `next.config.js` | Retired auth pages → `/login` |
| `MIN_YEAR` / `MAX_YEAR` | `app/api/movies/top-by-year/route.ts` | Year range guard |

> The pre-migration `APP_ROUTES` allowlist (in the deleted
> `components/app-layout.tsx`) is gone — the `(app)` route group encodes
> the chrome decision in the file system instead (`app/(app)/layout.tsx`
> renders the chrome from `components/app-shell.tsx`).
