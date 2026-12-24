---
name: task-pr
description: Open the pull request of the current published branch into main, or give the link of the one that is open. Commits, pushes and merges nothing.
disable-model-invocation: true
---

Open the pull request of the current branch and give its link. The start of this skill
is the owner's word for the pull request and for nothing else: no commit, no push, no
merge. When a step fails, say why and stop.

## 1. The branch

```bash
b=$(git symbolic-ref --short HEAD) && git fetch origin && echo "$b $(git rev-parse HEAD)"
git ls-remote --heads origin "refs/heads/$b"
gh pr list --head "$b" --base main --state open --json url -q '.[].url'
```

When a pull request is open, give its link and finish, whatever the last commits are.
Otherwise stop on `main`, and when the branch is not on GitHub or has another last
commit there: say so.

## 2. The title and the text

```bash
git log --format='%h %s%n%b' origin/main..HEAD
git diff -M origin/main...HEAD
```

In English: a short, specific title as a Conventional Commit, and a compact text:

```markdown
## Summary
- What has changed, for a person who does not know the task.

## Verification
- What was checked on this content, and the result.
```

The summary comes from the real change and does not retell the diff. The verification
holds only results that this conversation shows or the owner gives; no check that did
not run is called passed, and a limit that matters is named.

Both are published ("This repository is public" in `AGENTS.md`): no details of the
workflow, no logs, no content of internal documents, no internal ids. Write the title
and the text into a file each, in the scratchpad of the session and not through the
shell, and scan them: the `stdin` command that `/task-verify`, "Secrets", has for the
messages of the commits, but with these two files as its input. Without a clean scan, as
that section defines it, nothing is created. The scan knows the rules of the guard
alone: read both yourself for internal ids, private values and internal documents told
in other words. The list of private strings is not opened for that.

## 3. The pull request

`--head` keeps `gh` from pushing, and out of its file the shell does not interpret the
title:

```bash
gh pr create --base main --head "the branch" --title "$(cat "the title file")" --body-file "the text file"
```

Give the link that it prints, and finish.
