---
name: "source-command-refresh-catalog"
description: "Incremental TMDb catalog refresh (movies + TV) from the last logged window to today, then log the run"
---

# source-command-refresh-catalog

Use this skill when the user asks to run the migrated source command `refresh-catalog`.

## Command Template

Run the routine incremental catalog refresh via TMDb `/changes`, using the
manual run-log as the single source of truth for the window. Follow these steps
exactly — do not improvise the window or the flags.

## 1. Find the window start

Read `internal/docs/agent-operations/DATA_REFRESH_RUN_LOG.md`. In the
**`refresh-from-changes`** table, take the most recent row's window **end date**
(cross-check it against the "Next run guidance" line just below the table — they
should agree). That date is the START of this run's window. Today is the END.

Get today's date with `date "+%Y-%m-%d"`. A 1–3 day overlap with the previous
end is correct and intended — the refresh is idempotent, and the overlap
guarantees no changed-id gap forms between runs.

## 2. Run the real refresh (background)

Bypass npm — on Windows the npm wrapper silently DROPS the bare `--commit`
flag, so a real run must call tsx directly:

```
node_modules/.bin/tsx scripts/refresh-from-changes.ts --start-date=<lastEnd> --end-date=<today> --commit
```

Run it in the background (`run_in_background: true`) — a ~1-month window takes
10–20 min. The output is flooded with `prisma:query` lines; ignore them and
wait for the script's own summary block:

```
[refresh-from-changes] completed in <s>s
  refreshed:    <n>
  soft-deleted: <n>
  failed:       <n>
```

If the window spans more than ~14 days the script chunks it automatically — no
action needed.

## 3. Log the run

**Only after a clean finish** (`failed: 0`, exit 0), prepend ONE row to the top
of the `refresh-from-changes` table with:

| column | value |
|---|---|
| Completed (local) | `date "+%Y-%m-%d %H:%M %z"` |
| Window | the exact `start → end` used |
| Matched / Refreshed / Soft-deleted / Failed | from the summary block |
| Duration | from `completed in <s>s`, in minutes |
| Notes | span, chunk count, and the `TMDb /changes returned … matched …` line |

Then bump the **"Next run guidance"** date to today's date.

If the run FAILED (non-zero exit, or `failed` > 0), log it as a **FAILED** row
instead — never record a failed run as a clean refresh.

## 4. Stage, don't commit

`git add internal/docs/agent-operations/DATA_REFRESH_RUN_LOG.md`. Do NOT commit unless
explicitly asked.

## Out of scope

- This is the incremental `/changes` refresh only. It does NOT run
  `refresh:stale-rows` (the full dormant-row sweep) — that is a separate,
  heavier operation the operator invokes deliberately.
- It does NOT touch ranking snapshots (`refresh:rankings`) or recommendations
  (those are lazy-filled on read). Catalog metadata only.
