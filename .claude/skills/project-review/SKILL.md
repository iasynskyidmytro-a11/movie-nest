---
name: project-review
description: Review the whole change of the current task against the agreed task, AGENTS.md and the rules of the code it touches. Reports only - runs no checks and changes nothing.
disable-model-invocation: true
---

Review the whole change of the current task. This is a review only: do not
edit, format, stage, commit or push anything, even when a fix is obvious. Do
not run the tests, lint, the type checks or the build either, and do not
rebuild the scan for secrets and private strings: `/project-verify` and the
Git hooks do that.

There is no argument. When this text ends with a line that starts with
`ARGUMENTS:`, `full` there belongs to a `/project-verify` called in the same
message. With anything else, or with `full` and no `/project-verify`, review
nothing and run nothing: say that there is no such mode, name the forms -
`/project-review`, `/project-verify`, `/project-verify full`,
`/project-review /project-verify`, the last also with `full` - and stop.

When `/project-verify` was called in the same message, its text says how the
two go together and what the one report looks like.

1. The task. Take the agreed task from this conversation: what the owner
   asked for and what was agreed on the way. If the conversation does not
   hold it, ask the owner for it in one question before going on. Do not
   work the task out from the diff.
2. The change, as "The change of a task" in `AGENTS.md` describes it: the
   commits of the working branch, what is staged, what is not, the new files,
   the deleted and the renamed ones - all of it, also when a part is committed
   or pushed already. `internal/` apart, if the task wrote there.
3. Whose change it is. The working tree can hold the owner's own work beside
   the change of the task. Sort the changed files into those of the task and
   the rest - by the conversation, not by guessing. Review the first. List
   the rest without reviewing them. When you cannot tell for a file, say so
   and ask.
4. What to read. `AGENTS.md`, and from its table "Where to read" only the
   documents of what the change touches: the hard invariants and the
   matching sections of `docs/project-context/AI_DEVELOPMENT_GUIDELINES.md`
   for code, `docs/agent-operations/TESTING_STRATEGY.md` when tests or
   behaviour changed. Read the code around each change, not the changed
   lines alone, and not the files the change does not reach.
5. Check the change in each of these directions.
   - The task: what the change does that was not asked, what was asked and
     is missing, a decision taken without the owner.
   - Rules of the work: what does not follow `AGENTS.md` - the scope, the
     comments, the split between public and internal. Name the rule.
   - Architecture and contracts: a hard invariant broken, a layer doing the
     job of another, a contract of "Contract stability" changed without the
     confirmation or the mention it asks for, mappers out of step, an
     abstraction nothing needs yet, new infrastructure code without the four
     answers of § 17; logic copied where an existing helper fits; a copy
     changed while its twin was left behind (search for the twin, also
     outside the diff); something that still points at what was deleted or
     renamed.
   - Security: a guard of § 8 removed, weakened or missing on new code - the
     session check, `isSameOrigin`, `noStore`, a request limit; a route
     added to a list of exceptions without its reason; a secret, a private
     fact or data of a real person in a tracked file; input trusted without
     a check; a new dependency.
   - Failure paths and recovery, by § 15: a flag set when the operation
     failed, an upstream 404 with no way back, a state with no way out, a
     recovery path that cannot be reached.
   - Tests: a risk the change brings and no test covers, a significant path
     left out, a test that cannot fail or answers its own expectation, a
     test at the wrong level or a copy of an existing one, a check weakened
     or skipped, an `it.todo` nobody agreed to.
   - Documentation, for what the diff touches and no further: a document the
     change made untrue, a new description beside the old one instead of in
     its place, a fact now described in two places, a new document without a
     need of its own, a link that leads nowhere, a comment that breaks the
     rules of `AGENTS.md`. What was removed counts as much as what was
     added: a requirement, a decision or its reason lost; a temporary plan
     deleted before what it held was moved, or kept after its work was
     finished; an open obligation dropped, or a row of the register closed
     without confirmation.
   - Instructions of the agents, when the change touches them: a rule that
     says another thing elsewhere, a command, file or section that is named
     and does not exist, a case the rule leaves without an answer, a limit of
     the agent that was loosened.
   - Changes nobody asked for: files or lines outside the task.

Report the findings that matter as one list, the most serious first: what
blocks a commit, then what should be fixed, then what is worth knowing. For
each give its direction, the file and the line, what is wrong, why it
matters and how sure you are. A direction without a finding gets no section
of its own. Do not report matters of taste, and do not report what a linter
already checks.

A finding blocks when the change must not be committed or merged with it: the
agreed task is not met, the behaviour is wrong, a hard invariant, a contract
or a guard is broken, data or a secret is at risk. Say of each finding whether
it blocks.

Never copy a secret or a private value into the report: name its kind, its
file and its line.

Before the report, see whether a file of the task has changed since you read
it. Review again what changed and what it reaches, or say that the review is
out of date.

Then say whether the change is ready - to be committed, or, when it is
committed, to be merged: yes or no, and what stands in the way. It is no with a
finding that blocks, with a review that is out of date, and as long as the
table of `AGENTS.md` asks for the owner's look and the conversation does not
show it. Name the checks the change needs by the same table, and whether this
conversation shows that they ran after the last edit.

End with what you did not check.
