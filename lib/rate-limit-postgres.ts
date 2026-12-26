import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
    RateLimitUnavailableError,
    noteStoreFailure,
    noteStoreSuccess,
    type CountedVerdict,
    type RateLimitStore,
    type RateLimitVerdict,
    type StoreKey,
} from "@/lib/rate-limit";

/**
 * The limiter's counters in PostgreSQL (table "RateLimitCounter"): shared by
 * every instance, kept across restarts - the store for production. One row
 * per key: the count in the current window, and when that window ends.
 *
 * Everything is decided by the DATABASE, in one statement per key:
 *
 *  - No request is let through above the limit, and the count never goes
 *    above it: requests for one key queue on the row's lock and each one
 *    looks at the last committed count.
 *  - A refusal of a key that is already closed only reads: no write and no
 *    row lock, so it cannot prolong anything and costs one index lookup.
 *  - Time is the database's clock, read AFTER the wait for the row's lock
 *    (`clock_timestamp()`; `now()` is when the statement began, stale by
 *    the wait). The clocks of the app's instances take no part.
 *  - A counted request can be taken off again (`giveBack`): one more
 *    statement, which finds the row only while it still holds the window
 *    the request was counted in (the deciding statement reports its end).
 *
 * Load-tested on PostgreSQL 16.13 (32 clients on one key: exactly `limit`
 * let through per window; with give-backs the count never above the limit
 * nor below zero); see `__tests__/postgres/rate-limit-postgres.test.ts`.
 *
 * Rules for whoever changes this file:
 *
 *  - Never run these statements inside a transaction that does other work:
 *    a row lock held longer than one statement makes other requests for the
 *    key wait.
 *  - A statement that runs out of time is not cancelled; the database may
 *    still run it. Harmless here: a late count only makes the limit stricter
 *    by one, and nothing can make a window longer. For the same reason a
 *    give-back is NEVER sent a second time: the first may still arrive, and
 *    two would take off a count that is not the caller's.
 *
 * When the database cannot be asked every call throws
 * `RateLimitUnavailableError`. There is no fallback.
 */

export const RATE_LIMIT_STORE_TIMEOUT_MS = 2000;

/** A request that loses the race for the last free place asks again at most this often. */
export const CONSUME_MAX_TRIES = 3;

export const CLEANUP_BATCH_ROWS  = 1000;
export const CLEANUP_MAX_BATCHES = 50;

/** More rows than this is worth a line in the log (a flood of different keys). */
export const ROWS_WARNING_THRESHOLD = 100_000;
const ROWS_WARNING_EVERY_MS = 10 * 60 * 1000;

type Database = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

type ConsumeRow = { outcome: string; remaining_ms: number | null; window_ends_at?: Date | null; count?: number | null };
type PeekRow    = { remaining_ms: number };

async function withTimeout<T>(work: PromiseLike<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeLimit = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            const error = new Error(`no answer from the database in ${RATE_LIMIT_STORE_TIMEOUT_MS} ms`);
            error.name = "RateLimitStoreTimeout";
            reject(error);
        }, RATE_LIMIT_STORE_TIMEOUT_MS);
    });
    try {
        // `race` goes on listening to `work` after the time limit has won, so
        // a statement that fails late is not an unhandled rejection.
        return await Promise.race([work, timeLimit]);
    } finally {
        clearTimeout(timer);
    }
}

const refused = (remainingMs: number): RateLimitVerdict => ({ allowed: false, retryAfterMs: Math.max(1, remainingMs) });
const OPEN: RateLimitVerdict = { allowed: true, retryAfterMs: 0 };

export class PostgresStore implements RateLimitStore {
    private lastRowsWarningAt = 0;

    constructor(private readonly db: Database = prisma) {}

    /** One call to the database: a time limit, and any failure becomes `RateLimitUnavailableError`. */
    private async ask<T>(operation: string, refusesRequest: boolean, work: () => PromiseLike<T>): Promise<T> {
        let value: T;
        try {
            value = await withTimeout(work());
        } catch (err) {
            noteStoreFailure(err, refusesRequest);
            throw new RateLimitUnavailableError(operation, err);
        }
        noteStoreSuccess();
        return value;
    }

    /**
     * Three outcomes of the one statement:
     *
     *  - `counted`: the request was counted and may go on;
     *  - `blocked`: the key is closed - nothing was written, nothing locked,
     *    and the time left is exact;
     *  - no row at all: the key was open when the statement began and full
     *    by the time it held the row's lock - it lost the race for the last
     *    place. It took the lock (no decision is atomic without it) but
     *    wrote nothing. The time left is then read with `peek`; if the
     *    window has ended in that very moment the request is tried again.
     */
    async consume(key: StoreKey, limit: number, windowMs: number): Promise<RateLimitVerdict> {
        return (await this.consumeCounted(key, limit, windowMs)).verdict;
    }

    /**
     * The one deciding statement, for `consume` as well. A counted request
     * also learns which one of its window it is and when that window ends -
     * read from the row the statement itself wrote, so it is that window and
     * no other, and of two requests at once each gets its own number.
     */
    async consumeCounted(key: StoreKey, limit: number, windowMs: number): Promise<CountedVerdict> {
        for (let attempt = 1; attempt <= CONSUME_MAX_TRIES; attempt++) {
            const rows = await this.ask("consume", true, () => this.db.$queryRaw<ConsumeRow[]>`
                WITH blocked AS MATERIALIZED (
                    SELECT "windowEndsAt" FROM "RateLimitCounter"
                    WHERE "keyHash" = ${key.hash}::bytea
                      AND "count" >= ${limit}::int
                      AND "windowEndsAt" > clock_timestamp()
                ),
                counted AS (
                    INSERT INTO "RateLimitCounter" AS c ("keyHash", "scope", "count", "windowEndsAt")
                    SELECT ${key.hash}::bytea, ${key.scope}::text, 1,
                           clock_timestamp() + ${windowMs}::int * interval '1 millisecond'
                    WHERE NOT EXISTS (SELECT 1 FROM blocked)
                    ON CONFLICT ("keyHash") DO UPDATE SET ("count", "windowEndsAt") = (
                        SELECT CASE WHEN f.fresh THEN 1 ELSE c."count" + 1 END,
                               CASE WHEN f.fresh THEN t.ts + ${windowMs}::int * interval '1 millisecond'
                                    ELSE c."windowEndsAt" END
                        FROM (SELECT clock_timestamp() AS ts) t,
                             LATERAL (SELECT (c."windowEndsAt" <= t.ts OR c."count" >= ${limit}::int) AS fresh) f
                    )
                    WHERE c."count" < ${limit}::int OR c."windowEndsAt" <= clock_timestamp()
                    RETURNING c."windowEndsAt", c."count"
                )
                SELECT 'counted' AS outcome, CAST(NULL AS int) AS remaining_ms, "windowEndsAt" AS window_ends_at, "count" FROM counted
                UNION ALL
                SELECT 'blocked',
                       GREATEST(1, CAST(CEIL(EXTRACT(EPOCH FROM ("windowEndsAt" - clock_timestamp())) * 1000) AS int)),
                       CAST(NULL AS timestamptz(3)),
                       CAST(NULL AS int)
                FROM blocked
            `);

            const row = rows[0];
            if (row?.outcome === "counted") {
                // Without a usable end of the window the request is counted
                // all the same - it only cannot be given back.
                const end = row.window_ends_at;
                return {
                    verdict:      OPEN,
                    count:        row.count ?? null,
                    windowEndsAt: end instanceof Date && !Number.isNaN(end.getTime()) ? end : null,
                };
            }
            if (row?.outcome === "blocked") return { verdict: refused(Number(row.remaining_ms)), count: null, windowEndsAt: null };

            // Lost the race for the last place.
            const now = await this.peek(key, limit);
            if (!now.allowed) return { verdict: now, count: null, windowEndsAt: null };
            // ... and the window ended meanwhile: the request belongs to a new one.
        }
        // Three lost races in a row, each followed by a window that had just
        // ended: not a state that should exist. Refuse rather than guess.
        const error = new Error(`no decision after ${CONSUME_MAX_TRIES} tries`);
        noteStoreFailure(error, true);
        throw new RateLimitUnavailableError("consume", error);
    }

    /**
     * Takes one count off - only if the row still holds the window that ends
     * at `windowEndsAt`, that window has not ended, and the count is above
     * zero. One statement under the row's lock, so a request counted at the
     * same moment and a give-back run one after the other, in either order.
     *
     * A window is told by its end. A later window of the same key always
     * ends later (it starts only after this one has ended), so a late
     * give-back finds nothing and changes nothing - also when the cleanup
     * removed the row meanwhile. Only the count is written, never the end.
     *
     * Asked ONCE by whoever holds the right to give back (`lib/rate-limit.ts`),
     * also when this call runs out of time.
     */
    async giveBack(key: StoreKey, windowEndsAt: Date): Promise<boolean> {
        const changed = await this.ask("giveBack", false, () => this.db.$executeRaw`
            UPDATE "RateLimitCounter"
            SET "count" = "count" - 1
            WHERE "keyHash" = ${key.hash}::bytea
              AND "windowEndsAt" = ${windowEndsAt}::timestamptz
              AND "windowEndsAt" > clock_timestamp()
              AND "count" > 0
        `);
        return changed === 1;
    }

    async peek(key: StoreKey, limit: number): Promise<RateLimitVerdict> {
        const rows = await this.ask("peek", true, () => this.db.$queryRaw<PeekRow[]>`
            SELECT GREATEST(1, CAST(CEIL(EXTRACT(EPOCH FROM ("windowEndsAt" - clock_timestamp())) * 1000) AS int)) AS remaining_ms
            FROM "RateLimitCounter"
            WHERE "keyHash" = ${key.hash}::bytea
              AND "count" >= ${limit}::int
              AND "windowEndsAt" > clock_timestamp()
        `);
        return rows.length > 0 ? refused(Number(rows[0].remaining_ms)) : OPEN;
    }

    /**
     * Deletes counters whose window has ended, in batches. A row a request is
     * reopening right now is skipped (SKIP LOCKED), and one reopened a moment
     * earlier is re-checked before it is deleted, so a live counter is never
     * removed. A request for a row being deleted waits for the batch (some
     * milliseconds) and then counts in a new window, shorter by that wait.
     *
     * `now()` on purpose: a clock that moves cannot be an index condition,
     * and being late by the length of the statement does not matter here.
     */
    async cleanup(): Promise<{ removed: number; more: boolean }> {
        let removed = 0;
        let more    = true;
        for (let batch = 0; batch < CLEANUP_MAX_BATCHES; batch++) {
            const count = await this.ask("cleanup", false, () => this.db.$executeRaw`
                DELETE FROM "RateLimitCounter"
                WHERE "keyHash" IN (
                    SELECT "keyHash" FROM "RateLimitCounter"
                    WHERE "windowEndsAt" <= now()
                    ORDER BY "windowEndsAt"
                    LIMIT ${CLEANUP_BATCH_ROWS}::int
                    FOR UPDATE SKIP LOCKED
                )
            `);
            removed += count;
            if (count < CLEANUP_BATCH_ROWS) {
                more = false;
                break;
            }
        }
        await this.warnWhenLarge();
        return { removed, more };
    }

    /**
     * A table this large means a flood of different keys. Counted up to the
     * threshold only, so the check stays cheap. No request is refused
     * because of it: a cap would let the flood switch sign-in off for
     * everybody.
     */
    private async warnWhenLarge(): Promise<void> {
        if (Date.now() - this.lastRowsWarningAt < ROWS_WARNING_EVERY_MS) return;
        const rows = await this.ask("size", false, () => this.db.$queryRaw<Array<{ n: number }>>`
            SELECT CAST(count(*) AS int) AS n
            FROM (SELECT 1 FROM "RateLimitCounter" LIMIT ${ROWS_WARNING_THRESHOLD + 1}::int) AS counted_rows
        `);
        if (Number(rows[0]?.n ?? 0) > ROWS_WARNING_THRESHOLD) {
            this.lastRowsWarningAt = Date.now();
            console.warn(
                `[rate-limit] more than ${ROWS_WARNING_THRESHOLD} counters are stored - ` +
                "many different keys are asking for limits",
            );
        }
    }
}
