---
name: task-verify
description: The final check of the change of the current task - chooses the checks by the kind and the risk of the change, or runs all of them with `full`, and reports the result of each. Changes nothing.
argument-hint: "[full]"
disable-model-invocation: true
---

Run the checks that the change of the current task needs and report what
passed, what failed and what was not run. Change nothing: no fix, no
formatting, no staging, no commit, no push. What a check writes into an
ignored folder (`.next/`, `coverage/`, `test-results/`) is not a change.

When the conversation was summarized while this skill is still at work, read this
file again before going on: only its beginning is kept then.

## The mode

An argument arrives at the end of this text, in a line that starts with
`ARGUMENTS:`.

- No such line: the checks are chosen by the change. When the table asks for
  full verification, it is the same as `full`.
- `full`: full verification, whatever the change is and whatever ran before.
- `/task-review`, also with `full`: the owner called both, and Claude Code loaded
  this text alone. Read `.claude/skills/task-review/SKILL.md` and follow it as
  well; `full` is meant for this one.
- Anything else: run nothing and review nothing. Say that there is no such
  mode, name the forms - `/task-review`, `/task-verify`,
  `/task-verify full`, `/task-review /task-verify`, the last also
  with `full` - and stop.

## Together with `/task-review`

Called alone, this check runs whatever a review has said and also when there
was none. Its status then says nothing of the review.

When both were called in one message, the order is the same whichever was typed
first:

1. Print the state (below). Then the review, as its own text says, to its end.
2. Print the state again. The checks start only when the review was done, no
   file of the task has changed since the first print, and no finding blocks.
   Otherwise start none of them: the status is NOT STARTED, with the reason and
   the checks that the change needs.
3. The checks.
4. Compare the last state with the first one; for `internal/`, which the state
   does not show, write its diff once more and compare it with the one in the
   folder of the review. When a file of the task differs, the review is out of
   date, whatever the status of the checks: say that it takes a new
   `/task-review`. Review nothing yourself, change no finding and fix nothing.
   Then delete that folder, also when no check was started.
5. The report: that of the review without its part "Ready or not", in the form
   its own text asks for; then the one below; at the very end that part, which
   stays with the review.

## Which checks

Read "Checks" in `AGENTS.md` first: it describes the kinds of a change and says
how the kind is found, when a doubt adds a check and when the browser tests are
added. The table here is the one home of the final checks of each kind. Do not
work from a list you remember.

| Kind of change | The final check | Added when |
|---|---|---|
| Documentation | no check of the code | - |
| Instructions of the agents | what they name exists; their meaning is read by `/task-review`, which such a change needs | `.claude/skills`, `.claude/agents`: `claude plugin validate --strict .claude` |
| Comments alone, in the code | the standard set | a comment that a tool acts on - a directive such as `eslint-disable` or `@vitest-environment`, a comment in a migration, which Prisma compares as a whole file: the checks it reaches |
| Comments alone, in any other configuration file | no check of the code | a comment that a tool acts on: the checks it reaches |
| Cosmetic UI, animation | the standard set | - |
| Local functionality | the standard set | sockets, processes, time limits: the infrastructure group; a changed test of the infrastructure or the PostgreSQL group: its file |
| API | the standard set | a query, a transaction, rows of another person: the PostgreSQL files that cover it |
| Database | the standard set, the PostgreSQL group | a migration: the production build |
| Configuration of a tool that the build does not read | every check whose tool reads it: `.gitignore`, Knip - Knip; ESLint - lint, Knip; gitleaks - the secret scan and the tests of the hooks, which take its rules over; Vitest - its groups, `typecheck:tests`, lint, Knip; Playwright - the browser tests, `typecheck:tests`, lint, Knip | - |
| Infrastructure, dependencies, any other configuration | the standard set, the production build | a package: `npm audit --omit=dev`, `npm ls --all`; mail, TLS, `server.js`: the infrastructure group; Prisma, NextAuth: the PostgreSQL group |
| Authentication and security | the standard set, the PostgreSQL group, the production build | mail, the caller's address: the infrastructure group |
| A workflow of CI | Knip, which reads the workflows; the rest is checked by CI | - |
| Git hooks and their rules | the tests of the hooks: `internal/README.md`, "The guard" | - |
| Architecture, a release | full verification | - |

- The standard set: the three type checks, lint, Knip and the fast group, one
  after another ("Running them" below).
- The production build: `npm run build`. The commands of the groups and of the
  browser tests in Firefox and WebKit:
  `docs/agent-operations/TESTING_STRATEGY.md`, "Groups and commands" and
  "Browser tests".
- Full verification: the standard set, `npm audit`, the secret scan, the
  infrastructure group, the PostgreSQL group, the production build and the
  browser tests, also in Firefox and WebKit.
- The final check always looks for secrets, also in documentation, and runs
  `npm audit` with every change of the code or the packages of this
  repository.
- The browser tests in Firefox and WebKit are added before a release, and with a
  substantial update of the interface: Next.js, React, Radix, Tailwind or
  another library of the interface, the animations.

1. Read the whole change of the task, its content and not only the names of its
   files: everything since the branch left `main` - committed, staged, not
   staged and new -, not its last commit and not what came after the last push.
   The state below lists the files, and `git status --short` shows one that is
   staged in one form and lies in the folder in another: the form in the folder is
   checked. A deleted or renamed file belongs to the change, and so does what
   still points at it. In `internal/`, a repository of its own without a remote
   and without working branches, the change is what is not committed and the
   commits that the task made, as the conversation names them. Without a change in
   either repository, say so and run nothing, unless the mode is `full`.
2. Name the kinds it belongs to and take the checks of the column "The final
   check" for all of them, with what the last column adds to it. Each command
   once. With `full`, take full verification and what the last column adds. A
   check that the table asks for is never left out to save time.
3. Where the table asks for the PostgreSQL files that cover the change and
   not for the whole group, "Tests against a real PostgreSQL" in
   `docs/agent-operations/TESTING_STRATEGY.md` names them.
4. Where the table asks whether what the instructions name exists, look up every
   command, file and section that a changed text names. `claude plugin validate`,
   where the table asks for it, finds a header that cannot be read and a missing
   description, but no misspelt field and no model or effort that does not exist.
   What the texts mean - a contradiction, a case without an answer - is not judged
   here: `/task-review` reads that, and the report says that such a change needs
   it.
5. The checks see the working folder, not the index and not a commit. Say in the
   report what the results speak for:
   - The folder holds a commit and nothing else: for that commit.
   - A file of the task is not committed, or staged in another form than it has
     there: for the content in the folder. Name what has to be staged as it lies
     there, or the commit will not be what was checked.
   - The folder also holds work that is not of the task: when it cannot reach a
     check of this run, say why, and it changes nothing. Otherwise the results
     speak for the mixture alone, and the status is INCOMPLETE. Name the files.
     The owner takes the two apart and the checks run again; or the commit goes
     to CI, which checks it without them.

## Results that still hold

This is for the checks that are chosen one by one. Full verification - asked
for with `full` or by the table - takes nothing from an earlier run: it runs
every check anew.

A check that has passed earlier in this conversation, also during the work, is
not run again while its result holds. For that the command, its output and the
same state before and after it have to stand in the conversation itself; what a
summary of the conversation says of them is no proof. This prints the state, in
the top folder of the repository; nothing is written to a file. It knows the
public repository only:

```bash
base=$(git merge-base HEAD origin/main) || echo "no base: no result can be reused"
echo "base $base  HEAD $(git rev-parse HEAD)  index $(git ls-files -s | git hash-object --stdin)"
{ git -c core.safecrlf=false diff --name-only --no-renames -z "$base"; git ls-files --others --exclude-standard -z; } |
  sort -zu | while IFS= read -r -d '' file; do
    if [ -f "$file" ]; then echo "$(git hash-object -- "$file")  $file"; else echo "deleted  $file"; fi
  done
stat -c '%n  %s  %Y' node_modules/.package-lock.json .env .env.local 2>/dev/null
node --version
```

Print it before the first check, and again each time a check, or a few that
ran side by side, have ended. Then compare:

- **Nothing differs, or only `HEAD` or the index does:** the results hold.
  The checks of the code read the working folder, and a commit of the same
  content changes nothing for them. What they speak for is seen anew (point 5
  above): a commit of a part of the folder is not what was checked.
- **Only documentation, instructions of the agents, a workflow of CI or the
  configuration of a tool that the build does not read differ:** the checks that
  do not read the file hold. Knip reads the workflows and `.gitignore`. Whether
  a test, a script or a tool reads the file is looked up, not assumed.
- **Any other file differs:** what the table above names for such a change runs
  again; where it names the standard set, the whole set. The build, the
  infrastructure group, the PostgreSQL group and the browser tests run
  again, each of them, when the difference reaches it.
- **The base, a dependency, a configuration file that the build reads (of
  TypeScript, Next.js, Tailwind), a helper of the tests, an environment file or
  the version of Node.js differs:** no result holds.
- **Never reused**, wherever the change asks for them: `npm audit`, the
  secret scan and the tests of the hooks. Their answer depends on more than
  this state shows.

The state does not show everything a check reads. When it is known that since
then packages were installed, the Prisma client or other generated files were
made anew, the server of the test database got another version, or the
environment was changed, the results that depend on it do not hold. What a check
of the same run writes does not count.

Only a pass can be reused: not a check that failed, was skipped, was blocked
or was cut off. Without a printed state, or where it cannot be shown that the
result holds, run the check again.

In both modes the state is printed, as it also shows an edit made during the
run. When it changed while a check was running, the result of that check
belongs to neither state. Let what has started end, read the changed files
again - the choice of the checks may be another one now -, apply the list to
the results of this run, and run once more what does not hold. When a result
is lost this way a second time, stop: the status is INCOMPLETE, and the report
says why.

## Running them

- **The standard set:** open `package.json` and take the steps of its `check`
  script. Run each as a command of its own, in that order - not `npm run
  check` itself, which stops at the first failure.
- **Go on after a failure,** so that one failed check does not hide the
  others. Skip a check only when an earlier failure leaves it nothing to say,
  and say that you skipped it.
- **Dependencies:** `npm audit`, and where the table asks for them
  `npm audit --omit=dev` and `npm ls --all`, which has to end without an error.
  The audit asks the npm registry, so without a network it is not run. What a
  finding means: "A vulnerability" below.
- **The Prisma client** that the checks read is the one generated last. When
  `prisma/schema.prisma` changed in more than its comments and the conversation
  does not show that `prisma generate` ran after it, the type checks, the tests
  and the build ran against the old client. Their pass does not confirm the
  change of the schema, and the status is INCOMPLETE.
- **Nothing is installed** - no tool, no browser, no package -, and a dev
  server that is running is not stopped.

The PostgreSQL group and the browser tests run on a throwaway database only:

- It runs when `TEST_DATABASE_URL` is already set. `lib/test-database-guard.ts`
  decides whether that database may be used. Never change the guard, never
  look for a way round it, and never point the variable at the database the
  app is configured for.
- When the variable is not set, do not start Docker or any other service on
  your own. Ask the owner, once in a run, whether to start the throwaway
  database that `docs/agent-operations/TESTING_STRATEGY.md` describes - and
  only when the group, a file of it or the browser tests are among the checks of
  this run, as they always are in full verification. With a yes, start it as
  written there, run the tests and remove the container afterwards. Without a
  yes, report them as not run.
- The browser tests also need the browsers of the installed Playwright:
  Chromium, and Firefox and WebKit for the run in those. When one is missing the
  run says so at once: report it as not run.

## A vulnerability

When the task changes the dependencies, any finding fails the check, also one
that was there before: "Changing dependencies" in
`internal/docs/project-context/DATABASE_LOCAL.md` asks both audits for 0. The
rest of this section is for every other task.

`npm audit` can find something new although no package has changed. So look at
each finding before it gets a meaning: the package and its version, the
severity, the advisory, whether the running application uses the affected code
or only a tool does, and whether input from outside reaches it. Say what you
could not find out. Then:

- **It belongs to the change** when the change starts to use the affected code
  or opens a way to it - a new route or input, a guard that was removed. Where
  the change may have done that and you cannot show that it has not, it counts as
  well. The check has failed.
- **It was there before the change** otherwise. It is no defect of the task, and
  the check has not failed because of it. It is not accepted either: report it
  under "Risks", with what it means for this task and, apart from that, for the
  project - whether a row of the register, the launch checklist or a decision of
  the owner covers it, or that a row is owed.
- **It needs the owner's decision** when it was there before, nothing of that
  covers it, and it is high or critical in what the running application uses, or
  input from outside reaches it whatever its severity. Ask the owner whether it
  is fixed first or the risk is accepted, and until the answer the status is
  INCOMPLETE. The answer to fix it is not the fix: the status stays INCOMPLETE
  until the vulnerability is gone and the checks that the fix needs have passed.
  A risk that the owner accepts is covered by that decision, which is also the
  word for its row in the register: write the row when the run is over, by the
  rules of the register. Never accept a risk in the owner's place, and never call
  a severity low because the task does not touch it.

## Secrets

Gitleaks over the whole history and its commit messages, the uncommitted
change and the new files of the public repository; `internal/` is never
published and is not scanned. Start it in the top folder of the repository:
the private rule file takes over the public one by its path from there.

- The program: the one the Git hooks use - `internal/README.md`, "The
  guard", says where it is. Without it, a `gitleaks` on `PATH`. With
  neither, do not install or download anything: report the scan as not run.
- The rules: the rule file of the guard, named in the same place. It holds
  the standard rules, the public ones of the project and the private ones.
- Without `internal/`: scan with the public rule file, `--config
  .gitleaks.toml`. Say beside the result that the private rules and the list
  of private strings were not available.
- The history: `<gitleaks> git --redact --no-banner --no-color --config
  <rule file> --log-opts="-m --full-history --all" .` Git shows what a merge
  commit itself changed only with `-m`.
- The messages of the commits and tags, and the names of the refs, with
  `pipefail` set: `sh internal/guard/messages | <gitleaks> stdin --redact
  --no-banner --no-color --config <rule file>`. The script leaves out only what
  `internal/README.md`, "The guard", names as accepted in a published message.
  Where the script is not there, Git gives the text instead, in front of the
  same `<gitleaks>` command: `{ git log --all --format=%B && git for-each-ref
  --format='%(refname) %(contents)'; }`
- What is staged: `<gitleaks> git --pre-commit --staged` with the same
  options and without `--log-opts`. What is not staged: the same without
  `--staged`, and with `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.safecrlf
  GIT_CONFIG_VALUE_0=false` before the command, so that Git prints no notes
  about line endings.
- New files that Git does not track yet: `git ls-files --others
  --exclude-standard` lists them. That leaves out everything ignored -
  `internal/`, the environment files, what the tools write. Scan each listed
  file with `<gitleaks> dir --redact --no-banner --no-color --config <rule
  file> <file>`. Never scan a whole folder: the working folder holds ignored
  files with real secrets.
- The installed hooks, where `internal/` is there: `cmp` each of the two in
  `internal/guard/` with its copy in `.git/hooks/`. A difference fails the
  check. When the task changed the hook, the report names installing it as the
  next step; until then this is no pass either.
- What a push would publish, where `internal/` is there **and `git log
  --oneline HEAD --not --remotes=origin` names a commit**: the check of the
  hook itself, without a push. It also compares the list of private strings,
  and it asks the remote for its refs: `b=$(git branch --show-current);
  printf 'refs/heads/%s %s refs/heads/%s %s\n' "$b" "$(git rev-parse HEAD)"
  "$b" 0000000000000000000000000000000000000000 | sh internal/guard/pre-push
  origin "$(git remote get-url --push origin)"`. It says nothing and ends
  with 0 when it has no objection; report how many commits it looked at.
  Without such a commit do not run it, and write "no unpublished commits" -
  that is not a pass. It never sees what is not committed: the hooks look at
  that when it is committed and pushed.

Always with `--redact`. A scan has passed only when it ended with 0, its last
line says that no leaks were found, and no line of it is marked `ERR` or
`FTL`: gitleaks ends with 0 also when Git could not read something. The scan
of the history has to name more than 0 commits. A scan without all of this is
a failed check, not a clean one. Do not dismiss a finding on your own.

Never copy a sensitive value into the report - a secret, a token, a password,
a connection string, a string of the private list, a personal address. Name a
finding by its rule, its file and its line. This holds also when a message of
a tool has to be quoted: put `[redacted]` where the value stands.

## The report

Short, in this order. A part with nothing in it is left out, the first one
never.

1. **The status**, what decides it, the mode, the kinds of the change and what
   the results speak for (point 5 of "Which checks"):
   - **FAILED:** a check that ran has failed. It stays so when something is
     missing as well, and when the failure was there before the change; then say
     how that was shown.
   - **INCOMPLETE:** nothing has failed and something is missing. Name it: a
     required check that did not run or was cut off; the owner's look at the
     present state, where the table of `AGENTS.md` asks for it and the
     conversation does not show it; results that speak for a mixture; a Prisma
     client older than the schema; a vulnerability that waits for the owner's decision or for its fix.
   - **PASSED:** every required check has passed or its result holds, and
     nothing of the above is missing.
   - **NOT STARTED:** no check was started, because of the review in the same
     message or because there is no change.

   It is the status of the checks alone. Do not write that the task is ready,
   finished or may be committed or merged. Without a review in this run say so
   in a line: "Review: not a part of this run", and there, too, that a change of
   instructions still needs one: a review is no check that is missing here.
2. **Checks that ran**: a table with the command, passed or failed, and the
   numbers the tool printed. For a failure the file, the line and the message
   as the tool printed it; do not guess a cause that the output does not show.
3. **Results that were reused**: the check, when it ran, and what shows that it
   still holds.
4. **Not run**, each with its reason:
   - required and missing: no database, no gitleaks, no network, or stopped by
     the review of the same message;
   - left to CI, in a line: what this change did not need here and CI runs
     (`docs/agent-operations/TESTING_STRATEGY.md`, "CI"). With documentation or
     instructions alone CI leaves the checks of the code out too: say that
     nobody runs them;
   - not needed, in a line, with what in the change gives the reason.
5. **Risks and limits**: the vulnerabilities, a doubt that added a check, what a
   check could not see.

The public and the internal repository are reported apart when both were
changed.
