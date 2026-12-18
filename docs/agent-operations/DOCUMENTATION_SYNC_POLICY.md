# Documentation sync policy

> A reference map: if you changed area X, the document in column Y is the
> one most likely to have become untrue. The rules of documentation - one
> home for a fact, when a document is updated, what is public and what is
> internal - are in `AGENTS.md`, "Documentation".

## Where to look after each kind of change

| You changed | Look at |
|---|---|
| Prisma schema | `docs/project-context/DATABASE.md`, then `AI_DEVELOPMENT_GUIDELINES.md → Hard invariants`, then `API_FLOW.md` if shapes shifted |
| API route behavior | `docs/project-context/API_FLOW.md`; `TASK_PLAYBOOK.md` if a canonical flow shifted |
| Routing / access rules | `docs/project-context/ROUTING.md` |
| Page data loading | `docs/project-context/PAGES.md` |
| User-visible feature | `docs/project-context/FEATURES.md` |
| Ingestion pipeline | `docs/project-context/PROJECT_OVERVIEW.md`, `docs/agent-operations/CATALOG_MODEL.md` |
| Shared catalog logic | `docs/agent-operations/CATALOG_MODEL.md` |
| Authentication | `docs/authentication-explained.md`, `internal/docs/project-context/AUTH_AND_SECURITY.md` |
| Debugging assumptions | `docs/agent-operations/DEBUGGING_GUIDE.md` |
| Architectural invariant | `docs/ARCHITECTURE_DECISIONS.md` |
| An issue was found, closed, accepted, deferred or moved to another stage | the document that describes it, and its one line in `internal/docs/OPEN_ISSUES_REGISTER.md` (the index - never a second description) |

Architectural invariants include: shared catalog structure,
`MediaItem` identity definition, session architecture, service-layer
ingestion authority, cache lifecycle policy, preview vs library
mutation boundary.
