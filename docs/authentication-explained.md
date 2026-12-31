# Authentication in Movie Nest - how it really works

This document explains how sign-in and sessions work in the project, in plain language, for a reader who is new to it. Everything described is taken from the current code, not from general theory. The detailed security reference is an internal document and is not part of this repository.

---

## 1. What the project uses for authentication

| Component | Role in the project |
|---|---|
| **NextAuth 4** | The coordinator: runs the two sign-in providers, handles the Google callback, writes the encrypted session cookie, serves `/api/auth/*` |
| **`email-code` provider** (a NextAuth Credentials provider without a password) | Redeems the 6-digit code or the link from the sign-in email (`lib/auth/email-signin.ts`) |
| **Google provider** (through NextAuth) | Sign-in with a Google account; asks only for `openid email profile` |
| **Session registry** (`UserSession` table, `lib/auth/sessions.ts`) | One row per sign-in. Decides on every read whether a session is still valid |
| **Prisma + PostgreSQL** | Users, Google links, pending email sign-ins, the session registry, request-limit counters |
| **`lib/mailer.ts`** (Nodemailer) | Sends the sign-in email and the account-deletion emails, only over TLS |
| **`lib/mail-budget.ts`** | The limit on emails for the whole site; every email takes a place in it first |
| **`proxy.ts`** | Next.js 16's name for middleware: a first filter on every request |
| **Request limits** (`lib/rate-limit.ts`) | Against code guessing and email spam; the counters live in PostgreSQL in production |

**Important distinctions:**

- **There are no passwords.** No password column, no password reset, no bcrypt. There is no separate sign-up either: an address that has no account gets one on its first successful sign-in.
- **JWT strategy plus a registry.** NextAuth keeps the session in an encrypted token inside a cookie. The token carries the user id, the id of the session's registry row (`sid`) and the nickname. The cookie alone is not enough: the row it names must still exist and still be valid.
- **Session cookie** - `next-auth.session-token`, or `__Secure-next-auth.session-token` (with the Secure flag) when the site runs over https. HttpOnly and SameSite=Lax, as NextAuth sets them by default. The browser sends it with every request.
- **The proxy is not the check.** `proxy.ts` only decodes the cookie. Whether the session is still good is decided by the server code that reads the session, and that always asks the registry.

---

## 2. The overall logical chain of authentication

```
The user opens /login
        │
        ├── Email → POST /api/email-signin/request → one email: a 6-digit code + a link
        │         │
        │         ├── the code, typed on /login ──────────────┐
        │         └── the link → /login/link → "Sign in" ─────┤
        │                                                     ▼
        │                 signIn("email-code") → authorize() redeems the code or the link
        │                                        (a new address gets an account here)
        │
        └── "Continue with Google" → Google → /api/auth/callback/google
                  → signIn callback (for some addresses: confirm with the emailed code first)
                                                              │
                                                              ▼
        jwt callback: one UserSession row per sign-in, its id goes into the token
                                                              │
                                                              ▼
The encrypted cookie is written (the session lasts 30 days at most, 14 days without activity)
        │
        ▼
The user opens a protected page or API
        │
        ├── proxy.ts decodes the cookie (getToken)
        │       no cookie → a page: redirect to /login, an API: 401
        │
        └── getServerSession() → the session callback asks the registry
                valid      → the request goes on
                ended      → no session; a page goes through /session-expired (cookie removed)
                no answer  → no access, the cookie is kept, it works again when the database is back

Log out
        └── DELETE /api/account/sessions/current (the row is deleted)
                → only then NextAuth clears the cookie
```

---

## 3. Sign-in with an emailed code or link

1. The user types an email on `/login` and presses "Send code".
2. `POST /api/email-signin/request` (public, same-origin check):
   - counts the request against the limit per network address, before its body is read (table below);
   - refuses anything that is not one plain email address (`readEmailAddress` in `lib/email-address.ts`) with `400`;
   - counts it against the limit per mailbox;
   - takes a place in the limit on emails for the whole site. Without one it stops here, and the code and the link of an earlier email keep working;
   - stores one `EmailSignIn` row for the mailbox. A new request replaces the code and the link in place, so an earlier email stops working;
   - emails a 6-digit code and a link to `/login/link?token=...`. If the address already has an account, the email goes to the account's stored address;
   - answers the same way whether the address has an account or not.
3. The user redeems **either** of the two:
   - the code, typed on `/login` → `signIn("email-code", { email, code })`;
   - the link: `/login/link` shows a "Sign in" button, and only pressing it calls `signIn("email-code", { token })`.
4. NextAuth runs `authorize` of the `email-code` provider in `lib/auth.ts`:
   - checks the per-network-address limit for code and link entries;
   - redeems the row (`lib/auth/email-signin.ts`);
   - finds the account by the normalized address, then by the exact address (case-insensitive). No account → one is created, with `emailVerified` set;
   - returns `{ id, email }`. The `jwt` callback then creates the session (section 6).
5. The browser goes to the `callbackUrl` or to `/auth/redirect`, which always forwards to `/nest`.

"Normalized" means lowercase and trimmed, with an international domain in its ASCII form (`xn--...`); for Gmail also without dots and `+tag`, with `googlemail.com` turned into `gmail.com` (`normalizeEmail` in `lib/utils.ts`).

| Rule | Value |
|---|---|
| Code | 6 digits |
| Lifetime of the code and the link | 10 minutes |
| Tries per code | 5 |
| Tries per address, counted across re-sent codes | 15 within a one-hour window |
| Sign-in emails per mailbox | 5 per hour |
| Sign-in emails per network address | 10 per hour |
| Code or link entries per network address | 20 per 15 minutes |

- **A GET never signs anyone in.** Opening the link only shows a page with a button; the session is created by the button's POST. A mail scanner that opens links neither signs in nor uses the link up.
- **One attempt, two ways in.** The code and the link redeem the same row, and redeeming deletes it: using one switches the other off.
- **Single use, also under load.** Redeeming is a conditional DELETE in one transaction with finding or creating the account. Of many simultaneous requests exactly one wins. If the account step fails, the row comes back and the same code can be tried again.
- **A try is reserved before the code is compared** (a conditional UPDATE), so parallel requests cannot get more than 5 tries for one code.
- **Asking for a new code does not buy new guesses.** At 15 tries in the window no code is accepted and no new code is issued until the window has passed. The link from an email already received still works: it cannot be guessed, so no tries are counted for it.
- **Nothing usable is stored.** The code is kept as an HMAC-SHA-256 under a key derived from `NEXTAUTH_SECRET`, salted with the address (six digits could be brute-forced from a plain hash). The link token is 256 random bits, kept as a SHA-256 hash.
- **Only fixed error names leave `authorize` for the browser:** `EmailCodeInvalid`, `EmailCodeExpired`, `EmailCodeLocked`, `EmailLinkInvalid`, `EmailLinkExpired`, `RateLimit`, `SignInUnavailable`. Anything unexpected, such as a database error, becomes `SignInUnavailable`; our line in the log says what kind of error it was and where it arose, and outside development never has its text (`docs/MONITORING.md`).

**The answers of `POST /api/email-signin/request`:** `200` - the email was sent (in development also when the send failed, see section 11); `400` - the body is not JSON or is larger than 16 KB, or the email is not one plain address (the limit per network address has counted the request, the one per mailbox has not); `403` - another site; `429` - a limit is used up, or too many wrong codes, with `Retry-After` and a countdown in the form when the time is known; `502` - the email could not be sent; `503` - the limits could not be checked, or the site sends no more emails for now; nothing was sent; `500` - anything unexpected. A request whose email certainly never reached the mail server is given back to the per-mailbox limit and to the site's; the per-network-address limit keeps it in every case.

---

## 4. Sign-in with Google

1. The user clicks "Continue with Google" → `signIn("google")` → Google's consent page → `/api/auth/callback/google`.
2. NextAuth exchanges the authorization code (with its `state` and PKCE checks) and reads the Google profile.
3. The `signIn` callback in `lib/auth.ts` decides, in this order:
   - **The browser still carries a session cookie** - any cookie NextAuth would read the session from, valid or not → redirect to `/session-expired`; nothing is linked, created or signed in. Without this NextAuth would link the new Google account to whatever user the cookie names. `/session-expired` then deals with the cookie: a valid session goes into the app, an ended one loses the cookie and lands on `/login`.
   - **Google has not confirmed the email** (`email_verified`) → refused; the user lands on `/login?error=AccessDenied`.
   - **The Google account is already known** - matched on its permanent id `sub`, never on the email → signed in.
   - **Google does not host the address** → redirect to `/login?email=...&googleLink=...`: the address must first be confirmed with the emailed code (section 5). This redirect creates no user and no session.
   - **Google hosts the address** (`@gmail.com`, `@googlemail.com`, or a Google Workspace account whose `hd` claim matches the address's domain) → an existing account for the address (found by the exact address, then by the normalized one) is joined: one transaction creates the Google link and fills an empty `emailVerified`. With no account, NextAuth's adapter creates the user (with `emailNormalized` and `emailVerified` set) and the link.

   If one of these checks fails with an error, the user lands on `/login?error=SignInUnavailable`, reads "Temporarily unavailable" and is not signed in. Only that name goes into the address; our line in the log (`[auth] Google sign-in could not be checked`) describes the error in the same way as after a code (section 3). A database that does not answer at all is noticed earlier: NextAuth looks for the Google account before it calls `signIn`, and that failure ends as its own fixed name, `/login?error=Callback`.
4. The `jwt` callback creates the session row - the same as after a code.

| Situation | What happens |
|---|---|
| The Google account is already linked (any address) | Signs in at once |
| Gmail, or Workspace with a matching `hd`, first sign-in | Signs in at once: creates the account, or joins the one that exists for the address |
| Any other address, first sign-in | The address is confirmed with the emailed code; then the account is created if needed and Google is linked |

**Why other addresses need the code.** For an address Google does not host, `email_verified` only says that the address was confirmed at some point - the mailbox may have changed hands since. Without the code, someone could create or join an account on an address they no longer own.

**No Google tokens are stored.** The adapter's `linkAccount` is replaced in `lib/auth.ts`, so an `Account` row holds only the link: `userId`, `type`, `provider`, `providerAccountId`. The app never calls a Google API on a user's behalf, and the scopes are only `openid email profile` - no access to Gmail, Drive or any other Google service.

---

## 5. How a Google account gets linked

There is no "link Google" or "unlink Google" button. A Google account is linked - an `Account` row is created for its `sub` - the first time it is used to sign in:

| Case | Where the link is created |
|---|---|
| Google hosts the address, an account already exists | In the `signIn` callback |
| Google hosts the address, no account yet | By NextAuth's adapter, together with the new user |
| Google does not host the address | Right after the address is confirmed with the emailed code (`linkPendingGoogleAccount`, `lib/auth/google-pending.ts`) |

**The confirmation for the third case:**

1. The `signIn` callback builds a signed token: the Google `sub`, bound to the normalized address, valid for 15 minutes. It is stateless - an HMAC-SHA-256 under a key derived from `NEXTAUTH_SECRET` for this purpose only.
2. `/login` opens with the address fixed and the note "One more step". The token is kept in the browser's `localStorage`, so the emailed link, opened in a new tab of the same browser, finds it too.
3. When the code or the link is redeemed, the browser hands the token over as `googleLink`. The code (or the link) signs the user in; after that the link is created only if the token is genuine, fresh, issued for the very mailbox that was just proven, and the `sub` is not linked to anyone else. This step never fails the sign-in: if no link is made, the next Google sign-in asks again.
4. **The token is never put into the email.** If the emailed link carried it, the owner of a mailbox pressing "Sign in" in an email they did not ask for would link a stranger's Google account to their own. Linking takes both the browser that went through Google and proof of the mailbox.

**Rules:**

- One Google account belongs to one user (`@@unique([provider, providerAccountId])` on `Account`).
- Nothing is ever linked on the strength of a session cookie, so a second Google account cannot be added while signed in.
- A link cannot be removed on its own. Deleting the account removes it (cascade).

---

## 6. How sessions work - the session registry

**One row per sign-in.** NextAuth passes `user` to the `jwt` callback only at sign-in - by code, by link or with Google. At that moment the callback creates a `UserSession` row and writes its id into the token as `sid`. Later refreshes of the token create nothing. If the row cannot be stored, the sign-in fails.

**Two limits, both kept in the row, not in the cookie** (NextAuth renews the cookie by itself; its expiry date is not what ends a session):

- 30 days after the sign-in, whatever the activity (`expiresAt`, written once).
- 14 days without activity (`lastActiveAt`). It is written at most once per 5 minutes, so a session can end up to 5 minutes earlier than exactly 14 days after the last request - never later.

**Checked on every read.** Each time server code reads the session, the `session` callback calls `checkSession(sid, id)`. The answer is never remembered, so ending a session takes effect from the next request on. The database gets 3 seconds to answer.

| The registry says | What the app does | The cookie |
|---|---|---|
| valid | `session.user` gets `id` and `nickname` | Kept |
| ended (row gone, expired, idle, another user's, or a token without `sid`) | No session | Removed - by `/api/auth/session`, or by `/session-expired` for pages |
| could not be asked (database down, or silent for 3 s) | No session: nobody is let in | **Kept** - the same session works again when the database answers |

The third case deliberately does not throw: NextAuth deletes the cookie on any throw from the callback, and a short database restart would sign out everybody.

**Housekeeping.** The rows of sessions that ended on their own are deleted at most once an hour per server process (after a failed run, five minutes later), set off by a valid session read. There is no scheduler, and the check does not depend on it.

**The device.** At sign-in two words are taken from the User-Agent - the operating system and the browser, from fixed lists (`lib/auth/device-label.ts`). The User-Agent string itself, the IP address and the location are not stored.

| Situation | What happens |
|---|---|
| The user closed the browser and came back | Still signed in while the row is valid |
| 30 days after the sign-in | The session ends, even if it was used every day |
| One user on two devices | Two rows, two independent sessions, both listed in Settings |
| A session is ended on the server | Its row is deleted; it is refused from the next request on |
| The account is deleted | All its rows are deleted with it (cascade) |
| `NEXTAUTH_SECRET` is changed | No old cookie decodes any more - everybody signs in again |

**How different parts of the app read the session:**

| Where | How | What it does |
|---|---|---|
| `proxy.ts` | `getToken()` | Decodes the cookie only; does not ask the registry |
| API routes | `getSessionUserId()` | Calls `getServerSession(authOptions)`, which runs the `session` callback, so the registry is asked. On a miss: `401` |
| The `(app)` layout and the pages under it | `requireUserId()` | The same question. On a miss: redirect to `/session-expired` |
| Client components | `useSession()` | Reads `/api/auth/session` - the same callback |
| Session routes, `/session-expired`, the sign-out gate, account deletion | `readSessionState()` | Tells "ended" from "could not be checked"; hands the route the user id and the session id |

The `sid` is never copied onto the session object that `getServerSession()` and `useSession()` return, so it does not reach the browser.

---

## 7. Managing and ending sessions

**Log out** (the header menu) is two steps, in this order (`lib/log-out.ts`):

1. `DELETE /api/account/sessions/current` - the server ends the session named in this browser's own cookie; the request carries no id. `200` = it is over (or already was), `401` = no cookie that decodes, `403` = another site, `503` = it could not be confirmed.
2. Only after `200` or `401` does NextAuth's `signOut()` clear the cookie.

On a `503` or no answer nothing is cleared, and the message "Sign-out not confirmed" offers to try again. NextAuth's sign-out alone is not used for this because it clears the cookie whatever happened on the server.

**Settings → Security → "Active sessions":**

- `GET /api/account/sessions` - the account's valid sessions (two device words, when created, last activity, which one is current) and their count.
- "Sign out" on a row (never on the current one) → `DELETE /api/account/sessions/[id]`. `200` - ended; `404` - no such session of this user (somebody else's id gets the same answer); `409` - this is the current session, use Log out.
- "Sign out from all devices" → `DELETE /api/account/sessions` ends every session, the current one included; after its `200` NextAuth's `signOut()` clears the cookie and the browser goes to `/login`.
- Whose sessions they are is never taken from the request: the user and the current session come from the caller's own cookie, and the registry is always asked for an id and its user together.
- A `503` means "unknown", never "ended" and never "still active"; the list is read again.

**NextAuth's own sign-out endpoint** still exists, but cannot end or hide a live session. A `GET` of `/api/auth/signout` is sent to `/nest`. A `POST` first passes a gate (`lib/auth/sign-out-gate.ts`): a valid session → `409`; the registry cannot be asked → `503`; an ended session or none → NextAuth checks its CSRF token and clears the leftover cookie.

**`/session-expired`** (`app/session-expired/route.ts`) is where pages send a cookie the server did not accept. A valid session goes back into the app; an ended one loses its cookie (plain, `__Secure-` and chunked) and goes to `/login`; one that could not be checked gets a `503` page and keeps its cookie. The proxy always lets this address through. It is needed because the proxy, which only decodes the cookie, would otherwise bounce such a visitor between `/login` and the app.

---

## 8. Account deletion

Deletion belongs to the sign-in story because it asks for the same kind of proof: control of the mailbox.

1. Settings → Danger Zone → "Delete Account" → "Send confirmation email" → `POST /api/account/delete/request` (session, same-origin). Limits: 3 per hour per account and 3 per hour per mailbox. It emails a link to `/settings/delete-account?token=...` to the account's stored address, and deletes and stores nothing. If the email cannot be sent, the answer is `502`; when the site sends no more emails for now, or a limit could not be checked, it is `503`. There is no way to delete an account without this email.
2. The page checks the token at once and shows the confirmation button. A visitor who is not signed in goes to `/login` and comes back after signing in.
3. The button sends `{ token }` to `POST /api/account/delete`, which checks everything again at that moment and deletes the user.

**The token** (`lib/auth/delete-token.ts`): stateless, `base64url([userId, issuedAt]) + "." + HMAC-SHA-256`, under a key derived from `NEXTAUTH_SECRET` for this purpose only. The MAC also covers the account's current email, which is not put into the URL. It is valid for 30 minutes and only for the signed-in user it was issued to.

| Situation | Answer, nothing deleted |
|---|---|
| The link is older than 30 minutes | `400 Confirmation link expired` |
| The token is tampered with, or the account's email changed since | `400 Confirmation link invalid` |
| Signed in as another user | `400 Confirmation link is for another account` |
| No token in the request | `400 Email confirmation required` |
| The account is already gone, also when another confirmation at the same moment was first | `401 Unauthorized` |
| The session could not be checked | `503`, the cookie is kept |

**What a deletion does.** It is a hard delete - nothing can be restored. Deleting the `User` row removes by cascade its `Account` rows (the Google link), its `UserSession` rows (every session on every device ends) and its library rows (`UserMedia`, `UserMovieCollection`). A notice email is sent on a best-effort basis: it needs a place in the site's limit like every email, and without one the deletion stands all the same. It may also never be sent when the process stops right after the deletion. The success answer also removes this browser's session cookie; an error leaves the cookie alone, although the session on the server may already be deleted with the account.

**When the end of the deletion is reported as an error,** the app asks the database what happened before it answers. If the outcome stays unknown, a second attempt shows it once the database answers again; while the failure lasts, it may end the same way. The answers: `docs/project-context/API_FLOW.md`, "Account deletion".

---

## 9. Prisma tables involved in authentication

| Table | What it holds for sign-in |
|---|---|
| `User` | The account: `email` (unique), `emailNormalized` (unique; the canonical form used for lookups) and `emailVerified` (filled in the first time the mailbox is proven - by the code, the link, or Google on an address Google hosts). No password column |
| `Account` | The link to a Google account: `userId`, `type`, `provider`, `providerAccountId` (Google's `sub`). Unique per `(provider, providerAccountId)`, deleted with the user, no token columns |
| `UserSession` | The session registry: `id`, `userId`, `os`, `browser`, `createdAt`, `expiresAt` (`createdAt` + 30 days, written once), `lastActiveAt`. Deleted with the user. No row = no access. Not named `Session` on purpose: that is the name the NextAuth Prisma adapter expects for its own database sessions |
| `EmailSignIn` | One pending email sign-in per mailbox (`emailNormalized` is unique): the address the email went to, `codeHash`, `tokenHash` (unique), `attempts`, `windowAttempts`, `windowStartedAt`, `expiresAt`, `createdAt`. Not tied to a `User` - the address may not have an account yet. A successful sign-in deletes the row; expired rows older than 24 hours are swept when a new code is issued |
| `RateLimitCounter` | The request-limit counters: `keyHash` (an HMAC-SHA-256 of the limit's name and the identifier, under `RATE_LIMIT_KEY_SECRET`), `scope` (the limit's name), `count`, `windowEndsAt`. No IP address, email address or user id is stored as it is. Read and written with raw SQL only; rows whose window has ended are removed by a timer in each server process |

There is no `PasswordReset`, `Session` or `VerificationToken` table.

---

## 10. Which security mechanisms are implemented

**Two checks for every protected request.** `proxy.ts` stops requests without a session cookie (`401` for an API, a redirect to `/login?callbackUrl=...` for a page). Then the page or the API route checks the session itself through the registry: every API route outside `/api/auth`, `/api/email-signin` and `/api/health` answers `401` without a session on its own, not only through the proxy. The first check is cheap and keeps visitors without a cookie out; only the second one can know that a session has ended. A page is checked by its layout and again by itself (section 12).

**Same-origin check.** The app's own routes described here that change something (the sign-in email request, the session routes, account deletion) compare the `Origin` header with `NEXT_PUBLIC_APP_URL` and answer `403` for another site, and for a request without the header, which no browser sends (`lib/request-security.ts`). The address is read when the server starts, not when it is built (`lib/app-url.ts`); with a wrong one a production server serves nothing. NextAuth's own POST actions - starting a sign-in, redeeming a code or link, signing out - require NextAuth's CSRF token instead.

**Request limits in PostgreSQL.** In production `RATE_LIMIT_STORE` must be `postgres` (`lib/env.ts`): one counter per key, shared by all instances and kept across restarts. Fixed windows: a refused request never makes the wait longer. If a limit cannot be checked, the request is refused (`503`, or `SignInUnavailable` for a code or link) - never let through. `RATE_LIMIT_KEY_SECRET` must be at least 32 characters and differ from `NEXTAUTH_SECRET`.

**A limit on emails for the whole site** (`lib/mail-budget.ts`, `MAIL_DAILY_LIMIT`): one counter in the same table, 24 hours from the first email, `0` stops all mail. The place is taken before the send, so requests at the same moment cannot go over the limit; it comes back only when the mail server was certainly never told the recipient. How the number follows from the mail provider's quota: `docs/ARCHITECTURE_DECISIONS.md`, "One limit on emails for the whole site". Google sign-in on an address Google hosts sends no email and is not touched by it.

**The caller's network address** is worked out in one place, `lib/client-ip.ts`, from the connection address that `server.js` records. Headers such as `X-Forwarded-For` are never read; a proxy in front of the app is trusted only as configured (`CLIENT_IP_TRUST`). An IPv6 caller is counted per /64. When no trustworthy address can be established, the limited request is refused rather than counted under a shared key.

**Hashed codes and tokens.** Sign-in codes are stored as keyed HMACs, link tokens as SHA-256 hashes (section 3). The pending Google token and the deletion token are signed with keys derived from `NEXTAUTH_SECRET`, one per purpose, so a token of one kind never passes as another, and a NextAuth session token passes as none of them.

**No account enumeration.** The sign-in email request answers the same way for an address with an account and one without, and the account lookups do the same database work in both cases.

**A Google account joins an account only on proof of the mailbox** - Google hosts the address, or the address is confirmed with the emailed code in the browser that went through Google (sections 4 and 5). No linking through a session cookie.

**Safe redirects after sign-in.** `callbackUrl` is followed only when it is a path on this site (`lib/safe-callback-url.ts`): absolute URLs and `//host` are rejected.

**Little is stored or exposed.** Google's tokens are not stored; sessions keep two device words, not the User-Agent or an IP address; the session id stays on the server. `/login/link` and `/settings/delete-account`, whose URLs carry a token, send no `Referer`.

**Mail only over TLS** (`lib/mailer.ts`): TLS from the first byte on port 465, required STARTTLS on any other port, no fallback to plain text.

---

## 11. Current limitations and important nuances

**Email delivery is on the critical path.** If outgoing mail fails, nobody who relies on the emailed code can sign in, a first Google sign-in on an address Google does not host cannot be finished, and no account can be deleted. The routes answer `502` rather than pretend the email was sent. The same holds, with `503`, while the site's own limit on emails is closed.

**The database is a single dependency.** The session registry and the request limits both live in PostgreSQL. When it does not answer, nobody is let in - but nobody is signed out either, and the same sessions work again once it is back.

**No multi-factor authentication.** Sign-in rests on one factor: control of the mailbox, or of the Google account.

**A Google link cannot be removed on its own,** and a second Google account cannot be added to an account. Only deleting the account removes the link.

**Changing `NEXTAUTH_SECRET` resets a lot at once:** every session cookie, every emailed code that is still pending (not the link) and every signed token - a pending Google sign-in, a deletion link - stop working.

**Ending a session does not stop a request that is already running.** A request that passed its check a moment earlier finishes normally; everything that starts afterwards is refused.

**The device words are approximate.** For example, an iPad in Safari presents itself as a Mac and is listed as "macOS".

**Development only:** with `NODE_ENV=development` the sign-in code is also printed to the server console, and a failed send does not fail the request. Never in production.

---

## 12. Where a request is sent

`proxy.ts` runs first, on every page and API request. It knows three lists: `PUBLIC_API_ROUTES` (API routes that need no session cookie: `/api/auth/*`, `/api/email-signin/*`, `/api/health`), `authOnlyPublicPaths` (`/`, `/login` and what lies under it - pages a signed-in visitor is sent away from) and `allPublicPaths` (`/`, `/login`, `/terms`, `/privacy`, `/session-expired` - everything a visitor without a cookie may open). Everything else needs a session cookie. For `/api/*` the proxy also answers the browser's preflight requests and names `NEXT_PUBLIC_APP_URL` as the one allowed origin.

| What happens | Who decides | Where it leads |
|---|---|---|
| A sign-in succeeds | the sign-in form | `callbackUrl` if it is a path on this site, else `/auth/redirect` |
| `/auth/redirect` | the page | `/nest`, always |
| A visitor with a session cookie opens `/`, `/login` or `/login/link` | the proxy | `/auth/redirect` |
| A visitor without a session cookie opens a protected page | the proxy | `/login?callbackUrl=<the page>` - back to the page after the sign-in. This is also how the emailed deletion link works for someone who is not signed in |
| A request without a session cookie reaches a protected API route | the proxy | `401`, no redirect |
| A session cookie is present but the server did not accept it | the `(app)` layout and `requireUserId()` | `/session-expired` (section 7): ended → the cookie is removed, then `/login`; could not be checked → a `503` page, the cookie is kept; still valid → back into the app |
| A request answers `401` in Settings → Security | the page (`leaveThroughSessionExpired()`) | `/session-expired`, which decides as above |
| The title search on `/discover` or a list on `/top-movies` answers `401` | the person: the page stays and offers "Sign in" (`leaveThroughSessionExpired()`) | `/session-expired`, which decides as above |
| "Continue with Google" in a browser that carries a session cookie | the `signIn` callback | `/session-expired`; nothing is linked or signed in (section 4) |
| A first Google sign-in on an address Google does not host | the `signIn` callback | `/login?email=...&googleLink=...` - the address is confirmed with the emailed code first (section 5) |
| Google did not confirm the email, or NextAuth refused the sign-in | NextAuth | `/login?error=<name>`; the page shows a message and removes the parameter |
| Log out | `lib/log-out.ts`, after the server ended the session | `/`. Not confirmed (`503`, no answer): no redirect, nothing cleared |
| Sign out from all devices | `lib/log-out.ts`, after the server ended every session | `/login`. Not confirmed: no redirect, nothing cleared |
| The account is deleted | the confirmation page, after the success answer | `/?deleted=true`, by a full page load; the answer has already removed the cookie |
| `/signup`, `/forgot-password`, `/reset-password`, `/verify-email`, `/login/code` | `next.config.js → redirects()`, before the proxy | `/login`, query string kept. These pages no longer exist |
| `/transfer` | the proxy | `/nest` - the import page is not offered in the interface yet |

**Why a cookie that was not accepted goes through `/session-expired` and not straight to `/login`.** The proxy only decodes the cookie. A cookie of a session that has ended still decodes, so the proxy would treat the visitor as signed in and send them away from `/login` - back into the app, which refuses them again. `/session-expired` is the one place that removes such a cookie, and the proxy lets it through whatever the cookie is.

**Why a page checks the session although its layout already did.** Next.js does not render a layout again on a navigation inside the app. A session that ended after the layout's check would otherwise still be served every page reached by a link. So every page under `app/(app)` calls `requireUserId()` as its first statement, whether or not it needs the user id, and a test fails for a page without it (`__tests__/integration/app-pages-session-guard.test.ts`).

---

## 13. A short summary in plain words

Sign-in in the project is built on **NextAuth** and has no passwords. A person proves control of their mailbox with a **6-digit code or a link** from an email - both redeem the same single-use row, live 10 minutes and are stored only as hashes - or signs in with **Google**. A Google account is linked on its first use; for an address Google does not host, the address is confirmed with the emailed code first. Every sign-in creates one row in the **session registry**, and its id travels inside an **encrypted cookie**. The cookie alone is not enough: every server-side read of the session asks the registry, so a session ends as soon as its row is deleted - by **Log out**, by signing it out in Settings or with **"Sign out from all devices"**, by **account deletion** - or when its **30 days** (14 days without activity) are over. `proxy.ts` is only a first filter. Request limits are counted in **PostgreSQL**, and when anything cannot be checked the answer is "no access", never "let through".
