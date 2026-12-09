# Project Instructions for Claude Code

This repository contains a production-oriented web application — a
personal movie & TV-series library (Movie Nest).

## This repository is public

Everything committed here is published. Before writing into a tracked
file, ask whether an outside reader may see it. These never go into a
tracked file or a commit message:

- the development computer: its disks and paths, its network, its backups
  and where they are kept;
- real addresses, accounts or data of the owner;
- a security weakness that is not fixed yet, and the list of what is still
  open;
- secrets of any kind, also old ones.

They belong in `internal/` (below). A check runs before every commit and
every push and refuses what it recognises; it is a net, not the rule -
never work around it (`--no-verify`), fix what it found.

## Internal documents

`internal/` is a separate git repository inside this folder, ignored by this
one and not published. It holds the open issues register, the launch
checklist, the detailed security reference, plans, audits and the notes
about the development setup. Start with `internal/README.md`.

Older documents and code comments name those files without the folder:
`AUTH_AND_SECURITY.md`, `OPEN_ISSUES_REGISTER.md`, `PRE_PRODUCTION_CHECKLIST.md`,
`docs/plans/...`, the failure-path audits and `DATA_REFRESH_RUN_LOG.md` are
under `internal/docs/`. If `internal/` is missing (a fresh clone), say so
instead of guessing what those documents contain.
## Documentation trust boundary

Documentation describes intent. Source files describe truth. When
they conflict, **source files win** and the doc must be updated:

- `prisma/schema.prisma` — database
- `proxy.ts` — routing protection
- service-layer helpers in `lib/*` — business logic

Surface the conflict in your report.

## Reading order

Before writing any code, read in this order:

1. `docs/project-context/PROJECT_OVERVIEW.md` — architecture
2. `docs/project-context/AI_DEVELOPMENT_GUIDELINES.md` — implementation rules

Both must be read before edits.

## Topic docs (read on demand)

| Subsystem touched by the task | Read this |
|---|---|
| Database / Prisma | `docs/project-context/DATABASE.md` |
| Auth / sessions / OAuth | `docs/authentication-explained.md` (overview), `internal/docs/project-context/AUTH_AND_SECURITY.md` (the detailed reference) |
| Security details, secrets and env files | `internal/docs/project-context/AUTH_AND_SECURITY.md` |
| Local database in Docker: password, network exposure, backup / restore | `internal/docs/project-context/DATABASE_LOCAL.md` |
| How the app is started (`server.js`), the caller's network address, trusted proxies | `internal/docs/project-context/AUTH_AND_SECURITY.md` ("Client address") |
| Routing / middleware / redirects | `docs/project-context/ROUTING.md` |
| Pages / UI logic | `docs/project-context/PAGES.md` |
| API / server actions | `docs/project-context/API_FLOW.md` |
| Feature behavior | `docs/project-context/FEATURES.md` |
| Bulk import from folder (Transfer page) | `docs/project-context/BULK_IMPORT.md` |
| Tech debt / fragile areas | `docs/project-context/KNOWN_ISSUES.md`; the internal part: `internal/docs/project-context/KNOWN_ISSUES_INTERNAL.md` |
| Shared catalog model | `docs/agent-operations/CATALOG_MODEL.md` |
| Architecture decisions | `docs/ARCHITECTURE_DECISIONS.md` |
| Go-live / pre-prod blockers | `internal/docs/PRE_PRODUCTION_CHECKLIST.md` |
| Future-improvement ideas (unscheduled) | `docs/FUTURE_IMPROVEMENTS.md` |
| Everything still open (an index into the docs above) | `internal/docs/OPEN_ISSUES_REGISTER.md` |

## Agent operations

- `docs/agent-operations/INVARIANTS_AND_GOTCHAS.md` — non-obvious cross-cutting invariants + gotchas index (read first for fast orientation); the local environment part: `internal/docs/agent-operations/INVARIANTS_LOCAL.md`
- `docs/agent-operations/REPO_NAVIGATION_MAP.md` — where things live
- `docs/agent-operations/TASK_PLAYBOOK.md` — task procedures + execution flows
- `docs/agent-operations/CATALOG_MODEL.md` — shared-catalog rules
- `docs/agent-operations/DEBUGGING_GUIDE.md` — known failure modes
- `docs/agent-operations/TESTING_STRATEGY.md` — test expectations
- `docs/agent-operations/DOCUMENTATION_SYNC_POLICY.md` — when to update docs

## Goal

Extend the project safely without breaking existing behavior, while
keeping architecture consistent. All implementation rules
(invariants, contract stability, mapper sync, auth safety,
**failure-path design** — § 15, hygiene, reporting) live in
`AI_DEVELOPMENT_GUIDELINES.md`.

When implementing anything that involves a `try/catch`, an external API
call, or a stateful flag (in-process, sessionStorage, DB column), the
failure / 404 / "deleted upstream" branch must be designed explicitly,
not assumed. Two real bugs were caught after-the-fact for missing this
(2026-05-16); the rule lives in `AI_DEVELOPMENT_GUIDELINES.md § 15`
with the full pattern and a final-checklist item.
