# Auth Setup

## 1. Overview

The project uses [NextAuth v4](https://next-auth.js.org/) with two sign-in methods. There are no passwords.

- **Email code** - a one-time 6-digit code and a sign-in link, delivered by email via SMTP; either one signs in, once, within 10 minutes
- **Google OAuth** — sign in with a Google account; verified email required

There is no separate sign-up: an address without an account gets one on its first sign-in.

Additional flows:

- **Account deletion** - confirmed by a link delivered by email via SMTP; the link works for 30 minutes
- **Session** - JWT strategy plus a row per sign-in in the `UserSession` table (30 days at most, 14 days idle, can be ended on the server). The table comes from the migration `add_user_sessions`; **without it nobody can sign in** - apply migrations before starting the app. (Originally "no session table required".)

Originally the first method was **Credentials** (email + password, bcrypt) with a token-based password reset by email; removed in stage 2 of the passwordless work (2026-11-23). How the current system behaves in detail: `docs/project-context/AUTH_AND_SECURITY.md`.

---

## 2. Environment Variables

Copy `.env.example` to `.env` and fill in the values below. The database
variables must be in `.env` (the Prisma CLI and Docker Compose read only
that file); the rest may live in `.env` or in `.env.local` - Next.js loads
both. Neither file is tracked by git. Which file holds what on the
development machine: `docs/project-context/AUTH_AND_SECURITY.md → Secrets
and environment files`.

### Database
| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string used at runtime |
| `DIRECT_URL` | PostgreSQL connection string used by `prisma migrate`; the same as `DATABASE_URL` unless a pooler sits in front. Required - the schema declares it |
| `POSTGRES_PASSWORD` | Local Docker database only: the password `docker-compose.yml` gives a NEW database volume. Must equal the one inside the two URLs |

### NextAuth
| Variable | Purpose |
|---|---|
| `NEXTAUTH_SECRET` | Secret used to sign JWTs — generate with `openssl rand -base64 32` |
| `NEXTAUTH_URL` | Canonical URL of the app, e.g. `http://localhost:3000` |

### Google OAuth
| Variable | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID` | OAuth 2.0 client ID from Google Cloud Console |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 client secret |

### SMTP / Sign-in and account emails
| Variable | Purpose |
|---|---|
| `SMTP_HOST` | SMTP server hostname |
| `SMTP_PORT` | SMTP port (typically `587` for TLS, `465` for SSL) |
| `SMTP_USER` | SMTP login username |
| `SMTP_PASS` | SMTP login password |
| `FROM_EMAIL` | Sender address shown in the sign-in and account emails |

### Rate limiting
| Variable | Purpose |
|---|---|
| `RATE_LIMIT_STORE` | Where the request limits are counted. `postgres` - the application's own database, **required in production**; `memory` - this process only, the default outside production; `redis` - the older store, not accepted in production |
| `RATE_LIMIT_KEY_SECRET` | Secret for the keys of the limiter (HMAC-SHA-256). Required with `postgres`: at least 32 characters, not the value of `NEXTAUTH_SECRET`, the same on every instance |
| `REDIS_URL` | Redis connection URL — required only when `RATE_LIMIT_STORE=redis` |

### Client address
| Variable | Purpose |
|---|---|
| `CLIENT_IP_TRUST` | Whose word about a visitor's network address is believed: `none` (nothing stands in front of the app - the default outside production), `proxy-address` or `entry-secret`. **Required in production** |
| `TRUSTED_PROXY_ADDRESSES`, `TRUSTED_PROXY_HEADER` | Only with `proxy-address`: the addresses or CIDR blocks of the reverse proxy, and the one header it overwrites with the visitor's address (`x-real-ip` or `x-movienest-client-ip`) |
| `TRUSTED_ENTRY_SECRET`, `TRUSTED_ENTRY_SECRET_PREVIOUS` | Only with `entry-secret`: the secret the entry point sends in `x-movienest-entry-secret` (at least 32 characters), and the previous one while it is being changed |

The rules: `docs/project-context/AUTH_AND_SECURITY.md → Client address`.

### App origin
| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_APP_URL` | Browser-facing origin used for CORS and same-origin protection |

---

## 3. Local Development Setup

**Always required:**
- `DATABASE_URL`, `DIRECT_URL`, `POSTGRES_PASSWORD` - the local PostgreSQL in Docker; see `.env.postgresql.example`
- `NEXTAUTH_SECRET` — any random string works locally

**Optional locally (required in production):**
- `NEXTAUTH_URL` — defaults to `http://localhost:3000` in NextAuth if unset
- `NEXT_PUBLIC_APP_URL` — falls back to `http://localhost:3000` in middleware if unset
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` — only needed if testing Google sign-in locally
- SMTP vars - not needed to sign in locally: with `npm run dev` the sign-in code is also printed to the server console, and a failed send does not fail the request. Needed to test real delivery and to test account deletion (its confirmation link is only ever emailed)

**Rate limiting:** defaults to `memory` store when `RATE_LIMIT_STORE` is unset. Counters are process-local and reset on server restart. No extra service and no migration is needed for local development. (Production requires `postgres` - `docs/project-context/AUTH_AND_SECURITY.md → Rate limiting`.) The limits counted per IP use the address of the connection, which only the app's own server knows: start the app with `npm run dev` (or `npm start`), not with a bare `next dev` - there asking for a sign-in code answers "temporarily unavailable". No client-address variable is needed locally.

**Database:** PostgreSQL 16 in Docker (SQLite was dropped in April 2026). Once after cloning, with the three variables above set:

```bash
npm run db:start            # starts the container from docker-compose.yml
npm run db:migrate          # creates the tables (prisma migrate deploy)
```

`prisma generate` runs by itself on `npm install`. Never run `prisma migrate reset` against a database that holds real data.

---

## 4. Google OAuth Setup

1. Go to [Google Cloud Console](https://console.cloud.google.com/) → APIs & Services → Credentials
2. Create an **OAuth 2.0 Client ID** with application type **Web application**
3. Add the following to **Authorized redirect URIs**:
   - Local: `http://localhost:3000/api/auth/callback/google`
   - Production: `https://yourdomain.com/api/auth/callback/google`
4. Copy the Client ID and Client Secret into your `.env`

**Testing vs Production mode:**
- In Testing mode, only explicitly added Google accounts can sign in. Sufficient for development.
- Switch to Production mode before going live so any Google account can authenticate. This requires Google's OAuth consent screen to be configured and may require app verification depending on requested scopes.

**Audience:**
- Use **External** if the app is public-facing.
- Use **Internal** only if the app is restricted to users within a Google Workspace organization.

**Google accounts on addresses Google does not host:** a Google account whose address is neither Gmail nor Google Workspace is asked, on its first sign-in, to confirm the address with a code sent by email. For those users Google sign-in needs working email too (section 5).

---

## 5. Email Setup (Sign-In Codes and Account Emails)

Emails are sent with Nodemailer (`lib/mailer.ts`) from the templates in `emails/`:

- the sign-in email (`sign-in-code.html`) - a 6-digit code and a link. Only hashes of the code and of the link token are stored in the database
- the "confirm account deletion" link (`delete-account-confirm.html`)
- the "account deleted" notice (`account-deleted.html`)

**Email is on the critical path.** In production, without working SMTP nobody without a linked Google account can sign in, and nobody can delete an account.

**Supported SMTP providers:** any standard SMTP service — Mailgun, SendGrid, Postmark, Amazon SES, Zoho, or a self-hosted server.

**If SMTP is not configured locally:** the mailer initializes lazily, so the server starts normally. With `npm run dev` asking for a sign-in code still works - the code is printed to the server console. Requesting account deletion answers `502 Email failed`. In production the SMTP variables are required at startup (`lib/env.ts`).

---

## 6. Production Checklist

- [ ] Point `DATABASE_URL` and `DIRECT_URL` at the production PostgreSQL, with credentials of its own (never a local password)
- [ ] Run `npm run db:migrate` against the production database (a build does not apply migrations)
- [ ] Set `NEXTAUTH_SECRET` to a cryptographically random value (`openssl rand -base64 32`)
- [ ] Set `NEXTAUTH_URL` to the production domain, e.g. `https://yourdomain.com`
- [ ] Set `NEXT_PUBLIC_APP_URL` to the same production domain
- [ ] Add the production redirect URI to Google Cloud Console OAuth credentials
- [ ] Switch Google OAuth consent screen to Production mode if not already done
- [ ] Configure SMTP vars with a transactional email provider and check that the sign-in email reaches the Inbox - sign-in depends on it (`docs/PRE_PRODUCTION_CHECKLIST.md` §9)
- [ ] Set `RATE_LIMIT_STORE=postgres` and a new `RATE_LIMIT_KEY_SECRET`, and apply the migration `add_rate_limit_counters` before the code starts - required: a production server serves nothing otherwise (`docs/PRE_PRODUCTION_CHECKLIST.md` §5.3)
- [ ] Start the app with `npm start` (`node server.js`), never `next start`; set `CLIENT_IP_TRUST` and what its mode needs; verify the trusted entry point on the real hosting - no public start before that (`docs/PRE_PRODUCTION_CHECKLIST.md` §5.4)

---

## 7. Security Notes

- **Email normalization** - emails are normalized (lowercase, Gmail alias/dot collapsing) and stored in `emailNormalized` when the account is created. Sign-in by emailed code and Google sign-in both look an existing account up by it, so one mailbox does not end up with two accounts.
- **Sign-in codes and links** - never stored in the clear: the code is kept as an HMAC under a key derived from `NEXTAUTH_SECRET`, the link token as a SHA-256 hash. One pending sign-in per address; a new email replaces the previous one. Redeeming the code or the link deletes the row in one transaction with finding or creating the user, so each email works once. 10 minutes lifetime, 5 tries per code, 15 tries per hour per address.
- **Rate limiting** - asking for a sign-in email is limited by IP and by normalized address, redeeming a code by IP, the account-deletion email by user. In production the counters are kept in PostgreSQL, shared by all instances, and a limit that cannot be checked refuses the request. The IP address is the address of the connection, or what a proxy or an entry point named in the settings reports - never a header the visitor can send (`docs/project-context/AUTH_AND_SECURITY.md → Client address`).
- **Same-origin protection** - every state-changing endpoint (the sign-in email request, the account endpoints, every library mutation) rejects requests with a mismatched `Origin` header, reducing cross-site submission risk.
- **Environment validation** — `lib/env.ts` validates all required variables at startup via Next.js's `instrumentation.ts` hook. With a missing or wrong required variable a production server serves nothing: every request is answered 500 and the reason is in its log (the process itself keeps running).
