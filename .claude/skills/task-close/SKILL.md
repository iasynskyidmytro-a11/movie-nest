---
name: task-close
description: Close the current task after the owner has merged its pull request - confirm the merge and the runs of CI on main, bring the local main up, delete the merged branch, commit what the task changed in internal/. Stops at the first doubt.
disable-model-invocation: true
---

Close the current task after the owner has merged its pull request. The start of this
skill is the owner's word for what stands here and for nothing else: no merge, no new
commit on GitHub, no fix, no local check run again, no next task. Never use stash,
reset, restore or clean, and leave the changes and the branches of other tasks alone.

Sections 1 and 2 only read and fetch: when something in them is not confirmed, say what it
is and stop. When a later step fails or is in doubt, say what is done and what is not,
stop and ask. A new start goes through all of it again; what is done already is confirmed
and not done twice.

## 1. The merge and CI

```bash
git symbolic-ref --short HEAD
gh pr list --head "the branch" --base main --state merged --json number,url,headRefOid,mergeCommit
gh run list --commit "the squash" --json workflowName,status,conclusion
```

The branch is the one that this conversation shows to be the branch of the task, wherever
`HEAD` stands. When it shows none, or `HEAD` is on a branch that is neither that one nor
`main`, ask. There has to be one merged pull request: its `headRefOid` is the published
commit, its `mergeCommit` the squash. With several, ask.

Look at the runs once and do not wait. `CI` and `CodeQL` both have to be in the list -
right after a merge one can be missing -, and each run of these two has to be `completed`
with `success`. Runs of other workflows, such as Dependabot, do not count.

## 2. Nothing is lost

```bash
git fetch origin && git fetch origin "refs/pull/<number>/head"
git merge-base --is-ancestor "the squash" origin/main && echo "the squash is on main"
git diff --quiet "the published commit" "the squash" && echo "the content is the same"
git merge-base --is-ancestor "refs/heads/the branch" "the published commit" && echo "every commit is published"
git status --short --untracked-files=all
```

All three lines have to be printed; only a branch that an earlier start has deleted needs
no third one. The content is compared with the squash, as `main` may have moved on. An
uncommitted change of the task stops the closing; one of another task stays where it is
and is named in the report.

## 3. Git

```bash
git switch main && git merge --ff-only origin/main &&
  [ "$(git rev-parse main)" = "$(git rev-parse origin/main)" ] && echo "main is origin/main" &&
  git branch -D "the branch"
git ls-remote --heads origin "refs/heads/the branch"
```

When Git refuses or the line `main is origin/main` is missing, stop and move nothing out
of the way: a local `main` that is ahead passes the merge and is not the same. Only a
branch that is deleted already is no refusal. `-D` is needed because a squash hides the
merge from Git; section 2 has shown that nothing is lost.

GitHub deletes the branch itself after a merge. When it is still there, delete it only
as long as it stands at the published commit, which is compared in the deletion itself:

```bash
git push origin --delete --force-with-lease="the branch:the published commit" "the branch"
```

When that fails, leave the branch, give the message of Git as it stands, without a guess
at the cause, and ask.

## 4. The internal documents

Bring up to date what the task has changed there, by this conversation: its row in the
register, by "How to keep it" in that file; its plan, by "Temporary plans" in
`AGENTS.md`; a document that it made untrue. Whether a row is closed is decided by its
own "Done when" and by the owner, not by this skill. Nothing is written for the sake of
the closing, and a public document that needs a change is only named in the report.

```bash
git -C internal status --short
git -C internal diff HEAD -- "the file"
```

Read the diff of each file; when one also holds a change of another task, ask. Then
commit the files of the task by their paths, a new one after `git add` with its path:

```bash
git -C internal commit -m 'docs: the message' -- "the file"
```

So the commit takes nothing else, and what is staged or changed for other tasks stays as
it was. Without a change there is no commit.

## 5. The report

In short: the pull request and the squash, the runs of CI, the local `main`, the branch
here and on GitHub, the commit in `internal/`, what was left alone and what is still
open. Then stop.
