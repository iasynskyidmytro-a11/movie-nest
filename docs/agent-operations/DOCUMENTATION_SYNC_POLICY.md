# Documentation sync policy

> A reference map: if you changed area X, the doc in column Y is the
> one most likely to drift. Skim it; update only if its description
> no longer matches reality.

Documentation is intent. Source files are truth (see CLAUDE.md →
"Documentation trust boundary"). Doc drift is normal and recoverable;
**stale rules are worse than missing rules**, so prefer deleting
obsolete prose to bolting on caveats.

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
| Authentication | `docs/project-context/AUTH_AND_SECURITY.md` |
| Debugging assumptions | `docs/agent-operations/DEBUGGING_GUIDE.md` |
| Architectural invariant | `docs/ARCHITECTURE_DECISIONS.md` |
| An issue was found, closed, accepted, deferred or moved to another stage | the document that describes it, and its one line in `docs/OPEN_ISSUES_REGISTER.md` (the index - never a second description) |

Architectural invariants include: shared catalog structure,
`MediaItem` identity definition, session architecture, service-layer
ingestion authority, cache lifecycle policy, preview vs library
mutation boundary.

## When to update

- **Definitely** update if the doc would now mislead a reader (wrong
  field names, wrong contracts, false invariants).
- **Probably** update if the doc gives a high-level mental model that
  no longer matches the diagram.
- **Skip** the update for purely internal refactors that don't change
  any documented behavior.

A diff that shifts documented behavior without touching the doc isn't
forbidden — but flag it in the report so the next reader knows.
