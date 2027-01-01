# AI Development Guidelines

> The rules of the code: invariants, contracts, layers, the database,
> authentication and security, TMDb, failure paths, new infrastructure.
> They sit on top of whatever the task asks for. When in doubt, follow the
> most conservative interpretation.
>
> The rules of the work - scope, checks, tests, comments, documentation,
> reports, commits - are in `AGENTS.md` and are not repeated here.
>
> Section numbers are stable, because documents and code comments cite
> them (§ 8, § 15, § 17). The numbers 2 and 10 to 14 are not used.

---

## Hard invariants

These cannot be violated without an explicit, reviewed migration plan.
Treat them as the bedrock of the system:

1. **Never change a Prisma uniqueness constraint without a migration.**
   Specifically: `MediaItem (@@unique[tmdbId, mediaType])`,
   `UserMedia (@@unique[userId, mediaItemId])`,
   `Person (tmdbPersonId @unique)`,
   `PersonCredit (tmdbCreditId @unique)`,
   `Account (@@unique[provider, providerAccountId])`.
2. **MediaItem identity = `(tmdbId, mediaType)`.** Never look up by
   `tmdbId` alone; never write rows without `mediaType`.
3. **UserMedia identity = `(userId, mediaItemId)`.** One row per
   user/title pair.
4. **`PersonCredit.mediaId` is a TMDB id, not `MediaItem.id`.** It can
   reference titles that aren't in `MediaItem` yet — joining at read
   time is the correct pattern.
5. **A session is a NextAuth JWT cookie plus its row in the
   `UserSession` registry - and the registry decides.** The `jwt`
   callback creates the row when a person signs in and writes its id
   into the token (`sid`); the `session` callback asks
   `checkSession()` on every read, so a session that was ended on the
   server stops working at the next request. Learn who is signed in
   through `getSessionUserId()` (API routes) / `requireUserId()` (pages)
   only - `lib/auth/require-user.ts`, the one place that calls
   `getServerSession`. Never trust
   the cookie alone, never remember the registry's answer, never add a
   second place that says a session is valid, and never switch to
   NextAuth's database sessions (they do not work with the Credentials
   provider behind the emailed code). A registry that cannot be asked
   is NOT a sign-out: the `session` callback must not throw then.
   → `AUTH_AND_SECURITY.md → Session architecture`
6. **Shared catalog must never become user-scoped.** `MediaItem`,
   `Person`, `PersonCredit` carry no per-user fields. Per-user state
   lives only in user-owned tables (`UserMedia`, `UserMovieCollection`).
7. **Accounts, their user ids, Google links and the library survive
   every migration.** No change of architecture - of authentication,
   sessions, the identity model or the schema - may lose an existing
   `User` (its `id` included), an `Account` row (the Google link) or
   anything of a user's library (`UserMedia`, collections), or leave
   two accounts where there was one. The conditions: § 17.

If a task appears to require violating any of these, stop and surface
the conflict before writing code.

## Terminology contract

Use these names exactly:

- `MediaItem` — shared catalog entity
- `UserMedia` — user-library edge
- `Person` — shared person cache entry
- `PersonCredit` — cached filmography row
- **Nest** — the personal collection, not a watch history
- **Wishlist** — planned-to-watch queue. **UI label: "Planned"** —
  every user-visible string says "Planned" ("Add to Planned",
  "In Planned"); code, routes (`/wishlist`), API and DB (`inWishList`)
  keep the name `wishlist`. Don't put "Wishlist" in UI text.

No synonyms ("collection", "library entry", "catalog item").

---

## 1. Understand before you change

- **Trace the data path.** For any feature, follow it through the layers:
  page → component → API route → `lib/*` service → Prisma → external
  (TMDB / SMTP).
- **Find and reuse existing helpers** before writing new ones. Especially:
  - `lib/media-item-service.ts` — `getOrCreateMediaItem`,
    `formatMediaItem`, `fetchPeopleForMedia[Batch]`,
    `getLibraryStatusByTmdbIds`.
  - `lib/tmdb.ts` and `lib/tmdb-enrichment.ts` — every TMDB call.
  - `lib/auth.ts`, `lib/request-security.ts`, `lib/rate-limit.ts` for
    auth-adjacent work.
  - `lib/search-normalization.ts` for diacritics-insensitive search in a
    list that is already in the browser; a search in the database does it
    in SQL (`DATABASE.md`, "The catalog as a search corpus").
  - `hooks/`, `components/ui/*`, Radix primitives for UI building blocks.

## 3. Layer ownership

Each layer has a defined responsibility:

| Layer | Responsibility |
|---|---|
| pages / components | UI rendering and interaction only |
| API routes | validation, authorization, orchestration |
| `lib/*` services | business logic |
| Prisma | data persistence only |
| external adapters | integration boundaries (TMDB, SMTP) |

Don't move responsibilities between layers without explanation.

## 4. Follow existing patterns

- **Naming**: TypeScript camelCase for functions/variables, PascalCase
  for components/types. Files kebab-case in `components/`, camelCase
  in `lib/`.
- **Imports**: use the `@/` alias.
- **Server vs client components**: server components do data loading
  + redirects; client components handle interactivity.
- **API responses** use `NextResponse.json({...}, { status })`. Errors
  use `{ error: string }`.
- **Identifiers**: outward "movie ids" are `tmdb-{mediaType}-{n}`
  (`lib/library-id.ts`); internal keys are `(tmdbId, mediaType)`.
- **Async DB reads** prefer `findUnique` with composite-unique objects
  over `findFirst`+`where`.

---

## Contract stability

A "contract" = anything an external caller (UI, API client, another
layer) depends on: response shapes, status codes, ordering, navigation,
session payload, Prisma include/select projections, route protection.

**Confirmation required** before changing:

- `proxy.ts` — public route allowlists, JWT enforcement, redirects
- `lib/auth.ts` — NextAuth callbacks (`jwt`, `session`, `signIn`),
  session structure, cookie config
- Public API route contracts (`/api/email-signin/request`,
  `/api/auth/*`, `/api/health`)
- Prisma schema (any field, relation, cascade, or unique constraint)
- Authorization checks, same-origin enforcement, rate limits
- Request → response shape of any auth/security route

**Mention in report** when changing (no pre-confirmation needed):

- Internal API response shape (e.g. `/api/movies/*`, `/api/people/*`,
  `/api/media/*`) — describe the diff and update all mappers (see
  Mapper synchronization below)
- Sort / ordering of list endpoints
- Pagination behavior (today: full dataset; if introducing limits,
  flag it)
- Prisma `include` / `select` projections — UI mappers depend on them
- UI behavior: button actions, modal flows, toast messages, empty
  states, loading indicators, navigation, form validation,
  accessibility (labels, aria, keyboard, focus)
- Server ↔ client component boundary moves
- Filter / placement semantics (Nest, Wishlist, Watchlist, `inLibrary`,
  `inWishList`, `inWatchList`)
- Caching strategy, enrichment timing, redirect timing

**Never** weaken error handling: don't swap specific errors for
generic, don't drop status-code distinctions, don't expose stack
traces / DB errors / secrets.

### Mapper synchronization

When `MediaItem` shape changes, update **both** of these together:

- `formatMediaItem` in `lib/media-item-service.ts` — TMDB-first
  catalog projection used by `/api/media/[mediaType]/[tmdbId]`.
- `lib/format-user-media.ts` — single source for the
  `UserMedia + MediaItem → MovieFromSearch` projection. Two exports:
  `formatUserMedia` (full payload, used by every `/api/movies*` route)
  and `formatUserMediaSlim` (slim payload, used by `/nest` and
  `/wishlist` server components for the initial page load).

Fields added to Prisma models do not automatically reach the UI;
either include them in the slim shape (if needed for filters / sort /
search) or rely on the lazy-load via `GET /api/movies/[id]` (which
returns the full shape).

### Silent behavior change prevention

If a change modifies behavior without changing types, schema, or API
contracts, **explicitly describe the behavioral difference** in the
report (different sorting, filtering, enrichment timing, caching
triggers, redirect timing, placement defaults).

---

## 5. Service layer & catalog rules

- **Database access goes through service-layer helpers when available.**
  Don't call Prisma directly from pages; don't duplicate logic in
  `lib/media-item-service.ts` or `lib/tmdb-enrichment.ts`.
- **`MediaItem` identity is resolved only through `getOrCreateMediaItem()`.**
  Never construct `MediaItem` manually. Never bypass enrichment.
- **Avoid N+1 queries.** Use `fetchPeopleForMediaBatch` for credits.
  Don't query `MediaItem` / `UserMedia` inside loops.
- **Reuse before creating.** Search `lib/`, `hooks/`, `components/ui/`,
  and existing API routes for similar logic before adding helpers.
- **Don't introduce new abstractions** unless you have at least three
  concrete call sites.
- **Don't create new folders / modules / architectural layers** without
  explanation. Place new files next to related code.

## 6. Configuration over magic strings

Don't hardcode values the project already centralizes:

| Concern | Source |
|---|---|
| Env vars | `lib/env.ts` - validates the required ones at startup; import from it in new code. (Not a hard rule in the existing code: `lib/tmdb.ts`, `lib/auth.ts`, `lib/mailer.ts`, `proxy.ts` and a few others read `process.env` directly.) |
| A Prisma client | `lib/create-prisma-client.ts` - the only place that makes one; the code of the app uses the client of `lib/prisma.ts`, and the monitoring alone has one of its own (`lib/monitoring/start.ts`) |
| Rate limits | `lib/rate-limit.ts` (+ `lib/rate-limit-postgres.ts`, the production store) |
| TMDB endpoints | `lib/tmdb.ts` |
| TMDB image base and sizes | `lib/tmdb-image.ts` (apart, because client components import it) |
| Cache TTLs | With their owners: `lib/person-cache.ts`, `lib/media-item-service.ts`, `lib/movie-collection-service.ts` - the constants are named in `DATABASE.md`, "Cache TTL policy". **Hard cap: 180 days** — TMDb API ToU §1.C |
| Allowed origin | `appOrigin()` in `lib/app-url.ts` - never a written-out `process.env.NEXT_PUBLIC_APP_URL`: the build puts its own value there, in the code of the server too |
| Public route allowlists | `proxy.ts` |

**Confirmation required** for new environment variables (must be added
to `lib/env.ts` with validation + production-required classification).
The one agreed exception is `NEXT_DIST_DIR`: a technical setting of the
build, its folder, that only the browser tests set, so it is not in
`lib/env.ts`. `next.config.js` and `server.js` read it, and in the app
`lib/app-version.ts` alone, for the number of the build. Where it is set, the
build and the start of the server need the same value, and the folder has to
lie inside `.next`: `lib/source-position.ts` looks for the code of an error
there and nowhere else.

**Mention in report** for new dependencies (check if equivalent already
exists; explain bundle/runtime impact). Don't replace existing
libraries silently.

Don't introduce behavior toggles based on environment, dataset size,
or upstream response shape without an explicit configuration variable.

---

## 7. Database & migrations — extra care

- **Don't change `prisma/schema.prisma` without explaining migration
  impact** in your reply: which rows are affected, whether defaults
  backfill correctly, whether prod needs a manual step.
- **Always add a migration**, never edit historical migration files.
- **Pass `mediaType` whenever looking up by `tmdbId`.** Never
  reintroduce a global-unique assumption.
- **`onDelete: Cascade` chains**: `User → UserMedia/Account/UserMovieCollection/UserSession`,
  `MediaItem → UserMedia`, `Person → PersonCredit`. New `User`
  relations need explicit cascade decisions.
- **Shared catalog is global.** Per-user state lives only in
  user-owned tables (`UserMedia`, `UserMovieCollection`).
- **Destructive schema changes** (column removal, tightened
  constraints, relation/cascade changes) require **confirmation** and
  a rollback strategy in the report.

### Transactions

Use `prisma.$transaction()` for related writes:

- `MediaItem` creation + `UserMedia` creation
- `Person` + `PersonCredit` updates
- account deletion flows
- OAuth linking flows

Don't mix transactional and non-transactional writes in the same
logical operation. Explain if a transaction is intentionally not used.

### Concurrency & idempotency

When creating shared entities (`MediaItem`, `Person`, `PersonCredit`)
assume concurrent writes. Rely on composite unique constraints and
retry on unique violation if appropriate.

All ingestion / enrichment flows must be idempotent — repeated runs
must not duplicate `PersonCredit` or `Account`, must not corrupt
`UserMedia`.

### Deleting rows

- **Catalog rows are soft-deleted**, never removed: a title, person or
  franchise that TMDb no longer has gets `tmdbDeletedAt`, and the next
  successful refresh clears it (`DATABASE.md`, "Soft-delete").
- **An account is hard-deleted, and that is final** - a decision
  (`docs/ARCHITECTURE_DECISIONS.md`, "Account deletion is final"). The
  one path is `POST /api/account/delete`, behind the emailed
  confirmation. Don't add another path that deletes `User` rows, and
  don't bypass or weaken its safeguards, without confirmation.

---

## 8. Auth & security — non-negotiable (confirmation required)

- **Preserve all existing security checks.** Never remove or weaken:
  - `getSessionUserId()` / `requireUserId()` guards
  - `proxy.ts` JWT enforcement
  - `isSameOrigin` checks on every state-changing route
  - Rate limits (`allow(...)`, `limitRefusal(...)`) - and the rule that
    a limit which cannot be checked refuses the request
  - The try limits and single-use redemption of the emailed sign-in
    code and link (`lib/auth/email-signin.ts`)
  - The Google mailbox-authority check and the signed pending-Google
    token (`lib/auth/google-authority.ts`, `lib/auth/google-pending.ts`)
  - The emailed confirmation token before account deletion
    (`lib/auth/delete-token.ts`)
- **Never expose secrets** — `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_SECRET`,
  `SMTP_PASS`, `DATABASE_URL`, `TMDB_API_TOKEN`, `RATE_LIMIT_KEY_SECRET`,
  `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HEALTHCHECKS_HEARTBEAT_URL`,
  `HEALTHCHECKS_TELEGRAM_URL` — in logs, error messages, responses, or test fixtures.
- **Don't log sign-in codes or tokens**, even hashed. Don't echo
  request bodies that may contain them.
- **`emailNormalized`** is the canonical auth lookup. Don't build
  new paths on the legacy raw-email fallback.
- **Google account linking** = account-takeover-adjacent. It happens
  automatically at sign-in. The checks (Google `email_verified`,
  sub-not-linked-to-another-user, and proof of the mailbox - Google
  hosts it, or the emailed code was redeemed in the same browser) must
  remain intact.
- **CSRF**: every state-changing route, public or signed-in, relies on
  `isSameOrigin` + the `Origin` header. Don't loosen.
- **Every new state-changing route MUST include `isSameOrigin` defense.**
  Any `POST` / `PATCH` / `PUT` / `DELETE` handler that mutates DB or
  session state must have:
  ```ts
  if (!isSameOrigin(request)) return forbiddenResponse();
  ```
  immediately after the session check (or first if the route has no
  session check, e.g., `POST /api/email-signin/request`). Applies to
  authenticated routes too, not just public ones — auth alone is not
  CSRF defense. Read-only `POST` routes (search endpoints that take a
  query in the body) are out of scope. The canonical pattern is in
  `app/api/movies/route.ts`. The rule is enforced
  by a test: `__tests__/integration/api-auth-guard.test.ts` walks every
  `app/api/**/route.ts` and fails on a state-changing handler that
  answers a request from another origin, and on any handler that
  answers without a session. A deliberately public route or a read-only
  `POST` must be added to the lists at the top of that test, with the
  reason.
- **Every route handler whose answer says something about the account
  MUST be wrapped in `noStore`** (`lib/no-store.ts`), so that all its
  answers - errors and empty lists too - leave with
  `Cache-Control: no-store`:
  ```ts
  export const GET = noStore(async function GET(request: Request) { ... });
  ```
  "About the account" means its library, its marks on catalog rows, its
  settings, its sessions - also when they are only layered on shared
  catalog data. An answer built from the shared catalog alone is not
  wrapped; needing a session does not make it personal. The choice is
  made per exported method and is enforced by
  `__tests__/integration/api-cache-guard.test.ts`: a method that is
  neither wrapped nor listed there as shared, with the reason, fails.
  See `API_FLOW.md → Cache headers`.
- If a change touches auth, **say so loudly** in the report.

---

## 9. External APIs (TMDB)

- All TMDB calls go through `lib/tmdb.ts`. Don't `fetch()` TMDB
  directly from a route or component.
- **Cache new shapes** at the right layer: per-request → no caching;
  cross-user catalog → `MediaItem`; people → `Person` /
  `PersonCredit` with `*SyncedAt` timestamps. Never Next's data cache
  (`next.revalidate`).
- **TMDB errors** are `TmdbHttpError` (`lib/tmdb.ts`): check
  `err.status`, never the message. Map the status carefully (404 vs
  502 split — see `app/api/media/[mediaType]/[tmdbId]/route.ts`).
  No answer in time is `TmdbTimeoutError`: a failure of the moment, never
  a 404.
- **The client retries and limits the time itself.** Don't put another
  retry around it. A maintenance script that calls TMDB starts with
  `runTmdbInBackground(main)`; code of the site never does. The reasons:
  `docs/ARCHITECTURE_DECISIONS.md`, "TMDb client".

### Enrichment and full refresh

**Enrichment** fills what is empty in a row that exists
(`enrichExistingMediaItem`):

- Don't overwrite populated `MediaItem` / `Person` fields with partial
  upstream data.
- Null upstream values must never replace populated fields.
- Don't downgrade higher-quality cached values.

**A full refresh** (`refreshMediaItem`, `getCollectionWithRefresh`) writes
TMDb's answer over the stored row, and there "none" is an answer: an explicit
`null` or an empty list replaces what is stored. A field or a list that is
missing or malformed is no answer. For which data the two are told apart, and
what happens then: `DATABASE.md`, "An answer that does not tell never takes the
place of what is stored".

**Both:**

- Don't reorder stable credit lists.
- Update denormalized credit strings (`MediaItem.director/writer/actors`)
  in lockstep with `PersonCredit` rows. The single source for
  consistency is `lib/media-item-service.ts → uniqueNamesInOrder`; the
  string format (` * `-joined) is owned by `lib/people-names.ts` —
  always `joinPeopleNames` / `splitPeopleNames`, never a comma split
  (TMDb names contain commas).

---

## 15. Failure paths & negative scenarios — design them, don't assume them

Happy-path code is the easy half. The other half — **what happens when the
external API fails, returns a 404, returns malformed data, or recovers from
a previous failure** — is where most production bugs hide. Design these
explicitly during implementation, not after a bug report.

For every `try/catch`, every external call, every stateful flag (in-process,
sessionStorage, DB column), explicitly answer:

1. **State flags after failure.** If the code sets a flag like
   `sessionStorage.setItem(..., '1')` or a DB column like `syncedAt = now`,
   ask: *does it still get set if the operation failed?* If yes — is that
   intended? Usually not — failed work shouldn't be marked as "done", or the
   user gets locked into a bad state until the flag clears (next session,
   TTL expiry, manual reset). Place flag-setting **inside** the success
   branch, not after the try/catch.

2. **External 404 / "deleted upstream".** When TMDb returns 404 (or any
   "this no longer exists" signal), what does the code do?
   - Throw and propagate? → Caller may retry forever in a TTL loop with no
     resolution.
   - Cache the 404? → Need a recovery mechanism (TTL or explicit undelete).
   - Mark with a soft-delete column? → Need symmetric clearing on later 200.
   Don't leave 404 as a silent log-and-skip — it produces stale rows that
   live forever.

3. **Symmetric state transitions.** If condition A sets flag X, condition
   ¬A must clear X. Examples:
   - `MediaItem.tmdbDeletedAt` set on 404 from `refreshMediaItem` → must
     also be cleared on next 200 from the same helper.
   - `Person.detailsSyncedAt = now` on success → consider what happens on
     fetch failure (currently: stays old, next read retries — OK because
     of TTL).
   - In-flight promise dedup: cleared in `finally`, not just on success.

4. **Recovery path.** How does a stuck row get unstuck?
   - TTL expiry (acceptable for short TTLs; risky for "no TTL" caches).
   - Cron / scheduled refresh (acceptable if scheduled actually runs).
   - User action (only acceptable if the UI for that action exists).
   - Next session / restart (acceptable for in-process state; bad for DB).

5. **Malformed upstream data.** TMDb (or any external) occasionally
   returns unexpected shapes. Use defensive parsing (`?.`, `??`,
   `Array.isArray`) at the boundary; trust the shape only after validation.

**Two bugs of this class, as examples:** a `sessionStorage` flag set
outside the `try` / `catch` locks a person into a default after one
failed request; a soft-delete mark that is set on a 404 and not cleared
on a later 200 keeps a title "deleted" after TMDb has restored it. Walk
through points 1-5 while writing the code, not after a bug report.

---

## 16. Common traps in this codebase

- The composite-unique on `MediaItem` means **always** pass `mediaType`
  alongside `tmdbId`.
- `inWatchList` is hardcoded `true` on `POST /api/movies`. The flag
  is orthogonal to Nest/Wishlist; don't read it for placement.
- `inLibrary` (in the People filmography projection) means
  `userMedia exists AND inWishList === false`. Be consistent.
- Filters on `Dashboard` are **client-side**; the server returns the
  full library. Don't add server-side filter params unless you also
  rework the page contract.
- Two parallel representations of credits: denormalized strings on
  `MediaItem.director/writer/actors` *and* normalized rows in
  `PersonCredit`. Keep both consistent at write time via
  `lib/media-item-service.ts`. The strings are ` * `-joined
  (`lib/people-names.ts`), not comma-joined.
- Rate-limit store **defaults to memory outside production only**.
  Production requires `RATE_LIMIT_STORE=postgres` +
  `RATE_LIMIT_KEY_SECRET` (`AUTH_AND_SECURITY.md → Rate limiting`), and
  `MAIL_DAILY_LIMIT`, the limit on emails for the whole site.

---

## 17. Architecture — new infrastructure must stay understandable, testable and replaceable

**The rule (the owner's):** new functionality must not only
work and be secure today - it must stay understandable, testable and
updatable in the future.

**What it applies to.** New *infrastructure and security* code of our
own: authentication and sessions, request limits, outgoing mail, the
client's network address, scheduled jobs, storage, queues - anything
that could have been a library or a service. Not ordinary feature
code.

**Four criteria. Each is answered in the plan (`AGENTS.md`, "How the
work goes", point 3), before any code:**

1. **Compared with a maintained ready-made alternative.** Name the
   maintained library or service that could do the job and say
   concretely why it is used - or why it does not fit. "We write our
   own" needs a reason: a hard security requirement that nothing
   ready-made meets, or a piece that is small and holds no state. A
   setting of a library that is already there comes before a mechanism
   of our own. (Requiring TLS for outgoing mail is two documented
   options of `nodemailer`, not a check written by hand.)
2. **A narrow interface.** A piece of our own sits behind ONE module;
   its callers know that module's interface and nothing of its inside,
   so that replacing it is a change of one file. (`lib/mailer.ts`:
   `sendEmail` and `MailSendError`. `lib/rate-limit.ts` with its
   `RateLimitStore`. `lib/client-ip.ts`.)
3. **Integration or contract tests on the real dependency or
   protocol.** Behaviour is pinned by tests against the real thing - a
   real PostgreSQL, a real SMTP and TLS conversation, the real library -
   not only against stand-ins, so that an update can be verified by
   running them. (A pretend database did not notice a statement
   PostgreSQL refused. The tests that compare our mail conversation
   with the mail library's own transport - a contract test - are what
   makes an update of that library checkable.)
4. **The procedure of an update and the cost of a replacement are
   written down.** How the dependency is updated and what has to be
   checked again then, and how hard a replacement is once live users
   exist: easy for a piece that holds no state or only short-lived
   state (mail, request limits, sign-in codes); hard for anything that
   holds people's state (accounts, the way they sign in, the format of
   a session). The place for it is the topic document of the subsystem
   (for mail: `AUTH_AND_SECURITY.md → Outgoing mail → Updating
   nodemailer`).

A plan for infrastructure work that does not answer all four is not
ready to be approved.

**A migration of authentication, sessions or the identity model - the
owner's conditions:**

- **Must survive:** every existing account with its **user id**, every
  Google link (`Account` row), the whole library (`UserMedia`,
  collections). No duplicate accounts. (Hard invariant 7.)
- A one-time new sign-in for everybody is acceptable when it is
  technically necessary. Do not make the architecture more complicated
  only to keep the sessions of that moment alive.
- The old sessions are invalidated safely, and people are told in
  advance.
- The migration is first carried out on a COPY of the PostgreSQL
  database, with a plan for rolling it back.
- A plan that cannot show each of these is not a plan.

The project-specific status of this rule is kept in `internal/docs/project-context/AUTH_AND_SECURITY.md` ("Security hardening plan - status").

---

## Checklist of the code rules before declaring done

Which checks a change needs and what its report holds: `AGENTS.md`.

- [ ] Existing patterns / helpers reused
- [ ] All three mappers (`formatMediaItem`, `formatUserMedia`,
      `formatUserMediaSlim` + `userMediaSlimSelect`) updated together
      if `MediaItem` shape changed
- [ ] No new env vars without `lib/env.ts` entry + report mention
- [ ] No schema change without migration + impact note
- [ ] **Failure paths walked through (§ 15):** every try/catch's failure
      branch reasoned about; state flags only set on success; 404 from
      external APIs has either soft-delete + clearing or a TTL recovery;
      stuck-state recovery path is real and reachable
- [ ] **New infrastructure or security code of our own (§ 17):** a
      maintained ready-made alternative compared, one narrow module,
      integration or contract tests on the real dependency or
      protocol, the procedure of an update and the cost of a
      replacement written down - and no account, user id, Google link
      or library row at risk in any migration
- [ ] No security check removed or weakened
- [ ] New state-changing route includes `isSameOrigin` per § 8
- [ ] No secrets in code, logs, tests, or comments
