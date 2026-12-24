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
   - after the merge the agent, on the owner's word, brings the local `main` up
     by fast-forward, compares its tree with the tree of the branch - a squash
     hides the merge from Git -, sees that the branch is gone on GitHub,
     deletes the local branch once the two trees are the same, and looks at CI
     on `main`. Only then a row of the register is closed.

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
| Architecture decisions | `docs/ARCHITECTURE_DECISIONS.md` |
| Go-live / pre-prod blockers | `internal/docs/PRE_PRODUCTION_CHECKLIST.md` |
| Everything still open: defects, risks, debt, ideas | `internal/docs/OPEN_ISSUES_REGISTER.md` |
| Fragile areas of sign-in, configuration and operations | `internal/docs/project-context/KNOWN_ISSUES_INTERNAL.md` |
| Non-obvious invariants and gotchas, one entry each with a pointer | `docs/agent-operations/INVARIANTS_AND_GOTCHAS.md` |
| Known failure modes | `docs/agent-operations/DEBUGGING_GUIDE.md` |
| How tests are written, their groups and commands; CI | `docs/agent-operations/TESTING_STRATEGY.md` |

## Checks

Checks are chosen by risk: run what the change can break. This section is
the one home of that choice; the skills and the other documents point here.
There are three moments, and none takes the place of another:

- **During the work** the agent runs the targeted checks of the table before
  it reports a change as done.
- **The final check** is started by the owner, before the commit; what was
  committed or pushed without it is checked before the merge.
  `/task-verify` looks at the whole change of the task.
- **CI** runs the checks of the code on a clean Linux machine, in the pull
  request and again on `main`; the browser tests in the pull request alone, and
  in Chromium alone.
  With documentation or instructions alone it leaves them out as well.

| Change | During the work | The final check | Added to the final check when |
|---|---|---|---|
| Documentation: text that no code, test or build reads | nothing automated | no check of the code | - |
| Instructions of the agents: `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/` | the rule read against every text that states or uses it; the cases it decides gone through | what they name exists; their meaning is read by `/task-review`, which such a change needs | `.claude/skills`, `.claude/agents`: `claude plugin validate --strict .claude` |
| Comments alone, in the code: the application, a test, a script, the schema, a migration, a configuration in TypeScript or JavaScript | type check, lint | the standard set | a comment that a tool acts on - a directive such as `eslint-disable` or `@vitest-environment`, a comment in a migration, which Prisma compares as a whole file: the checks it reaches |
| Comments alone, in any other configuration file, such as `.gitignore` or `.gitleaks.toml` | nothing automated | no check of the code | a comment that a tool acts on: the checks it reaches |
| Cosmetic UI, animation | type check, lint; the component tests when the behaviour changes; the owner's look, an animation also tried by hand | the standard set | - |
| Local functionality: a component, business logic, state, a script, a test | targeted tests, type check, lint | the standard set | sockets, processes, time limits: the infrastructure group; a changed test of the infrastructure or the PostgreSQL group: its file |
| API | the route tests, type check, lint | the standard set | a query, a transaction, rows of another person: the PostgreSQL files that cover it |
| Database | the PostgreSQL files that cover it, type check, lint | the standard set, the PostgreSQL group | a migration: the production build |
| Configuration of a tool that the build does not read: `.gitignore`, ESLint, Knip, Vitest, Playwright, gitleaks | the tool that reads it | every check whose tool reads it: `.gitignore`, Knip - Knip; ESLint - lint, Knip; gitleaks - the secret scan and the tests of the hooks, which take its rules over; Vitest - its groups, `typecheck:tests`, lint, Knip; Playwright - the browser tests, `typecheck:tests`, lint, Knip | - |
| Infrastructure, dependencies, any other configuration | what the change touches; mail, TLS: the infrastructure tests that cover it | the standard set, the production build | a package: `npm audit --omit=dev`, `npm ls --all`; mail, TLS, `server.js`: the infrastructure group; Prisma, NextAuth: the PostgreSQL group |
| Authentication and security | targeted tests, type check, lint | the standard set, the PostgreSQL group, the production build | mail, the caller's address: the infrastructure group |
| A workflow of CI | nothing here | Knip, which reads the workflows; the rest is checked by CI | - |
| Git hooks and their rules | the tests of the hooks: `internal/README.md`, "The guard" | the same | - |
| Architecture, a release | what the change touches | full verification | - |

How the table is read:

- The second column is all that the work itself needs. The last column belongs
  to the final check alone: it names what is added to the third one, and when.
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
- The browser tests in Firefox and WebKit are added to the final check before a
  release, and with a substantial update of the interface: Next.js, React,
  Radix, Tailwind or another library of the interface, the animations. CI never
  runs them.
- The final check always looks for secrets, also in documentation, and runs
  `npm audit` with every change of the code or the packages of this
  repository.

What the words mean:

- Targeted tests: the test files of what changed, `npx vitest run <path>`.
- Type check: `npm run typecheck` for the application,
  `npm run typecheck:tests` when a test, a test helper, a type that a
  fixture is built from or the configuration of Vitest or Playwright changed,
  and `npm run typecheck:scripts` when a script or something the scripts
  import changed. Lint: `npm run lint`; a warning fails it.
- The fast group: `npm test`. The infrastructure group:
  `npm run test:infra`. The PostgreSQL group: `npm run test:postgres`, on
  a throwaway database only. The production build: `npm run build`. The browser
  tests: `npm run test:e2e`, with the same throwaway database server; in Firefox
  and WebKit `npm run test:e2e:cross-browser`, the tests marked for them.
- Unused files, exports and packages, undeclared packages and static import
  cycles: `npm run knip`. Its exceptions and their reasons are in
  `knip.jsonc`.
- The standard set: `npm run check` - the three type checks, lint, Knip and
  the fast group, one after another.
- Full verification: the standard set, `npm audit`, the secret scan, the
  infrastructure group, the PostgreSQL group, the production build and the
  browser tests, also in Firefox and WebKit.
- The secret scan: gitleaks over the Git history and its commit messages,
  the uncommitted change and the new files, with the rules of the Git hooks -
  or with the public `.gitleaks.toml` where those are not available.

The groups, what they cost and which PostgreSQL file covers which code:
`docs/agent-operations/TESTING_STRATEGY.md`, "Groups and commands" and
"Tests against a real PostgreSQL".

- What the final check leaves to CI is named in the report. CI runs the
  standard set, the infrastructure and the PostgreSQL group, the production
  build, the browser tests in Chromium and a scan for secrets, that one with the
  public rules only. It does not run `npm audit` or the browser tests in Firefox
  and WebKit, and of the interface it sees what
  the browser tests open, not how it looks. It answers before
  the merge but after the push, and a push publishes: so secrets are looked
  for here first. How the result of a run is read: `TESTING_STRATEGY.md`,
  "CI".
- Before a risky or large change (point 3 of "How the work goes") is pushed,
  the final check is required. Say in the report when a change needs it and
  has not had it.
- A check that is needed and cannot be run - no test database, no mail
  server, no browser - is named in the report, and the change is not
  called fully verified. The owner's look is such a check where the table asks
  for it: until the owner has looked at the present state, the change is not
  called ready.
- A result counts for the content it was obtained on. After a later edit only
  what the edit can reach runs again: an edit of documentation, of
  instructions of the agents, of a workflow of CI or of the configuration of a
  tool that the build does not read reaches only a check that reads the file;
  after any other edit the checks that the table names for it run again, and
  where it names the standard set, the whole set. Where it cannot be shown that
  a result still holds, the check runs again. So a whole group, the standard set
  or the build that runs during the work gets the state printed before and after
  it, with the command in `/task-verify`, "Results that still hold": without it
  the final check runs it once more. Full verification, whether the owner typed
  `full` or the table asks for it, reuses nothing: it runs every check anew. So
  it is not asked for again, and neither is a review, without a substantial
  change since the last one.
- A check that fails is reported with what it printed. A test is not
  skipped, weakened or removed to get a pass. An `it.todo` that the owner
  agreed to, for behaviour that is owed (`TESTING_STRATEGY.md`, "What to
  avoid"), is not a skipped test. A failure that was there before the
  change is reported, not fixed along the way.

### The change of a task

A review and a final check look at the whole change of the task, not at its
last commit and not at what came after the last push:

- the commits of the working branch since it left `main`, together with what
  is staged: `git diff --cached -M "$(git merge-base HEAD origin/main)"`;
- what is not staged: `git diff -M`;
- the new files that Git does not track yet, each read whole:
  `git ls-files --others --exclude-standard`.

`git status --short` shows what is deleted, renamed, or staged in one form
and lies in the folder in another. Of such a file the form in the folder is
reviewed and checked, and the report names the file. A deleted or renamed file
belongs to the change, and so does what still points at it.

`internal/` is a repository of its own, without a remote and without working
branches. When the task wrote there, its change is what is not committed and
the commits that the task made, as the conversation names them. The two
repositories are looked at and reported apart.

### The two skills

Both are for the owner; an agent does not start them by itself, nor the
reviewer of the first one. They change nothing: no fix, no commit, no push, no
merge.

- `/task-review` has the change read against the agreed task, this file and
  the rules of the code it touches, and says whether it is ready. It runs no
  checks. The reader is an independent reviewer,
  `.claude/agents/task-reviewer.md`: it can only read, does not see the
  conversation or the memory of the agent, and gets the agreed task and the
  whole change without anybody's opinion on it. Its findings reach the owner
  unedited, and after a fix a new reviewer starts.
- `/task-verify` is the final check: it chooses the checks by the table
  above, runs them and reports the result of each and one status: PASSED,
  FAILED, INCOMPLETE or NOT STARTED. It speaks of the checks alone, never of
  the task being ready. It can be started without a review and after any.
  `/task-verify full` runs full verification, every check anew.
- `/task-review /task-verify` in one message does both: the review
  first, the checks only when it was done, is up to date and has no finding
  that blocks.

## Tests

The principles are in `docs/agent-operations/TESTING_STRATEGY.md` and are
not repeated here. What follows from them for a task:

- Not every change needs a test of its own. A test is written where a
  mistake would cost something and no existing test already fails on it.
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
