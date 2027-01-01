# Rules for AI coding agents

Movie Nest is a personal movie and TV-series library: a production-oriented
web application. This file holds the rules of the work for every AI coding
agent. The rules of the code are in the documents that "Where to read"
names.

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

They belong in `internal/` (below). Two local Git hooks check every commit
and every push and refuse what they recognise. They are a net, not the
rule: never work around them (`--no-verify`), fix what they found. They
work only where they are installed (`internal/README.md` says how). CI scans
for secrets too, but with the public rules only and after the push: what it
finds is already published.

## Internal documents

`internal/` is a separate git repository inside this folder, ignored by this
one and not published. It holds the open issues register, the launch
checklist, the detailed security reference, plans, audits and the notes
about the development setup. Start with `internal/README.md`.

A document is either public or internal. Nothing from `internal/` is copied
into a tracked file, and neither side keeps a fuller copy of a document of
the other.

Older documents and code comments name those files without the folder:
`AUTH_AND_SECURITY.md`, `OPEN_ISSUES_REGISTER.md`, `PRE_PRODUCTION_CHECKLIST.md`,
`docs/plans/...`, the failure-path audits and `DATA_REFRESH_RUN_LOG.md` are
under `internal/docs/`. If `internal/` is missing (a fresh clone), say so
instead of guessing what those documents contain.

## How the work goes

The path of a task: idea, discussion of the requirements and constraints,
the owner's approval, decomposition when it is needed, planning,
implementation, checks and review, completion with the cleanup of the
related documentation. A small task passes it in the conversation: the
owner's request is the approval (unless point 3 applies), and it needs no
row in the register and no plan file.

1. The agreed task is the scope. Change only what it needs: no refactoring
   beside the task, no improvement nobody asked for, no extra feature. What
   is noticed outside the task goes into the report and is not fixed
   silently.
2. Say what you doubt, or would do differently, before the first edit and
   not after the work.
3. A risky change is described first and waits for the owner's word:
   - a schema migration, a destructive one above all;
   - a change to `proxy.ts` or `lib/auth.ts`, to the session strategy or
     the cookie settings;
   - a public API route whose contract is removed or changed;
   - a new dependency or runtime service;
   - new infrastructure or security code of our own
     (`AI_DEVELOPMENT_GUIDELINES.md` § 17: the plan answers its four
     points);
   - a large change, one that reaches many parts of the app. The number of
     changed files is a hint, not a measure of risk by itself.

   What else needs the owner's confirmation before it changes is listed
   where it belongs: `AI_DEVELOPMENT_GUIDELINES.md`, "Contract stability"
   and § 6 to § 8.
4. Never commit, push, amend, open a pull request or merge on your own:
   the owner asks for each of them. A new file is staged by its path
   (`git add <path>`, never `git add .`); staging is not a commit.

   A change of this repository is made on a working branch of its own, started
   from the current `main`, and reaches `main` by a pull request only:
   - the agent reports, the owner looks at the change, with `/task-diff` for a
     review outside, starts `/task-review` and `/task-verify`, and gives the word
     for the commit and the push;
   - the owner starts `/task-pr`, which is the word for the pull request: it opens
     the pull request and gives its link;
   - the title and the description of a pull request are published and become
     the message of the commit on `main`: "This repository is public" holds
     for them as well;
   - the owner merges it by hand, as a squash, once CI is green;
   - after the merge the owner starts `/task-close`, which is the word for all that
     it does: it confirms the merge and CI on `main`, brings the local `main` up,
     deletes the merged branch and commits what the task changed in `internal/`.
     No row of the register is closed before that; whether one is closed then is
     decided by its own criteria and by the owner.

   `internal/` has no remote: its commits go to its own `main`.
5. "Done" means, as far as the change calls for each:
   - the agreed requirements are met;
   - the checks the change needs have passed ("Checks");
   - the documents it touches are up to date, with no new contradiction and
     no broken link;
   - the open obligations are in the register;
   - no temporary plan is left without a need ("Temporary plans").

   Only what the task touches counts: this is not an audit of the
   documentation. What was not checked is said plainly.

## Where to read

Read what the task needs and no more.

- Read and follow applicable instructions before performing the
  corresponding operations, not afterward.
- No document has to be read in full before every change. Find the
  subsystem in the table and read the part that the task touches.
- Search for the place before opening a whole file, and leave alone the
  files that have nothing to do with the task.
- A fact that the conversation or one of these documents has already
  established is not researched again without a reason to doubt it.
- The code says what the application does: `prisma/schema.prisma` for the
  database, `proxy.ts` for routing protection, the helpers in `lib/*` for
  business logic. The approved requirements say what it has to do.
- When a document and the code disagree, neither is taken to be right: the
  code may hold a defect, the document may be out of date. Find out which.
  A requirement is not changed without a ground or the owner's agreement. A
  contradiction that belongs to the task is corrected in it; one that is
  outside it, or cannot be settled in it, is left as it is, goes into the
  register and is named in the report.

`docs/project-context/AI_DEVELOPMENT_GUIDELINES.md` holds the rules of the
code. Its hard invariants are short and come first: read them before a
change that touches the database, sessions or the identity of a title, and
then the section of the layer you change. Failure paths are designed, not
assumed - for every `try/catch`, external call and state flag: § 15 there.

| The task touches | Read |
|---|---|
| Architecture, the stack, the layers | `docs/project-context/PROJECT_OVERVIEW.md` |
| Database / Prisma, the shared catalog model | `docs/project-context/DATABASE.md` |
| Auth / sessions / OAuth, redirects | `docs/authentication-explained.md` (overview), `internal/docs/project-context/AUTH_AND_SECURITY.md` (the detailed reference) |
| Security details, how a secret is handled | `internal/docs/project-context/AUTH_AND_SECURITY.md` |
| Local operations: the rules of the local environment, environment files, the local database (password, network exposure, backup / restore), changing dependencies | `internal/docs/project-context/DATABASE_LOCAL.md` |
| How the app is started (`server.js`), the caller's network address, trusted proxies | `internal/docs/project-context/AUTH_AND_SECURITY.md` ("Client address") |
| API / server actions | `docs/project-context/API_FLOW.md` |
| Feature behavior, pages | `docs/project-context/FEATURES.md` |
| Bulk import from folder (Transfer page) | `docs/project-context/BULK_IMPORT.md` |
| Library status across surfaces; the DeepDive window | `docs/architecture/media-status-architecture.md`; `docs/architecture/deep-dive-navigation.md` |
| What the server logs, counts and stores of errors; how it is made and read | `docs/MONITORING.md` |
| Running the monitoring: settings, thresholds, notices, looking into an incident, measurements | `internal/MONITORING_OPERATIONS.md` |
| Architecture decisions | `docs/ARCHITECTURE_DECISIONS.md` |
| Go-live / pre-prod blockers | `internal/docs/PRE_PRODUCTION_CHECKLIST.md` |
| Everything still open: defects, risks, debt, ideas | `internal/docs/OPEN_ISSUES_REGISTER.md` |
| Fragile areas of sign-in, configuration and operations | `internal/docs/project-context/KNOWN_ISSUES_INTERNAL.md` |
| Non-obvious invariants and gotchas, one entry each with a pointer | `docs/agent-operations/INVARIANTS_AND_GOTCHAS.md` |
| Known failure modes | `docs/agent-operations/DEBUGGING_GUIDE.md` |
| How tests are written, their groups and commands; CI | `docs/agent-operations/TESTING_STRATEGY.md` |

## Checks

Checks are chosen by risk: run what the change can break. There are three
moments, and none takes the place of another:

- **During the work** the agent runs the targeted checks of the table below
  before it reports a change as done. Their one home is this section.
- **The final check** is started by the owner, before the commit; what was
  committed or pushed without it is checked before the merge. `/task-verify`
  looks at the whole change of the task. Which checks it takes and when an
  earlier result still holds: `.claude/skills/task-verify/SKILL.md`.
- **CI** runs the checks of the code on a clean Linux machine, in the pull
  request and again on `main`: `docs/agent-operations/TESTING_STRATEGY.md`, "CI".

| Change | During the work |
|---|---|
| Documentation: text that no code, test or build reads | nothing automated |
| Instructions of the agents: `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/` | the rule read against every text that states or uses it; the cases it decides gone through |
| Comments alone, in the code: the application, a test, a script, the schema, a migration, a configuration in TypeScript or JavaScript | type check, lint |
| Comments alone, in any other configuration file, such as `.gitignore` or `.gitleaks.toml` | nothing automated |
| Cosmetic UI, animation | type check, lint; the component tests when the behaviour changes; the owner's look, an animation also tried by hand |
| Local functionality: a component, business logic, state, a script, a test | targeted tests, type check, lint |
| API | the route tests, type check, lint |
| Database | the PostgreSQL files that cover it, type check, lint |
| Configuration of a tool that the build does not read: `.gitignore`, ESLint, Knip, Vitest, Playwright, gitleaks | the tool that reads it |
| Infrastructure, dependencies, any other configuration | what the change touches; mail, TLS: the infrastructure tests that cover it |
| Authentication and security | targeted tests, type check, lint |
| A workflow of CI | nothing here |
| Git hooks and their rules | the tests of the hooks: `internal/README.md`, "The guard" |
| Architecture, a release | what the change touches |

How the table is read:

- The second column is all that the work itself needs.
- A change of several kinds takes the checks of all of them, each command
  once.
- The kind follows from what the change does, not from the names of its
  files alone: a file in which only comments changed belongs to the comments,
  whatever it configures.
- A reasonable doubt whether the change reaches a check adds the check, and
  the report names the doubt. Without a ground the infrastructure group, the
  PostgreSQL group, the production build and the browser tests are not run.
- The browser tests are added to the final check when the change can break what
  only they show: an update of Next.js, React, NextAuth, Tailwind or a library of
  the interface; the proxy, the session or the sign-in; the layout, the list or
  the windows that a browser test opens; a browser test or its stand. One of
  them is run by its name during the work. A smaller change leaves them to CI.

What the words mean:

- Targeted tests: the test files of what changed, `npx vitest run <path>`.
- Type check: `npm run typecheck` for the application,
  `npm run typecheck:tests` when a test, a test helper, a type that a
  fixture is built from or the configuration of Vitest or Playwright changed,
  and `npm run typecheck:scripts` when a script or something the scripts
  import changed. Lint: `npm run lint`; a warning fails it. Knip:
  `npm run knip`; its exceptions and their reasons are in `knip.jsonc`.
- The groups of the tests, their commands and what they cost, and which
  PostgreSQL file covers which code: `docs/agent-operations/TESTING_STRATEGY.md`,
  "Groups and commands" and "Tests against a real PostgreSQL". The PostgreSQL
  and the browser tests run on a throwaway database only.

What holds for every check:

- Before a risky or large change (point 3 of "How the work goes") is pushed,
  the final check is required. Say in the report when a change needs it and
  has not had it.
- A check that is needed and cannot be run - no test database, no mail
  server, no browser - is named in the report, and the change is not
  called fully verified. The owner's look is such a check where the table asks
  for it: until the owner has looked at the present state, the change is not
  called ready.
- A result counts for the content it was obtained on. During the work, after a
  later edit, only the checks that the table names for that edit run again, and
  those whose result cannot be shown to hold still. What runs again in the final
  check is decided by `/task-verify`, "Results that still hold". A whole group,
  the standard set (`npm run check`) or the build that runs during the work gets
  the state printed before and after it, with the command that stands there:
  without it the final check runs it once more.
- Full verification and a review are not asked for again without a substantial
  change since the last one.
- A check that fails is reported with what it printed. A test is not
  skipped, weakened or removed to get a pass. An `it.todo` that the owner
  agreed to, for behaviour that is owed (`TESTING_STRATEGY.md`, "What to
  avoid"), is not a skipped test. A failure that was there before the
  change is reported, not fixed along the way.

`/task-review`, the review by an independent agent, and `/task-verify` are for the
owner: an agent starts neither of them by itself, nor the agent `task-reviewer`.
They change nothing. What each does is in its file under `.claude/skills/`.

## Tests

The principles are in `docs/agent-operations/TESTING_STRATEGY.md` and are
not repeated here. What follows from them for a task:

- Not every change needs a test of its own. A test is written where a
  mistake would cost something and no existing test already fails on it.
  Look for that test first; extend it instead of writing a new one beside
  it.
- The amount of testing follows the risk of the change
  (`TESTING_STRATEGY.md`, principle 1), not its size. A renamed variable, a
  changed text or a layout needs none.
- A behaviour that matters is tested on its significant paths: the
  positive one, the negative one, the edge cases, failure and recovery.
- A manual check does not repeat what an automated test shows, unless
  there is a reason for it.

## Comments

- The default is no comment. A comment is written when the reason cannot
  be read from the code: why it is done this way, what breaks without it,
  a limit of a library, a constraint of security, concurrency or data
  consistency.
- A comment does not repeat the code beside it and does not explain a
  routine choice: layout, spacing, styling, JSX structure, ordinary
  component behaviour.
- A comment says what is true now. No dates, no history of changes, no
  commit ids, no description of a finished task. When the history holds
  the reason for the present design, the reason stays, in the present
  tense.
- No commented-out code, no TODO or FIXME, no temporary notes, no debug
  logging left behind. `console.error` is for real failure paths.
- A directive that suppresses a lint or type-check rule states its reason
  beside it.
- A comment that no longer fits the code is corrected or removed in the
  same change. Comments in code the task does not touch are left alone.

## Documentation

- One fact has one home. Another document may point to it with a short
  line; it does not repeat it. The table of "Where to read" is the map of
  the homes.
- A document says what cannot be read from the code, the tests or the Git
  history: a requirement, a reason, a constraint, a limit, a step for a
  person.
- Requirements, constraints and decisions that hold now are in the
  documentation, open obligations in the register, the history of the
  implementation in Git.
- A significant architectural decision and its reason are kept in the
  documentation, also when the reason is what the design replaced.
- A document is brought up to date in the task that makes it untrue; the
  table of "Where to read" says which document covers what was changed.
  A change that makes no document untrue needs no documentation.
- When a change makes existing User Guide instructions or illustrations
  outdated, record the affected sections in the internal backlog. Do not update
  the Guide as part of an unrelated task unless explicitly requested. Minor
  visual changes that do not affect usability or instruction accuracy require no
  action.
- Replace, not append: the existing description is rewritten; no new one is
  put beside it and no note of the old text is kept.
- No new document, report or note file without a practical need; a permanent
  one only when no existing document fits and it is of use on its own.
- Project documentation, comments, instructions for agents, test names
  and commit messages are in English.

### Temporary plans

- A plan gets a file, in `internal/docs/plans/`, only when the work needs
  it: a complex implementation in several stages, a substantial
  architectural change, significant risks and dependencies, or work that
  goes on over several sessions. Any other plan stays in the conversation.
- The plan stays while the work is not finished; its row in the register
  says what is left.
- When the work is finished or given up, the requirements in force move to
  the document of their subject, significant decisions and their reasons to
  `docs/ARCHITECTURE_DECISIONS.md`, open obligations to the register. The
  agent checks that the transfer is complete, deletes the plan and corrects
  the links to it; the report says in short what was moved where. The owner
  confirms the deletion by accepting the result, without a separate approval.
  When it takes a check of its own to know what still holds, the plan stays
  until that check is done.
- Finished plans are not archived: Git holds them. A plan that was never
  committed is not in Git; ask before deleting it.

## Reports

By default a report is short and has three parts:

1. **Changes** - what was done, in a few lines. Not every changed file:
   Git lists them. A file is named when the owner has to act on it - a
   migration to apply, an environment variable, a setting in an outside
   console.
2. **Verification** - what was run and its result, and what was not run.
3. **Outstanding issues and decisions** - what the owner has to know or
   decide.

Whatever its length, a report always names: a blocking problem; a risk
that was not verified; a departure from the agreed task; an assumption
made where the task was ambiguous; a change that touches authentication
or security, or a contract of `AI_DEVELOPMENT_GUIDELINES.md`, "Contract
stability".

A report never holds a sensitive value: a secret, a token, a password, a
connection string, a string or a rule of the private lists, personal data.
A finding is named by its kind, its file and its line - also when the
output of a tool is quoted.
