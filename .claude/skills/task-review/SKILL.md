---
name: task-review
description: Have the whole change of the current task reviewed by an independent reviewer against the agreed task, AGENTS.md and the rules of the code it touches. Reports only - runs no checks and changes nothing.
disable-model-invocation: true
---

Have the whole change of the current task reviewed by the agent `task-reviewer`
(`.claude/agents/task-reviewer.md`). It has not seen this conversation or your
memory and can only read; the directions of the review and the form of its
findings stand in its file. You collect what it needs, start it and hand over
what it found; you do not review the change yourself.

This is a review only: do not edit, format, stage, commit or push anything, even
when a fix is obvious. Do not run the tests, lint, the type checks or the build
either, and do not rebuild the scan for secrets and private strings:
`/task-verify` and the Git hooks do that.

The review has no argument of its own. When this text ends with a line that
starts with `ARGUMENTS:`, it can hold:

- `/task-verify`, also with `full`: the owner called both, and Claude Code
  loaded this text alone. Read `.claude/skills/task-verify/SKILL.md` and follow
  it as well; `full` is meant for it.
- `full`, with the text of `/task-verify` in the same message: the same, and
  there is nothing to read.
- Anything else, also `full` alone: review nothing and run nothing. Say that
  there is no such mode, name the forms - `/task-review`, `/task-verify`,
  `/task-verify full`, `/task-review /task-verify`, the last also with `full` -
  and stop.

When `/task-verify` was called in the same message, its text says how the
two go together and in what order the parts of the report stand.

## 1. The agreed task

Take it from this conversation: what the owner asked for, the criteria for
accepting it, the plan, and every departure the owner agreed to on the way. In
the owner's own words, not in yours. A finding that the owner asked to have
fixed is a requirement by now and stands there as what the owner asked for.

When the conversation does not hold the task, or only a summary is left of it
and a requirement is no longer certain, ask the owner in one question and start
nothing before the answer. Do not work the task out from the diff.

## 2. The change

What belongs to it and when the owner is asked: section 1 of
`.claude/skills/task-diff/SKILL.md`, without its line that removes a file - the
owner's export stays. Files that do not belong to the task are listed, not
reviewed.

Write the whole diff into a new folder in the scratchpad of the session, never
inside the repository. `files` and `new` are the two lists that section 2 of the
same file describes; a list without files stays empty. Run it as one command:

```bash
(
  repo='the top folder of the repository'
  base='the commit to compare with'
  out='the new folder/change.diff'
  files=(
    'path/of a/changed file'
  )
  new=(
    'path/of/an/untracked file'
  )
  stop() { rm -f "$out"; echo "NO DIFF: $*" >&2; exit 1; }
  export GIT_OPTIONAL_LOCKS=0
  part() {
    git --literal-pathspecs -c core.quotePath=false -c core.safecrlf=false diff \
      --no-ext-diff --no-textconv --no-color "$@"
  }
  cd "$repo" && : > "$out" || stop "no folder to read or to write"
  count() { grep -ac '^diff --git ' "$out"; }
  if [ ${#files[@]} -gt 0 ]; then
    part -M "$base" -- "${files[@]}" >> "$out" || stop "Git, tracked files"
    changed=$(part --name-only --no-renames "$base" -- "${files[@]}") ||
      stop "Git, list of the tracked files"
    [ "$(printf '%s\n' "$changed" | grep -c .)" -eq ${#files[@]} ] ||
      stop "a path in files has no change"
  fi
  # Git ends with 1 here for a difference and for a file it cannot open.
  tracked=$(count)
  for f in "${new[@]}"; do
    part --no-index -- /dev/null "$f" >> "$out"
    [ $? -eq 1 ] || stop "Git, $f"
  done
  [ $(($(count) - tracked)) -eq ${#new[@]} ] || stop "a new file is missing"
  [ -s "$out" ] || stop "the diff is empty"
  echo "DIFF COMPLETE: $(count) files, $(wc -l < "$out") lines"
)
```

The commit to compare with is the common ancestor with `main` that the listing
printed. When the task wrote in `internal/`, run the same for that folder, into
`internal.diff`: there it is the commit before the first one of the task, or
`HEAD` when the task has none.

Only the line `DIFF COMPLETE` says that a diff is whole. When a run ends without
it, start no reviewer: the review was not done.

## 3. The brief

It has these parts and no other. A part without content says "none".

- **Task:** the owner's words.
- **Criteria:** the owner's.
- **Plan:** its path, or its text when it is in the conversation alone.
- **Agreed on the way:** each departure and decision with the owner's words.
- **The change:** the branch, the base commit, the full path of the diff as the
  Read tool takes it, its number of lines, the files of the task, and those of
  them that are staged in another form than they have in the folder - the diff
  holds the form in the folder; the same for `internal/`, and with it that the two
  repositories are looked at and reported apart.
- **Not of the task:** the files that are left out.
- **Language of the report:** the one the owner writes in.

Before its report is there, the reviewer learns nothing of what you or anybody
else thinks of the change: not your reasons, doubts and known weak spots, not
that checks have passed, not what another review has found or has not found. A
departure that you know of and nobody agreed to does not go into the brief
either: it stands in your remarks after the report. To the owner, too, you say
nothing of your own on the change before the report is there.

## 4. The reviewer

Start `task-reviewer` with the brief as its whole prompt, and give no model and
no effort with it: those of its file hold, whatever this conversation runs on.
Always a new one, also after a fix and also when only a little has changed:
never go on with an earlier one, and do not send it a message while it works.
Then wait for its report. A `/task-verify` of the same message starts no check
before it.

The review **was not done** when a diff could not be written whole, when the
agent could not be started, failed, was stopped or is marked as partial, when
its report does not end with the line `REVIEW COMPLETE`, or when that line names
fewer lines than a diff has. Do not take up its half, do not review in its
place, and let the owner decide on a new start. A `/task-verify` in the same
message then starts no check.

When the report is there, write each diff once more into another file and
compare. When one has changed meanwhile or cannot be written, the review is out
of date.

Delete the folder at the end, also when the review was not done. With a
`/task-verify` in the same message it stays until the last comparison of that
one.

## 5. The report

When the review was not done, the report begins with that and the reason, and
says that nothing follows from it for the change. It has no findings, and "Ready
or not" is no.

Otherwise:

1. **The report of the reviewer**, whole and word for word: nothing shortened,
   merged, translated, softened or left out.
2. **Your remarks**, apart from it: where you disagree and why, with the file
   and the line. A finding stays a finding; the owner decides on it. Then what
   you know and the reviewer could not, such as a departure nobody agreed to.
3. **Ready or not** - to be committed, or, when it is committed, to be merged -
   and what stands in the way. It is no with a finding that blocks, also with
   one you disagree with, with a review that is out of date, and as long as the
   table of `AGENTS.md` asks for the owner's look and the conversation does not
   show it. Name the checks the change needs by the table of
   `.claude/skills/task-verify/SKILL.md`, "Which checks", and whether this
   conversation shows that they ran after the last edit. Before a commit name
   also what has to be staged as it lies in the folder, or the commit will not be
   what was reviewed.
   When a `/task-verify` was called in the same message, this part stands at the
   very end, after its report. It is then no as well with any status but PASSED,
   and a PASSED does not make up for a review that is out of date because a file
   of the task has changed during the checks: that takes a new review.
4. **What was left out:** the files that are not of the task.

The brief is not printed: the report says in a line that the owner can ask for it.
Then give it word for word, as the reviewer got it; when the conversation does not
hold it any more, say so and do not write it anew.

The public and the internal repository are reported apart when both were
changed.

Nothing is fixed. Never copy a secret or a private value into the report or out
of the brief.
