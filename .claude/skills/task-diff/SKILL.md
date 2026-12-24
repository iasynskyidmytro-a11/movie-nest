---
name: task-diff
description: Write the whole change of the current task into one diff file for a review outside Claude Code, after the commit hook has looked for known secrets and private strings. Changes no source file, no index and no history.
argument-hint: "[what belongs to the task, when the conversation does not say it]"
disable-model-invocation: true
---

Write the change of the current task into one file under `.task-diffs/`, which
Git ignores. The owner gives that file to a reviewer outside this computer, so
it holds the whole change of the task and nothing else.

Nothing but that file changes: no edit, no staging, no commit, no fetch, no
push. Do not review the change and run no other check.

## 1. What belongs to the task

```bash
cd "$(git rev-parse --show-toplevel)" && git symbolic-ref --short HEAD
export GIT_OPTIONAL_LOCKS=0
rm -f ".task-diffs/$(git symbolic-ref --short HEAD | tr -c 'A-Za-z0-9._\n-' '-').diff"
base=$(git merge-base HEAD origin/main) && echo "base $base"
git log --oneline "$base..HEAD"
git -c core.quotePath=false diff --name-status -M "$base" HEAD
git -c core.quotePath=false status --short --untracked-files=all
```

The file of an earlier run goes first: whatever stops this run, an old diff is
not taken for the present one. The rest lists the commits since the common
ancestor with `main` and the files that they changed, then what is staged,
unstaged and untracked. No branch or no base: stop and say so.

Read the change of every file, not its name alone, and sort all of it into the
change of the task and the rest. What the owner wrote after the command decides
first, then this conversation. Ask the owner, in one question that names the
files, and write nothing before the answer when

- neither of them says what the task is,
- it is not clear for a file or a commit whether it belongs to the task,
- a file holds changes of the task and others: it goes in whole with the
  owner's word, or the owner separates the changes first. What of others may
  leave this computer is never your decision.

An untracked file with keys, local settings or data never belongs to the task,
also when `.gitignore` does not name it.

## 2. The file

Put every file of the task into one of the two lists, by its path from the top
folder: `new` for the untracked ones, `files` for the others, a deleted one
too, and a renamed one under both of its names. Run it as one command:

```bash
(
  set -euo pipefail
  cd "$(git rev-parse --show-toplevel)"
  files=(
    'path/of a/changed file'
  )
  new=(
    'path/of/an/untracked file'
  )
  stop() { echo "NO EXPORT: $*" >&2; exit 1; }
  out=.task-diffs/$(git symbolic-ref --short HEAD | tr -c 'A-Za-z0-9._\n-' '-').diff
  rm -f "$out"
  # Without any path Git writes every change, also what is not of the task.
  [ $((${#files[@]} + ${#new[@]})) -gt 0 ] || stop "both lists are empty"
  base=$(git merge-base HEAD origin/main) || stop "no common ancestor with main"
  # A copy of the index and a store of its own for new objects: Git shows an
  # untracked file, and the hook a diff, only when an index names it.
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  cp "$(git rev-parse --git-path index)" "$tmp/index"
  mkdir "$tmp/objects"
  export GIT_ALTERNATE_OBJECT_DIRECTORIES="$(git rev-parse --path-format=absolute --git-path objects)"
  export GIT_OBJECT_DIRECTORY="$tmp/objects" GIT_INDEX_FILE="$tmp/index"
  [ ${#new[@]} -eq 0 ] ||
    git --literal-pathspecs -c core.safecrlf=false add --intent-to-add -- "${new[@]}"
  git --literal-pathspecs -c core.quotePath=false -c core.safecrlf=false diff \
    --no-ext-diff --no-textconv --no-color --full-index -M "$base" -- \
    "${files[@]}" "${new[@]}" > "$tmp/diff"
  [ -s "$tmp/diff" ] || stop "the diff is empty"
  # The hook gets the diff as two new files, so that it also sees what was
  # removed. One is the diff as it is. In the other the lines stand without the
  # sign in front and without the mark that excuses a line, as both can hide a
  # secret from a rule. A NUL would make a file binary, and the hook skips it.
  tr -d '\000' < "$tmp/diff" > "$tmp/plain"
  LC_ALL=C sed 's/^[-+ ]//; s/gitleaks:allow/gitleaks_allow/g' "$tmp/plain" > "$tmp/bare"
  git read-tree HEAD
  for f in bare plain; do
    git update-index --add --cacheinfo "100644,$(git hash-object -w --stdin < "$tmp/$f"),$f.diff"
  done
  n=$(wc -l < "$tmp/diff" | tr -d ' ')
  [ "$(git diff --cached --numstat)" = "$n"$'\t0\tbare.diff\n'"$n"$'\t0\tplain.diff' ] ||
    stop "the hook would not see every line"
  log=$(sh internal/guard/pre-commit 2>&1) || {
    printf '%s\n' "$log" >&2
    case "$log" in *Line:*) grep -an '^diff --git ' "$tmp/diff" >&2 ;; esac
    stop "the commit hook refused the diff or could not run"
  }
  mkdir -p .task-diffs
  mv "$tmp/diff" "$out" || { rm -f "$out"; stop "the file cannot be written"; }
  echo "$out: $(grep -ac '^diff --git ' "$out") files, base $base"
  grep -a '^Binary files ' "$out" || true
)
```

It compares the working folder with the base, so a commit of the same content
changes nothing in it. For a file that is staged in one form and lies in the
folder in another, the form in the folder is written: name such a file in the
report.

Compare the number of files with the lists, a renamed file counted once. When
they differ, delete the file and say why.

## 3. When there is no file

The command writes the file only after the commit hook of the project has
looked at the whole diff and had no objection. The hook refuses a secret that
the rules of Gitleaks recognise and a private string of its own list, in an
added, a removed or an unchanged line, and such a string in the name of a file.
Without `internal/`, or when a step fails, there is no file either. A file is
no proof that the diff holds no secret: one that no rule knows passes.

Without a file nothing is handed over: do not write the diff in another way, do
not show it in the conversation, and do not change the command, the hook or its
rules.
Name the rule and the file - the number of the line is that of the diff, the
list below it says where each file begins -, never the value. The hook does not
say where a private string stands: report that and do not look for it.

A made-up value that is accepted under its own path is refused here too, as the
diff has another path. That is accepted: do not dismiss a finding, and do not
offer to leave a file of the task out for it. A review needs the whole change.

## 4. The report

- the path of the file, or that there is none and why;
- the branch and the base commit;
- the number of files in it, and the binary ones, of which it holds the name
  alone;
- what was left out, each with its reason;
- the result of the check: what the hook refused, or that it found nothing its
  rules and its list know - not that the diff holds no secret.
