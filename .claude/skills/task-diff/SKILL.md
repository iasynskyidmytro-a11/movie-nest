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
  top=$(git rev-parse --show-toplevel)
  cd "$top"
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
  # The text to check holds the diff twice, so that what was removed is looked at
  # as well: first without the sign in front of a line and without the mark that
  # excuses one, as both can hide a secret from a rule, then as it is. A NUL would
  # make a file binary, and the hook skips it.
  tr -d '\000' < "$tmp/diff" > "$tmp/plain"
  LC_ALL=C sed 's/^[-+ ]//; s/gitleaks:allow/gitleaks_allow/g' "$tmp/plain" > "$tmp/text"
  cat "$tmp/plain" >> "$tmp/text"
  n=$(wc -l < "$tmp/plain" | tr -d ' ')
  # A Git folder without a commit around the same files: every line is new there.
  mail=$(git config user.email) || stop "no user.email"
  export GIT_DIR="$tmp/git" GIT_WORK_TREE="$top"
  git init -q
  git config user.email "$mail"
  # scan <rules> <list of names>: what the rules find in the text under each name -
  # the name, the rule and the place, never the value.
  printf '{{range .}}{{.File}}\t{{.RuleID}}\t{{.StartLine}}\t{{.EndLine}}\t{{.StartColumn}}\t{{.EndColumn}}\n{{end}}' > "$tmp/form"
  scan() {
    rm -f "$GIT_INDEX_FILE" "$tmp/report"
    sed "s/^/100644 $text"$'\t/' "$2" | git update-index --add --index-info
    internal/guard/bin/gitleaks.exe git --pre-commit --staged --redact --no-banner --no-color \
      --exit-code 0 --config "$1" --report-format template --report-template "$tmp/form" \
      --report-path "$tmp/report" "$top" 2> "$tmp/log" || stop "gitleaks could not run"
    grep -q 'leaks found' "$tmp/log" && ! grep -q ' ERR \| FTL ' "$tmp/log" || stop "gitleaks could not read the diff"
    LC_ALL=C sort "$tmp/report"
  }
  text=$(git hash-object -w --stdin < "$tmp/text")
  echo check.diff > "$tmp/names"
  scan internal/guard/gitleaks.toml "$tmp/names" > "$tmp/found"
  : > "$tmp/accepted"
  if [ -s "$tmp/found" ]; then
    # The same findings under the name of the file whose lines they stand in. A
    # renamed file, or a name that Git escapes, gives none.
    LC_ALL=C awk -F'\t' -v OFS='\t' -v n="$n" '
      FILENAME == ARGV[1] {
        if (/^diff --git /) {
          both = substr($0, 12); name = substr(both, 3, (length(both) - 5) / 2)
          file[++i] = both == "a/" name " b/" name ? name : ""
        }
        at[FNR] = i; next
      }
      {
        first = ($3 - 1) % n + 1; last = ($4 - 1) % n + 1; name = file[at[first]]
        if (last - first == $4 - $3 && at[first] == at[last] && name != "") { $1 = name; print }
      }' "$tmp/plain" "$tmp/found" | LC_ALL=C sort > "$tmp/named"
    cut -f1 "$tmp/named" | LC_ALL=C sort -u > "$tmp/names"
    # An exception of .gitleaks.toml accepts a finding when the public rules pass
    # it under that name, and find it there without the exceptions of that file.
    # What a built-in exception passes is found by neither and is not accepted. One
    # finding that is not accepted, and all of the text stays without a name.
    awk '/^\[/ { ours = /allowlist/ } !ours' .gitleaks.toml > "$tmp/strict.toml"
    scan "$tmp/strict.toml" "$tmp/names" > "$tmp/strict"
    scan .gitleaks.toml "$tmp/names" > "$tmp/public"
    LC_ALL=C comm -12 "$tmp/named" "$tmp/strict" | LC_ALL=C comm -23 - "$tmp/public" > "$tmp/accepted"
    [ "$(wc -l < "$tmp/accepted")" -eq "$(wc -l < "$tmp/found")" ] || : > "$tmp/accepted"
  fi
  # The hook gets every line: an accepted one under the name of its file, all
  # others without a name.
  { echo check.diff; cut -f1 "$tmp/accepted" | LC_ALL=C sort -u; } > "$tmp/names"
  LC_ALL=C awk -F'\t' -v part="$tmp/part" '
    FILENAME == ARGV[1] { number[$0] = FNR; next }
    FILENAME == ARGV[2] { for (l = $3; l <= $4; l++) own[l] = number[$1]; next }
    { print > (part (FNR in own ? own[FNR] : 1)) }' "$tmp/names" "$tmp/accepted" "$tmp/text"
  rm -f "$GIT_INDEX_FILE"
  i=0
  while IFS= read -r name; do
    i=$((i + 1))
    git update-index --add --cacheinfo "100644,$(git hash-object -w --stdin < "$tmp/part$i"),$name"
  done < "$tmp/names"
  [ "$(git diff --cached --numstat | awk '{ a += $1; d += $2 } END { print a, d }')" = "$((2 * n)) 0" ] ||
    stop "the hook would not see every line"
  log=$(sh internal/guard/pre-commit 2>&1) || {
    printf '%s\n' "$log" | awk -v n="$n" '/^Line:/ && $2 > n { $2 -= n } 1' >&2
    case "$log" in *Line:*) grep -an '^diff --git ' "$tmp/diff" >&2 ;; esac
    stop "the commit hook refused the diff or could not run"
  }
  mkdir -p .task-diffs
  mv "$tmp/diff" "$out" || { rm -f "$out"; stop "the file cannot be written"; }
  echo "$out: $(grep -ac '^diff --git ' "$out") files, base $base"
  grep -a '^Binary files ' "$out" || true
  cut -f1,2 "$tmp/accepted" | sort -u | sed 's/^/accepted by .gitleaks.toml: /'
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

A made-up value passes only where an exception of `.gitleaks.toml` accepts it:
that value in that file. In any other file, and in a file that the change
renames, it is refused. Do not dismiss a finding, and do not offer to leave a file
of the task out for it. A review needs the whole change.

## 4. The report

- the path of the file, or that there is none and why;
- the branch and the base commit;
- the number of files in it, and the binary ones, of which it holds the name
  alone;
- what was left out, each with its reason;
- the made-up values that `.gitleaks.toml` accepts, by file and rule, as the
  command lists them;
- the result of the check: what the hook refused, or that it found nothing its
  rules and its list know - not that the diff holds no secret.
