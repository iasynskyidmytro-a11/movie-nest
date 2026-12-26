import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import type { PrismaClient } from "@prisma/client";

// The PostgreSQL store of the request limiter with a pretend database: what
// it makes of each answer the one statement can give, how often it asks
// again, what it does when the database fails or stays silent, and how the
// cleanup walks through its batches. What the statements themselves do on a
// real PostgreSQL: `__tests__/postgres/rate-limit-postgres.test.ts`.

// The app's database client is never created here.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/env", () => ({ rateLimitConfig: () => ({ store: "postgres", keySecret: "a-secret-for-this-test-only-0123456789abcdef" }) }));

import {
    PostgresStore,
    RATE_LIMIT_STORE_TIMEOUT_MS,
    CONSUME_MAX_TRIES,
    CLEANUP_BATCH_ROWS,
    CLEANUP_MAX_BATCHES,
    ROWS_WARNING_THRESHOLD,
} from "@/lib/rate-limit-postgres";
import { RateLimitUnavailableError, resetRateLimitForTests } from "@/lib/rate-limit";

const HOUR = 60 * 60 * 1000;
const KEY  = { scope: "test", hash: Buffer.alloc(32, 7) };

/** Which statement a tagged-template call was: the store sends five different ones. */
const kindOf = (strings: TemplateStringsArray): "consume" | "peek" | "cleanup" | "size" | "giveBack" => {
    const sql = strings.join("?");
    if (sql.includes("INSERT INTO")) return "consume";
    if (sql.includes('SET "count" = "count" - 1')) return "giveBack";
    if (sql.includes("DELETE FROM")) return "cleanup";
    if (sql.includes("count(*)"))    return "size";
    return "peek";
};

/**
 * What the store needs of the database client. A stand-in answers with plain
 * promises and not with Prisma's own kind: hence the casts to this type.
 */
type Database = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

type Answers = Partial<Record<"consume" | "peek" | "cleanup" | "size" | "giveBack", Array<unknown | (() => unknown)>>>;

/** A database that answers each kind of statement from a list, in order, and remembers what it was asked. */
function database(answers: Answers) {
    const asked: string[] = [];
    const next = (kind: keyof Answers) => {
        asked.push(kind);
        const list = answers[kind] ?? [];
        const answer = list.length > 1 ? list.shift() : list[0];
        const value = typeof answer === "function" ? (answer as () => unknown)() : answer;
        return value instanceof Promise ? value : Promise.resolve(value);
    };
    const db = {
        $queryRaw:   (strings: TemplateStringsArray) => next(kindOf(strings)),
        $executeRaw: (strings: TemplateStringsArray) => next(kindOf(strings)),
    };
    return { store: new PostgresStore(db as Database), asked };
}

const COUNTED = [{ outcome: "counted", remaining_ms: null }];
const blocked = (ms: number) => [{ outcome: "blocked", remaining_ms: ms }];
const LOST: unknown[] = [];                              // the statement returned no row
const peekBlocked = (ms: number) => [{ remaining_ms: ms }];
const PEEK_OPEN: unknown[] = [];

let errors: MockInstance<typeof console.error>;
let warns: MockInstance<typeof console.warn>;

beforeEach(() => {
    resetRateLimitForTests();
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
    warns  = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("PostgreSQL store - what it makes of the statement's answer", () => {
    it("counted: allowed, with one statement", async () => {
        const { store, asked } = database({ consume: [COUNTED] });

        expect(await store.consume(KEY, 3, HOUR)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(asked).toEqual(["consume"]);
    });

    it("blocked: refused with the time the database named - one statement, no second look", async () => {
        const { store, asked } = database({ consume: [blocked(1_234_567)] });

        expect(await store.consume(KEY, 3, HOUR)).toEqual({ allowed: false, retryAfterMs: 1_234_567 });
        expect(asked).toEqual(["consume"]);
    });

    it("a refusal never names less than one millisecond", async () => {
        const { store } = database({ consume: [blocked(0)], peek: [peekBlocked(-5)] });

        expect((await store.consume(KEY, 3, HOUR)).retryAfterMs).toBe(1);
        expect((await store.peek(KEY, 3)).retryAfterMs).toBe(1);
    });

    it("no row (lost the race for the last place): the time left is read again, and the request is refused with it", async () => {
        const { store, asked } = database({ consume: [LOST], peek: [peekBlocked(42_000)] });

        expect(await store.consume(KEY, 3, HOUR)).toEqual({ allowed: false, retryAfterMs: 42_000 });
        expect(asked).toEqual(["consume", "peek"]);
    });

    it("lost the race and the window ended in that very moment: tried again, and counted in the new window", async () => {
        const { store, asked } = database({ consume: [LOST, COUNTED], peek: [PEEK_OPEN] });

        expect(await store.consume(KEY, 3, HOUR)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(asked).toEqual(["consume", "peek", "consume"]);
    });

    it(`never more than ${CONSUME_MAX_TRIES} tries: then the request is refused as "cannot be checked", not let through`, async () => {
        const { store, asked } = database({ consume: [LOST], peek: [PEEK_OPEN] });

        await expect(store.consume(KEY, 3, HOUR)).rejects.toBeInstanceOf(RateLimitUnavailableError);
        expect(CONSUME_MAX_TRIES).toBe(3);
        expect(asked).toEqual(["consume", "peek", "consume", "peek", "consume", "peek"]);
    });

    it("peek: open when no row comes back, refused with the time when one does - and it is one read", async () => {
        const open = database({ peek: [PEEK_OPEN] });
        expect(await open.store.peek(KEY, 3)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(open.asked).toEqual(["peek"]);

        const closed = database({ peek: [peekBlocked(900)] });
        expect(await closed.store.peek(KEY, 3)).toEqual({ allowed: false, retryAfterMs: 900 });
    });
});

describe("PostgreSQL store - the database fails or stays silent", () => {
    const down = () => Object.assign(new Error("Can't reach database server at `db.internal.example:5432`"), {
        name: "PrismaClientInitializationError",
        code: "P1001",
    });

    it("an error of the database: RateLimitUnavailableError - no verdict, no fallback", async () => {
        const { store } = database({ consume: [() => Promise.reject(down())], peek: [() => Promise.reject(down())] });

        const error = await store.consume(KEY, 3, HOUR).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RateLimitUnavailableError);
        expect(error).toMatchObject({ message: "Rate limit store unavailable: consume", cause: expect.any(Error) });
        await expect(store.peek(KEY, 3)).rejects.toBeInstanceOf(RateLimitUnavailableError);
    });

    it("no answer: given up after the time limit - and a statement that fails late is not an unhandled error", async () => {
        vi.useFakeTimers();
        let failLate!: (error: Error) => void;
        const { store } = database({ consume: [() => new Promise((_resolve, reject) => { failLate = reject; })] });

        const pending = store.consume(KEY, 3, HOUR).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(RATE_LIMIT_STORE_TIMEOUT_MS - 1);
        expect(errors).not.toHaveBeenCalled();                 // still waiting
        await vi.advanceTimersByTimeAsync(1);

        const error = await pending;
        expect(error).toBeInstanceOf(RateLimitUnavailableError);
        expect(RATE_LIMIT_STORE_TIMEOUT_MS).toBe(2000);
        expect(errors.mock.calls[0].join(" ")).toContain("RateLimitStoreTimeout");

        // Vitest fails the run on an unhandled rejection.
        failLate(down());
        await vi.advanceTimersByTimeAsync(10);
    });

    it("one line when it stops answering, one when it answers again - and nothing of the database's address", async () => {
        const answers: Answers = { consume: [() => Promise.reject(down()), () => Promise.reject(down()), COUNTED, COUNTED] };
        const { store } = database(answers);

        await store.consume(KEY, 3, HOUR).catch(() => {});
        await store.consume(KEY, 3, HOUR).catch(() => {});
        await store.consume(KEY, 3, HOUR);
        await store.consume(KEY, 3, HOUR);

        expect(errors).toHaveBeenCalledTimes(1);
        expect(warns).toHaveBeenCalledTimes(1);
        const said = `${errors.mock.calls[0].join(" ")}\n${warns.mock.calls[0].join(" ")}`;
        expect(said).toContain("PrismaClientInitializationError P1001");
        expect(said).toContain("2 request(s) were refused");
        expect(said).not.toContain("db.internal.example");
        expect(said).not.toContain("5432");
    });
});

describe("PostgreSQL store - cleanup in batches", () => {
    it("deletes batch after batch until one comes back short", async () => {
        const { store, asked } = database({ cleanup: [CLEANUP_BATCH_ROWS, CLEANUP_BATCH_ROWS, 37], size: [[{ n: 12 }]] });

        expect(await store.cleanup()).toEqual({ removed: 2 * CLEANUP_BATCH_ROWS + 37, more: false });
        expect(asked.filter((kind) => kind === "cleanup")).toHaveLength(3);
        expect(CLEANUP_BATCH_ROWS).toBe(1000);
    });

    it("nothing to delete: one statement", async () => {
        const { store, asked } = database({ cleanup: [0], size: [[{ n: 0 }]] });

        expect(await store.cleanup()).toEqual({ removed: 0, more: false });
        expect(asked.filter((kind) => kind === "cleanup")).toHaveLength(1);
    });

    it(`stops after ${CLEANUP_MAX_BATCHES} batches and says that more is left - one run is never endless`, async () => {
        const { store, asked } = database({ cleanup: [CLEANUP_BATCH_ROWS], size: [[{ n: 5 }]] });

        expect(await store.cleanup()).toEqual({ removed: CLEANUP_MAX_BATCHES * CLEANUP_BATCH_ROWS, more: true });
        expect(asked.filter((kind) => kind === "cleanup")).toHaveLength(CLEANUP_MAX_BATCHES);
        expect(CLEANUP_MAX_BATCHES).toBe(50);
    });

    it("a batch that fails ends the run with RateLimitUnavailableError - the next run starts over", async () => {
        const { store, asked } = database({ cleanup: [CLEANUP_BATCH_ROWS, () => Promise.reject(new Error("down"))] });

        await expect(store.cleanup()).rejects.toBeInstanceOf(RateLimitUnavailableError);
        expect(asked.filter((kind) => kind === "cleanup")).toHaveLength(2);
    });

    it("a table larger than the threshold is worth one line - not more often than every ten minutes", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.UTC(2026, 11, 5, 12, 0, 0));
        const { store } = database({ cleanup: [0], size: [[{ n: ROWS_WARNING_THRESHOLD + 1 }]] });

        await store.cleanup();
        await store.cleanup();
        expect(warns).toHaveBeenCalledTimes(1);
        expect(warns.mock.calls[0].join(" ")).toContain(`more than ${ROWS_WARNING_THRESHOLD} counters`);

        vi.setSystemTime(Date.UTC(2026, 11, 5, 12, 10, 0));
        await store.cleanup();
        expect(warns).toHaveBeenCalledTimes(2);
    });

    it("a table at the threshold or below says nothing", async () => {
        const { store } = database({ cleanup: [0], size: [[{ n: ROWS_WARNING_THRESHOLD }]] });

        await store.cleanup();
        expect(warns).not.toHaveBeenCalled();
    });
});

describe("PostgreSQL store - giving a counted request back", () => {
    const END = new Date(Date.UTC(2026, 11, 6, 12, 0, 0, 123));
    const countedIn = (end: unknown) => [{ outcome: "counted", remaining_ms: null, window_ends_at: end, count: 3 }];
    const down = () => Object.assign(new Error("Can't reach database server at `db.internal.example:5432`"), {
        name: "PrismaClientInitializationError",
        code: "P1001",
    });

    it("a counted request learns its number in the window and the window's end - from the row the one statement wrote, with no second question", async () => {
        const { store, asked } = database({ consume: [countedIn(END)] });

        expect(await store.consumeCounted(KEY, 5, HOUR)).toEqual({ verdict: { allowed: true, retryAfterMs: 0 }, count: 3, windowEndsAt: END });
        expect(asked).toEqual(["consume"]);
    });

    it("`consume` is that same statement and answers as it always did: the verdict alone", async () => {
        const { store, asked } = database({ consume: [countedIn(END), blocked(1500)] });

        expect(await store.consume(KEY, 5, HOUR)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(await store.consume(KEY, 5, HOUR)).toEqual({ allowed: false, retryAfterMs: 1500 });
        expect(asked).toEqual(["consume", "consume"]);
    });

    it("refused, or the race for the last place lost: no window is named - there is nothing to give back", async () => {
        const closed = database({ consume: [blocked(42_000)] });
        const lost   = database({ consume: [LOST], peek: [peekBlocked(5000)] });

        expect(await closed.store.consumeCounted(KEY, 5, HOUR)).toEqual({ verdict: { allowed: false, retryAfterMs: 42_000 }, count: null, windowEndsAt: null });
        expect(await lost.store.consumeCounted(KEY, 5, HOUR)).toEqual({ verdict: { allowed: false, retryAfterMs: 5000 }, count: null, windowEndsAt: null });
    });

    it.each([
        ["no end at all", undefined],
        ["null", null],
        ["text instead of a time", "2026-12-06T12:00:00.123Z"],
        ["a time that is none", new Date(NaN)],
    ])("a counted row whose end cannot be used (%s): counted all the same - it only cannot be given back", async (_what, end) => {
        const { store } = database({ consume: [countedIn(end)] });

        expect(await store.consumeCounted(KEY, 5, HOUR)).toEqual({ verdict: { allowed: true, retryAfterMs: 0 }, count: 3, windowEndsAt: null });
    });

    it("one statement; a place came back when exactly one row was changed", async () => {
        const changed = database({ giveBack: [1] });
        const nothing = database({ giveBack: [0] });

        expect(await changed.store.giveBack(KEY, END)).toBe(true);
        expect(await nothing.store.giveBack(KEY, END)).toBe(false);
        expect(changed.asked).toEqual(["giveBack"]);
        expect(nothing.asked).toEqual(["giveBack"]);
    });

    it("the statement: this key, the very window, a window still running, a count above zero - and it writes the count, nothing else", async () => {
        const seen: Array<{ sql: string; values: unknown[] }> = [];
        const store = new PostgresStore({
            $queryRaw:   async () => [],
            $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => { seen.push({ sql: strings.join("?").replace(/\s+/g, " ").trim(), values }); return 1; },
        } as Database);

        await store.giveBack(KEY, END);

        expect(seen).toHaveLength(1);
        expect(seen[0].sql).toBe(
            'UPDATE "RateLimitCounter" SET "count" = "count" - 1 ' +
            'WHERE "keyHash" = ?::bytea AND "windowEndsAt" = ?::timestamptz AND "windowEndsAt" > clock_timestamp() AND "count" > 0',
        );
        expect(seen[0].values).toEqual([KEY.hash, END]);
    });

    it("the database fails: RateLimitUnavailableError - and the store does not ask again by itself", async () => {
        const { store, asked } = database({ giveBack: [() => Promise.reject(down())] });

        const error = await store.giveBack(KEY, END).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(RateLimitUnavailableError);
        expect(error).toMatchObject({ message: "Rate limit store unavailable: giveBack" });
        expect(asked).toEqual(["giveBack"]);
        expect(errors.mock.calls[0].join(" ")).not.toContain("db.internal.example");
    });

    it("no answer: given up after the time limit, one statement sent - and one that answers late is not an unhandled error", async () => {
        vi.useFakeTimers();
        let answerLate!: (rows: unknown) => void;
        const { store, asked } = database({ giveBack: [() => new Promise((resolve) => { answerLate = resolve; })] });

        const pending = store.giveBack(KEY, END).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(RATE_LIMIT_STORE_TIMEOUT_MS);

        expect(await pending).toBeInstanceOf(RateLimitUnavailableError);
        expect(asked).toEqual(["giveBack"]);

        answerLate(1);                                         // the database carries it out afterwards
        await vi.advanceTimersByTimeAsync(10);
        expect(asked).toEqual(["giveBack"]);
    });
});
