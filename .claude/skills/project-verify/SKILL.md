---
name: project-verify
description: Run the checks of this project one by one and report the result of each - full verification, or extended verification of the change that is about to be pushed. Changes nothing.
argument-hint: "[full | extended]"
disable-model-invocation: true
---

Run the checks of this project and report what passed, what failed and what
was not run. Change nothing: no fix, no formatting, no staging, no commit, no
push. What a check writes into an ignored folder (`.next/`, `coverage/`) is
not a change.

The mode is the word typed after the command. It arrives at the end of this
text as a line that starts with `ARGUMENTS:`. The word `extended` there means
extended verification. No such line, or any other word, means full
verification. Name the mode in the first line of the report.

1. Read "Checks" in `AGENTS.md`. It says what full and extended verification
   are and what counts as passing. Do not work from a list you remember.
2. The standard set, in both modes. Open `package.json` and take the steps of
   its `check` script. Run each as a command of its own, in that order - not
   `npm run check` itself, which stops at the first failure.
3. Go on after a failure, so that one failed check does not hide the others.
   Skip a check only when an earlier failure leaves it nothing to say, and
   say that you skipped it.
4. The infrastructure group, the PostgreSQL group and the production build.
   - Full verification runs all three.
   - Extended verification runs those that the change about to be pushed
     can break. The change is the commits the remote-tracking branch does
     not have and what is not committed. Read the change itself, not only
     its titles and its list of files: `git log -p @{upstream}..HEAD`
     (`origin/main..HEAD` when the branch has no upstream), `git diff
     HEAD`, and the new files that Git does not track yet (`git ls-files
     --others --exclude-standard`). Decide by the table of `AGENTS.md` and
     by "Tests against a real PostgreSQL" in
     `docs/agent-operations/TESTING_STRATEGY.md`. Say for each of the three
     why it was run or left out. When it is not clear whether the change
     reaches one of them, run it.
5. Dependencies, in both modes: `npm audit`. A finding fails the check; give
   the number of findings by severity. It asks the npm registry, so without
   a network it is not run.
6. Secrets, in both modes: gitleaks over the whole history, the uncommitted
   change and the new files.
   - The program: the one the Git hooks use - `internal/README.md`, "The
     guard", says where it is. Without it, a `gitleaks` on `PATH`. With
     neither, do not install or download anything: report the scan as not
     run.
   - The rules: the rule file of the guard, named in the same place. It
     holds the standard rules and the private rules of the project.
   - Without `internal/`: scan with the public rule file, `--config
     .gitleaks.toml`. It holds the standard rules only. Say beside the
     result that the private rules and the list of private strings were
     not available.
   - The history: `<gitleaks> git --redact --no-banner --config <rule
     file> .`
   - What is staged: the same with `--pre-commit --staged` added. What is
     not staged: the same with `--pre-commit` added.
   - New files that Git does not track yet: `git ls-files --others
     --exclude-standard` lists them. That leaves out everything ignored -
     `internal/`, the environment files, what the tools write. Scan each
     listed file with `<gitleaks> dir --redact --no-banner --config <rule
     file> <file>`. Never scan a whole folder: the working folder holds
     ignored files with real secrets.

   Always with `--redact`. The result of a scan is its last line and its
   exit code: the scan of what is not staged also prints Git's notes about
   line endings as errors, and they are not findings. Do not dismiss a
   finding on your own.

Never copy a sensitive value into the report - a secret, a token, a
password, a connection string, a string of the private list, a personal
address. Name a finding by its rule, its file and its line. This holds also
when a message of a tool has to be quoted: put `[redacted]` where the value
stands.

The PostgreSQL group runs on a throwaway database only:

- It runs when `TEST_DATABASE_URL` is already set. `lib/test-database-guard.ts`
  decides whether that database may be used. Never change the guard, never
  look for a way round it, and never point the variable at the database the
  app is configured for.
- When the variable is not set, do not start Docker or any other service on
  your own. Ask the owner once whether to start the throwaway database that
  `docs/agent-operations/TESTING_STRATEGY.md` describes. With a yes, start
  it as written there, run the group and remove the container afterwards.
  Without a yes, report the group as not run.

Do not install a tool, a browser or a package, and do not stop a dev server
that is running.

Report in this form:

- The mode. For extended verification also what the change is and which of
  the three checks of step 4 it was given.
- A table with one row for each check: the command, passed, failed or not
  run, and the numbers the tool printed - tests passed, files checked,
  findings.
- For each failure: the file and the line, and the message as the tool
  printed it, without any sensitive value. Do not guess the cause when the
  output does not show it.
- What was not run, and why. If the private rules were not available, say
  so here as well.

Say "all checks pass" only when every check of the mode ran and passed. A
check of the mode that was not run - no test database, no gitleaks, no
network - leaves the verification incomplete: say so, name what is missing,
and do not call the change verified.
