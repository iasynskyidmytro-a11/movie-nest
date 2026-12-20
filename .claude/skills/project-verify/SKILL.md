---
name: project-verify
description: The final check of the change of the current task - chooses the checks by the kind and the risk of the change, or runs all of them with `full`, and reports the result of each. Changes nothing.
argument-hint: "[full]"
disable-model-invocation: true
---

Run the checks that the change of the current task needs and report what
passed, what failed and what was not run. Change nothing: no fix, no
formatting, no staging, no commit, no push. What a check writes into an
ignored folder (`.next/`, `coverage/`, `test-results/`) is not a change.

## The mode

An argument arrives at the end of this text, in a line that starts with
`ARGUMENTS:`.

- No such line: the checks are chosen by the change. When the table asks for
  full verification, it is the same as `full`.
- `full`: full verification, whatever the change is and whatever ran before.
- Anything else: run nothing and review nothing. Say that there is no such
  mode, name the forms - `/project-review`, `/project-verify`,
  `/project-verify full`, `/project-review /project-verify`, the last also
  with `full` - and stop.

## Together with `/project-review`

When both were called in one message, the texts of both skills stand in it.
The order is then the same whichever was typed first:

1. The review, as its own text says, to its end.
2. A finding that blocks the commit or the merge ends the run: start no
   check, and name the checks the change needs as not started because of it.
   The change will be another one after the fix.
3. Without such a finding, the checks.
4. Before the report, whether the review still speaks of the present change.
   Print the state (below) before the review as well and compare it with the
   last one; for `internal/`, which the state does not show, look at its diff
   again. When a file of the task differs, review what changed and what it
   reaches once more and correct the findings - a finding that blocks now
   counts like one found at first. When that is not done, the report calls the
   review out of date, and the verdict is not "ready".
5. One report in the form below, not two.

The argument reaches both texts; `full` is meant for this one.

## Which checks

Read "Checks" in `AGENTS.md` first: what belongs to the change of a task,
which kind of change needs which checks, what the words mean. Do not work
from a list you remember.

1. Read the whole change, its content and not only the names of its files.
   Without a change in either repository, say so and run nothing, unless the
   mode is `full`.
2. Name the kinds it belongs to and take the checks of the column "The final
   check" for all of them, with what the last column adds to it. Each command
   once. With `full`, take full verification.
3. Where the table asks for the PostgreSQL files that cover the change and
   not for the whole group, "Tests against a real PostgreSQL" in
   `docs/agent-operations/TESTING_STRATEGY.md` names them.
4. For instructions of the agents and for skills no command gives an answer:
   compare the texts that state or use the changed rule, see that every
   command, file and section they name exists, and go through the cases the
   rule decides. Report this as read, not as run.
5. The checks see the working folder. When a file is staged in another form
   than it has there, or the folder holds the owner's own work beside the
   task, say that what was checked is not exactly what would be committed.

## Results that still hold

This is for the checks that are chosen one by one. Full verification - asked
for with `full` or by the table - takes nothing from an earlier run: it runs
every check anew.

A check that has passed earlier in this conversation is not run again while
its result holds. For that its output and the state it ran on both have to
stand in the conversation. This prints the state, in the top folder of the
repository; nothing is written to a file. It knows the public repository
only:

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
  content changes nothing for them.
- **Only documentation, instructions of the agents or a workflow of CI
  differ:** the checks that do not read the file hold. Knip reads the
  workflows. Whether a test, a script or a tool reads the file is looked up,
  not assumed.
- **Any other file differs:** the standard set runs again as a whole. The
  build, the infrastructure group, the PostgreSQL group and the browser tests
  run again, each of them, when the difference reaches it by "Checks" in
  `AGENTS.md`.
- **The base, a dependency, a configuration file (of TypeScript, ESLint,
  Vitest, Playwright, Next.js, Knip, Tailwind), a helper of the tests, an
  environment file or the version of Node.js differs:** no result holds.
- **Never reused**, wherever the change asks for them: `npm audit`, the
  secret scan and the tests of the hooks. Their answer depends on more than
  this state shows.

The state does not show everything a check reads. When it is known that since
then packages were installed, the Prisma client or other generated files were
made anew, or the environment was changed, the results that depend on it do
not hold. What a check of the same run writes does not count.

Only a pass can be reused: not a check that failed, was skipped, was blocked
or was cut off. Without a printed state, or where it cannot be shown that the
result holds, run the check again.

In both modes the state is printed, as it also shows an edit made during the
run. When it changed while a check was running, the result of that check
belongs to neither state. Let what has started end, read the changed files
again - the choice of the checks may be another one now -, apply the list to
the results of this run, and run once more what does not hold. When a result
is lost this way a second time, stop: the change is not fully checked, and
the report says why.

## Running them

- **The standard set:** open `package.json` and take the steps of its `check`
  script. Run each as a command of its own, in that order - not `npm run
  check` itself, which stops at the first failure.
- **Go on after a failure,** so that one failed check does not hide the
  others. Skip a check only when an earlier failure leaves it nothing to say,
  and say that you skipped it.
- **Dependencies:** `npm audit`. A finding fails the check; give the number
  of findings by severity. It asks the npm registry, so without a network it
  is not run.
- **The Prisma client** that the checks read is the one generated last. When
  `prisma/schema.prisma` changed and the conversation does not show that
  `prisma generate` ran after it, the type checks, the tests and the build ran
  against the old client. Their pass does not confirm the change of the
  schema, and the verdict says so.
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
  `pipefail` set: `{ git log --all --format=%B && git for-each-ref
  --format='%(refname) %(contents)'; } | <gitleaks> stdin --redact
  --no-banner --no-color --config <rule file>`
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

Short, in this order. A part with nothing in it is left out, the verdict
never.

1. **The verdict** and what decides it, beside it the mode and the kinds of
   the change. **Not ready:** a check failed or a finding blocks. **Not fully
   checked:** one of the points below is missing; name it here. **Ready** only
   when all of them are true:
   - every required check has passed, or its result holds;
   - the review, when it was a part of the run, speaks of the present change;
   - the owner has looked at the present state, where the table asks for it,
     and the conversation shows it;
   - the checks did not run against a Prisma client older than the schema.

   Without a review say that the verdict is about the checks alone.
2. **Findings of the review**, when there was one: what blocks, then the
   rest, in the form its text asks for.
3. **Checks that ran**: a table with the check, passed or failed, and the
   numbers the tool printed. For a failure the file, the line and the message
   as the tool printed it; do not guess a cause that the output does not show.
4. **Results that were reused**: the check, when it ran, and why it still
   holds.
5. **Left to CI**: the checks that this change did not need here and that CI
   runs, in a line. A check that was needed and is missing never stands here.
   With documentation or instructions alone CI leaves the checks of the code
   out too: say that nobody runs them, and that this change does not need them.
6. **Required and not run**: the check and the reason - no database, no
   gitleaks, no network, a blocking finding. With anything here the change is
   not called verified.

The public and the internal repository are reported apart when both were
changed.
