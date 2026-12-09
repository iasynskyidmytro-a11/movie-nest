import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "crypto";

// The limiter itself: what it counts, when it opens again, how long it says
// a refusal lasts, what it stores instead of a key, what it does when its
// store cannot be asked, and its periodic cleanup. The memory store under a
// clock the test moves; the Redis store against a pretend client; the
// PostgreSQL store is replaced here by stand-ins (its own behaviour on a
// real database: `__tests__/integration/rate-limit-postgres.test.ts`).

const SEC  = 1000;
const MIN  = 60 * SEC;
const HOUR = 60 * MIN;
const START = Date.UTC(2026, 10, 27, 10, 0, 0);

const at = (ms: number) => vi.setSystemTime(START + ms);

type Limiter = typeof import("@/lib/rate-limit");
type Config  = { store: "memory" | "postgres" | "redis"; keySecret: string | null; redisUrl?: string };

const MEMORY: Config = { store: "memory", keySecret: null };
const k = (id: string, scope = "test") => ({ scope, id });

/** A fresh copy of the module with the given settings, and nothing left over from the test before. */
async function load(config: Config | (() => Config) = MEMORY): Promise<Limiter> {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({ rateLimitConfig: typeof config === "function" ? config : () => config }));
    const limiter = await import("@/lib/rate-limit");
    limiter.resetRateLimitForTests();
    return limiter;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
});

afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("@/lib/env");
    vi.doUnmock("@/lib/rate-limit-postgres");
    vi.doUnmock("ioredis");
    vi.restoreAllMocks();
});

describe("rate limit - memory store", () => {
    let limiter: Limiter;
    beforeEach(async () => { limiter = await load(); });

    it("lets `limit` requests through and refuses the next", async () => {
        const verdicts = [];
        for (let i = 0; i < 4; i++) verdicts.push(await limiter.consume(k("k"), 3, HOUR));

        expect(verdicts.map((v) => v.allowed)).toEqual([true, true, true, false]);
        expect(verdicts[0]).toEqual({ allowed: true, retryAfterMs: 0 });
    });

    it("a refusal says exactly how long the window still lasts - counted from the FIRST request", async () => {
        await limiter.consume(k("k"), 2, HOUR);          // 0:00 - the window begins
        at(20 * MIN);
        await limiter.consume(k("k"), 2, HOUR);          // 0:20 - the second, still inside it

        at(20 * MIN + 1);
        expect(await limiter.consume(k("k"), 2, HOUR)).toEqual({ allowed: false, retryAfterMs: 40 * MIN - 1 });
        at(45 * MIN);
        expect(await limiter.consume(k("k"), 2, HOUR)).toEqual({ allowed: false, retryAfterMs: 15 * MIN });
    });

    it("a refused request changes nothing: neither the count nor the end of the window", async () => {
        await limiter.consume(k("k"), 1, HOUR);
        for (const minute of [5, 10, 30, 50]) {
            at(minute * MIN);
            expect((await limiter.consume(k("k"), 1, HOUR)).retryAfterMs).toBe((60 - minute) * MIN);
        }

        at(HOUR);
        expect((await limiter.consume(k("k"), 1, HOUR)).allowed).toBe(true);
    });

    it("the edge: refused one millisecond before the end, allowed at the end - and a new window starts there", async () => {
        await limiter.consume(k("k"), 1, HOUR);

        at(HOUR - 1);
        expect(await limiter.consume(k("k"), 1, HOUR)).toEqual({ allowed: false, retryAfterMs: 1 });

        at(HOUR);
        expect(await limiter.consume(k("k"), 1, HOUR)).toEqual({ allowed: true, retryAfterMs: 0 });

        at(HOUR + 10 * MIN);
        expect(await limiter.consume(k("k"), 1, HOUR)).toEqual({ allowed: false, retryAfterMs: 50 * MIN });
    });

    it("keys do not share anything - neither two callers of one limit nor one caller under two limits", async () => {
        await limiter.consume(k("a"), 1, HOUR);

        expect((await limiter.consume(k("a"), 1, HOUR)).allowed).toBe(false);
        expect((await limiter.consume(k("b"), 1, HOUR)).allowed).toBe(true);
        expect((await limiter.consume(k("a", "another-limit"), 1, HOUR)).allowed).toBe(true);
    });

    it("peek: says what the next request would get, and counts nothing", async () => {
        expect(await limiter.peek(k("k"), 2)).toEqual({ allowed: true, retryAfterMs: 0 });      // never seen

        await limiter.consume(k("k"), 2, HOUR);
        for (let i = 0; i < 20; i++) expect((await limiter.peek(k("k"), 2)).allowed).toBe(true); // one of two used
        // Twenty looks later the second request is still there to be had.
        expect((await limiter.consume(k("k"), 2, HOUR)).allowed).toBe(true);

        at(12 * MIN);
        expect(await limiter.peek(k("k"), 2)).toEqual({ allowed: false, retryAfterMs: 48 * MIN });  // now full
    });

    it("peek: a full key opens at the very moment `consume` would let a request through", async () => {
        await limiter.consume(k("k"), 1, HOUR);

        at(HOUR - 1);
        expect(await limiter.peek(k("k"), 1)).toEqual({ allowed: false, retryAfterMs: 1 });
        at(HOUR);
        expect(await limiter.peek(k("k"), 1)).toEqual({ allowed: true, retryAfterMs: 0 });
        // Looking did not start a window: the next request is the first of a new one.
        at(HOUR + 30 * MIN);
        expect((await limiter.consume(k("k"), 1, HOUR)).allowed).toBe(true);
        at(HOUR + 40 * MIN);
        expect((await limiter.consume(k("k"), 1, HOUR)).retryAfterMs).toBe(50 * MIN);
    });

    it("allow: the yes-or-no form, counting exactly like consume", async () => {
        expect(await limiter.allow(k("k"), 2, HOUR)).toBe(true);
        expect(await limiter.allow(k("k"), 2, HOUR)).toBe(true);
        expect(await limiter.allow(k("k"), 2, HOUR)).toBe(false);
        expect((await limiter.peek(k("k"), 2)).allowed).toBe(false);
    });

    it("limitRefusal: nothing while allowed, then the 429 the routes send", async () => {
        expect(await limiter.limitRefusal(k("k"), 1, HOUR)).toBeNull();

        const res = await limiter.limitRefusal(k("k"), 1, HOUR);
        expect(res?.status).toBe(429);
        expect(await res?.json()).toEqual({ error: "Too many requests. Please try again later." });
    });

    it("limitRefusal with a key that is worked out on demand: the key is asked for once, and counted like any other", async () => {
        const key = vi.fn(() => k("k"));

        expect(await limiter.limitRefusal(key, 1, HOUR)).toBeNull();
        expect((await limiter.limitRefusal(key, 1, HOUR))?.status).toBe(429);
        expect(key).toHaveBeenCalledTimes(2);
    });

    it("limitRefusal when the key cannot be worked out (no trustworthy network address): 503, and nothing is counted", async () => {
        const noAddress = () => { throw new limiter.RateLimitUnavailableError("client address", undefined); };

        const res = await limiter.limitRefusal(noAddress, 1, HOUR);

        expect(res?.status).toBe(503);
        expect(await res?.json()).toEqual({ error: "Temporarily unavailable. Please try again later." });
        expect(((globalThis as any)[Symbol.for("movienest.rateLimit.memory")] as Map<string, unknown>).size).toBe(0);
    });

    it("limitRefusal does not swallow a programming error in the key", async () => {
        await expect(limiter.limitRefusal(() => { throw new TypeError("a bug"); }, 1, HOUR)).rejects.toThrow(TypeError);
    });

    it("rateLimitedResponse: unchanged for the routes that use it - 429, the plain text, no Retry-After", async () => {
        const res = limiter.rateLimitedResponse();

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBeNull();
        expect(await res.json()).toEqual({ error: "Too many requests. Please try again later." });
    });

    it("a limit's name is letters, digits, ':' and '-' only - so name and identifier can never run into each other", async () => {
        for (const scope of ["with\nbreak", "With-Capital", "space here", "", "x".repeat(65)]) {
            await expect(limiter.consume(k("id", scope), 1, HOUR)).rejects.toThrow(RangeError);
            await expect(limiter.peek(k("id", scope), 1)).rejects.toThrow(RangeError);
        }
        // The identifier may be anything at all.
        expect((await limiter.consume(k("\nline\nbreaks and spaces", "email-signin:request:ip"), 1, HOUR)).allowed).toBe(true);
    });

    it("a limit or a window that makes no sense is a programming error, not a refusal", async () => {
        await expect(limiter.consume(k("k"), 0, HOUR)).rejects.toThrow(RangeError);
        await expect(limiter.consume(k("k"), 1.5, HOUR)).rejects.toThrow(RangeError);
        await expect(limiter.consume(k("k"), 1, 0)).rejects.toThrow(RangeError);
        await expect(limiter.consume(k("k"), 1, 25 * HOUR)).rejects.toThrow(RangeError);
        await expect(limiter.peek(k("k"), 0)).rejects.toThrow(RangeError);
    });

    it("cleanup removes the counters whose window has ended and leaves the others", async () => {
        const stored = () => (globalThis as any)[Symbol.for("movienest.rateLimit.memory")] as Map<string, unknown>;

        await limiter.consume(k("short"), 1, MIN);
        await limiter.consume(k("long"), 1, HOUR);
        expect(stored().size).toBe(2);

        at(MIN - 1);
        expect(await limiter.runRateLimitCleanup()).toEqual({ removed: 0, more: false });
        at(MIN);
        expect(await limiter.runRateLimitCleanup()).toEqual({ removed: 1, more: false });
        expect(stored().size).toBe(1);
        // The one that is left still counts.
        expect((await limiter.consume(k("long"), 1, HOUR)).allowed).toBe(false);
        expect((await limiter.consume(k("short"), 1, MIN)).allowed).toBe(true);
    });
});

describe("rate limit - what is stored instead of a key", () => {
    const SECRET = "a-secret-for-this-test-only-0123456789abcdef";
    const expected = (scope: string, id: string) =>
        createHmac("sha256", SECRET).update(scope).update("\n").update(id).digest("hex");

    it("with a configured secret: HMAC-SHA-256 over the limit's name and the identifier", async () => {
        const limiter = await load({ store: "memory", keySecret: SECRET });

        expect(limiter.hashKey(k("203.0.113.7", "email-signin:request:ip")).toString("hex"))
            .toBe(expected("email-signin:request:ip", "203.0.113.7"));
    });

    it("always 32 bytes - a forged header of 16 000 characters cannot make a key grow", async () => {
        const limiter = await load({ store: "memory", keySecret: SECRET });

        expect(limiter.hashKey(k("a")).length).toBe(32);
        expect(limiter.hashKey(k("x".repeat(16_000))).length).toBe(32);
    });

    it("another identifier, another limit or another secret gives another key", async () => {
        const one = await load({ store: "memory", keySecret: SECRET });
        const base = one.hashKey(k("person@example.com", "a")).toString("hex");
        expect(one.hashKey(k("person@example.com", "a")).toString("hex")).toBe(base);
        expect(one.hashKey(k("other@example.com", "a")).toString("hex")).not.toBe(base);
        expect(one.hashKey(k("person@example.com", "b")).toString("hex")).not.toBe(base);
        // The boundary between name and identifier is part of the key.
        expect(one.hashKey(k("bc", "a")).toString("hex")).not.toBe(one.hashKey(k("c", "ab")).toString("hex"));

        const two = await load({ store: "memory", keySecret: SECRET + "-changed" });
        expect(two.hashKey(k("person@example.com", "a")).toString("hex")).not.toBe(base);
    });

    it("without a configured secret the process makes one up: stable while it lives, and never the plain value", async () => {
        const limiter = await load();
        const first = limiter.hashKey(k("203.0.113.7")).toString("hex");

        expect(limiter.hashKey(k("203.0.113.7")).toString("hex")).toBe(first);
        expect(first).not.toBe(createHmac("sha256", "").update("test").update("\n").update("203.0.113.7").digest("hex"));
        // A second copy of the module in the same process makes the same key.
        vi.resetModules();
        const copy = await import("@/lib/rate-limit");
        expect(copy.hashKey(k("203.0.113.7")).toString("hex")).toBe(first);
    });

    it("the memory store holds no address, email or user id - only the hashed keys", async () => {
        const limiter = await load({ store: "memory", keySecret: SECRET });
        await limiter.consume(k("203.0.113.7", "email-signin:request:ip"), 5, HOUR);
        await limiter.consume(k("person@example.com", "email-signin:request:email"), 5, HOUR);

        const keys = [...((globalThis as any)[Symbol.for("movienest.rateLimit.memory")] as Map<string, unknown>).keys()];
        expect(keys).toHaveLength(2);
        for (const key of keys) expect(key).toMatch(/^[0-9a-f]{64}$/);
        expect(keys.join(" ")).not.toContain("203.0.113.7");
        expect(keys.join(" ")).not.toContain("person@example.com");
    });
});

describe("rate limit - several limits, one waiting time", () => {
    let latest: Limiter["latestRetryAfterMs"];
    beforeEach(async () => { latest = (await load()).latestRetryAfterMs; });

    const open    = { allowed: true, retryAfterMs: 0 };
    const refused = (retryAfterMs: number | null) => ({ allowed: false, retryAfterMs });

    it("the latest of the refusing ones", () => {
        expect(latest([refused(5 * MIN), refused(40 * MIN)])).toBe(40 * MIN);
        expect(latest([refused(40 * MIN), refused(5 * MIN)])).toBe(40 * MIN);
        expect(latest([refused(7 * MIN)])).toBe(7 * MIN);
    });

    it("limits that are open do not count", () => {
        expect(latest([refused(5 * MIN), open])).toBe(5 * MIN);
        expect(latest([open, open])).toBe(0);
        expect(latest([])).toBe(0);
    });

    it("unknown as soon as one refusing limit cannot tell - the known part alone would be too early", () => {
        expect(latest([refused(5 * MIN), refused(null)])).toBeNull();
        expect(latest([refused(null)])).toBeNull();
        // An open limit's time is never asked for.
        expect(latest([{ allowed: true, retryAfterMs: null }, refused(3 * MIN)])).toBe(3 * MIN);
    });
});

describe("rate limit - when the store cannot be asked", () => {
    const POSTGRES: Config = { store: "postgres", keySecret: "a-secret-for-this-test-only-0123456789abcdef" };

    /** The PostgreSQL store replaced by one whose every call fails the way the real one fails. */
    function failingStore(calls: { n: number }) {
        vi.doMock("@/lib/rate-limit-postgres", async () => {
            const limiter = await import("@/lib/rate-limit");
            const fail = async (refuses: boolean) => {
                calls.n++;
                const cause = Object.assign(new Error("Can't reach database server at `db.internal.example:5432`"), {
                    name: "PrismaClientInitializationError",
                    code: "P1001",
                });
                limiter.noteStoreFailure(cause, refuses);
                throw new limiter.RateLimitUnavailableError("consume", cause);
            };
            return { PostgresStore: class { consume = () => fail(true); peek = () => fail(true); cleanup = () => fail(false); } };
        });
    }

    it("consume, peek and allow throw RateLimitUnavailableError - nothing is let through, nothing is counted elsewhere", async () => {
        const calls = { n: 0 };
        const limiter = await load(POSTGRES);
        failingStore(calls);
        vi.spyOn(console, "error").mockImplementation(() => {});

        await expect(limiter.consume(k("k"), 3, HOUR)).rejects.toBeInstanceOf(limiter.RateLimitUnavailableError);
        await expect(limiter.peek(k("k"), 3)).rejects.toBeInstanceOf(limiter.RateLimitUnavailableError);
        await expect(limiter.allow(k("k"), 3, HOUR)).rejects.toBeInstanceOf(limiter.RateLimitUnavailableError);
        expect(calls.n).toBe(3);
        // No quiet switch to the memory store.
        expect(((globalThis as any)[Symbol.for("movienest.rateLimit.memory")] as Map<string, unknown>).size).toBe(0);
    });

    it("limitRefusal answers 503 with the neutral sentence - not 429, and not a pass", async () => {
        const limiter = await load(POSTGRES);
        failingStore({ n: 0 });
        vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await limiter.limitRefusal(k("k"), 3, HOUR);
        expect(res?.status).toBe(503);
        expect(res?.headers.get("Retry-After")).toBeNull();
        expect(await res?.json()).toEqual({ error: "Temporarily unavailable. Please try again later." });
    });

    it("the error that goes on to the caller carries no address of the database", async () => {
        const limiter = await load(POSTGRES);
        failingStore({ n: 0 });
        vi.spyOn(console, "error").mockImplementation(() => {});

        const error = await limiter.consume(k("k"), 3, HOUR).catch((e) => e);
        expect(error.message).toBe("Rate limit store unavailable: consume");
        expect(error.message).not.toContain("5432");
    });

    it("one line when it stops answering, one when it answers again - with class and code only", async () => {
        const limiter = await load();
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        const warns  = vi.spyOn(console, "warn").mockImplementation(() => {});
        const cause = Object.assign(new Error("Can't reach database server at `db.internal.example:5432` for person@example.com"), {
            name: "PrismaClientInitializationError",
            code: "P1001",
        });

        limiter.noteStoreSuccess();                       // nothing was wrong: nothing is said
        for (let i = 0; i < 5; i++) limiter.noteStoreFailure(cause, true);
        limiter.noteStoreFailure(cause, false);           // a cleanup that failed refuses nobody
        at(42 * SEC);
        limiter.noteStoreSuccess();
        limiter.noteStoreSuccess();

        expect(errors).toHaveBeenCalledTimes(1);
        expect(warns).toHaveBeenCalledTimes(1);
        const said = `${errors.mock.calls[0].join(" ")} ${warns.mock.calls[0].join(" ")}`;
        expect(said).toContain("PrismaClientInitializationError P1001");
        expect(said).toContain("after 42 s");
        expect(said).toContain("5 request(s) were refused");
        expect(said).not.toContain("db.internal.example");
        expect(said).not.toContain("person@example.com");
    });

    it("a missing table is named as what it most likely is: a migration that was not applied", async () => {
        const limiter = await load();
        const cause = Object.assign(new Error("relation \"RateLimitCounter\" does not exist"), {
            name: "PrismaClientKnownRequestError",
            code: "P2010",
            meta: { code: "42P01" },
        });

        expect(limiter.storeErrorKind(cause)).toBe(
            "PrismaClientKnownRequestError P2010 42P01 - the table is missing: has the migration add_rate_limit_counters been applied?",
        );
        expect(limiter.storeErrorKind("text")).toBe("unknown error");
    });

    it("settings that cannot be read are a refusal too, not a guess of a store", async () => {
        const limiter = await load(() => { throw new Error("[env] Missing required env var: RATE_LIMIT_KEY_SECRET"); });
        vi.spyOn(console, "error").mockImplementation(() => {});

        await expect(limiter.consume(k("k"), 3, HOUR)).rejects.toBeInstanceOf(limiter.RateLimitUnavailableError);
        expect((await limiter.limitRefusal(k("k"), 3, HOUR))?.status).toBe(503);
    });
});

describe("rate limit - the periodic cleanup", () => {
    const POSTGRES: Config = { store: "postgres", keySecret: "a-secret-for-this-test-only-0123456789abcdef" };

    /**
     * A stand-in store whose cleanup the test steers and counts. The store
     * is built here, before any timer runs: loading a module needs real
     * time, which a test that moves the clock by hand does not give it.
     */
    async function cleanupStore(limiter: Limiter, run: () => Promise<{ removed: number; more: boolean }>) {
        vi.doMock("@/lib/rate-limit-postgres", () => ({
            PostgresStore: class { consume = async () => ({ allowed: true, retryAfterMs: 0 }); peek = this.consume; cleanup = run; },
        }));
        await limiter.peek(k("build-the-store"), 1);
    }

    beforeEach(() => {
        vi.useRealTimers();
        vi.useFakeTimers();     // all timers this time: the cleanup's own included
        at(0);
    });

    afterEach(async () => {
        (await import("@/lib/rate-limit")).stopRateLimitCleanup();
    });

    it("first run a minute after the start, then every ten minutes - with no request ever arriving", async () => {
        const runs: number[] = [];
        const limiter = await load(POSTGRES);
        await cleanupStore(limiter, async () => { runs.push(Date.now() - START); return { removed: 0, more: false }; });

        expect(limiter.startRateLimitCleanup()).toBe(true);
        await vi.advanceTimersByTimeAsync(59 * SEC);
        expect(runs).toEqual([]);
        await vi.advanceTimersByTimeAsync(1 * SEC);
        expect(runs).toEqual([1 * MIN]);

        await vi.advanceTimersByTimeAsync(3 * HOUR);
        expect(runs).toHaveLength(1 + 18);
        expect(runs.slice(0, 4)).toEqual([1 * MIN, 11 * MIN, 21 * MIN, 31 * MIN]);
    });

    it("started twice (or ten times) there is still one timer and one run per interval", async () => {
        let runs = 0;
        const limiter = await load(POSTGRES);
        await cleanupStore(limiter, async () => { runs++; return { removed: 0, more: false }; });

        expect(limiter.startRateLimitCleanup()).toBe(true);
        for (let i = 0; i < 9; i++) expect(limiter.startRateLimitCleanup()).toBe(false);
        // A second copy of the module in the same process starts nothing either.
        vi.resetModules();
        expect((await import("@/lib/rate-limit")).startRateLimitCleanup()).toBe(false);

        expect(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(1 * MIN + 30 * MIN);
        expect(runs).toBe(1 + 3);
        expect(vi.getTimerCount()).toBe(1);
    });

    it("while a backlog is left the next run comes after 30 seconds, then the ten minutes return", async () => {
        const runs: number[] = [];
        const answers = [true, true, false, false];
        const limiter = await load(POSTGRES);
        await cleanupStore(limiter, async () => { runs.push(Date.now() - START); return { removed: 50_000, more: answers.shift() ?? false }; });

        limiter.startRateLimitCleanup();
        await vi.advanceTimersByTimeAsync(1 * MIN + 1 * MIN + 10 * MIN);
        expect(runs).toEqual([60 * SEC, 90 * SEC, 120 * SEC, 12 * MIN]);
    });

    it("a slow run does not let runs pile up: the next one is scheduled only when it has finished", async () => {
        let running = 0, most = 0, runs = 0;
        const limiter = await load(POSTGRES);
        await cleanupStore(limiter, async () => {
            running++; runs++; most = Math.max(most, running);
            await new Promise((resolve) => setTimeout(resolve, 25 * MIN));     // far longer than the interval
            running--;
            return { removed: 0, more: false };
        });

        limiter.startRateLimitCleanup();
        await vi.advanceTimersByTimeAsync(2 * HOUR);
        expect(most).toBe(1);
        // 1 min wait + 25 min run + 10 min pause, again and again: not one run per ten minutes.
        expect(runs).toBe(4);
        expect(vi.getTimerCount()).toBeLessThanOrEqual(2);     // the run's own sleep, or the next start - never a queue
    });

    it("a run that fails is reported by the store and simply tried again at the next interval", async () => {
        let runs = 0;
        const limiter = await load(POSTGRES);
        await cleanupStore(limiter, async () => { runs++; throw new limiter.RateLimitUnavailableError("cleanup", new Error("down")); });

        limiter.startRateLimitCleanup();
        await vi.advanceTimersByTimeAsync(1 * MIN + 20 * MIN);
        expect(runs).toBe(3);
        await expect(limiter.runRateLimitCleanup()).resolves.toEqual({ removed: 0, more: false });   // never throws
    });

    it("stop: no further run; start again: the first run a minute later", async () => {
        const runs: number[] = [];
        const limiter = await load(POSTGRES);
        await cleanupStore(limiter, async () => { runs.push(Date.now() - START); return { removed: 0, more: false }; });

        limiter.startRateLimitCleanup();
        await vi.advanceTimersByTimeAsync(1 * MIN);
        limiter.stopRateLimitCleanup();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(5 * HOUR);
        expect(runs).toEqual([1 * MIN]);

        expect(limiter.startRateLimitCleanup()).toBe(true);
        await vi.advanceTimersByTimeAsync(1 * MIN);
        expect(runs).toEqual([1 * MIN, 5 * HOUR + 2 * MIN]);
    });

    it("stopped while a run is in progress: the run finishes and nothing is scheduled after it", async () => {
        let finished = 0;
        const limiter = await load(POSTGRES);
        await cleanupStore(limiter, async () => {
            await new Promise((resolve) => setTimeout(resolve, 5 * MIN));
            finished++;
            return { removed: 0, more: false };
        });

        limiter.startRateLimitCleanup();
        await vi.advanceTimersByTimeAsync(1 * MIN + 1 * SEC);      // the run has begun
        limiter.stopRateLimitCleanup();
        await vi.advanceTimersByTimeAsync(2 * HOUR);
        expect(finished).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("the timer does not keep a process alive that wants to stop", async () => {
        const unref = vi.fn();
        const limiter = await load();
        const realSetTimeout = globalThis.setTimeout;
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
            const timer = realSetTimeout(fn, ms);
            (timer as any).unref = unref;
            return timer;
        }) as any);

        limiter.startRateLimitCleanup();
        expect(unref).toHaveBeenCalledTimes(1);
    });
});

describe("rate limit - Redis store (the older shared store; not accepted in production)", () => {
    const client = { eval: vi.fn(), get: vi.fn(), on: vi.fn() };
    const HASHED = expect.stringMatching(/^test:[0-9a-f]{64}$/);

    const loadRedis = () => load({ store: "redis", keySecret: null, redisUrl: "redis://stand-in:6379" });

    beforeEach(() => {
        client.eval.mockReset();
        client.get.mockReset();
        client.on.mockReset();
        // `require("ioredis")` inside the store: answer with a constructor
        // that hands out the pretend client.
        const Module = require("module");
        const original = Module.prototype.require;
        vi.spyOn(Module.prototype, "require").mockImplementation(function (this: unknown, id: unknown) {
            if (id === "ioredis") return function Redis() { return client; };
            return original.call(this, id);
        });
    });

    it("within the limit: allowed - and Redis is handed the hashed key, never the plain one", async () => {
        const limiter = await loadRedis();
        client.eval.mockResolvedValue(3);

        expect(await limiter.consume(k("203.0.113.7"), 3, HOUR)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(client.eval).toHaveBeenCalledWith(expect.stringContaining("INCR"), 1, HASHED, String(HOUR));
        expect(JSON.stringify(client.eval.mock.calls)).not.toContain("203.0.113.7");
    });

    it("over the limit: refused, and the time is 'unknown' - not a made-up number", async () => {
        const limiter = await loadRedis();
        client.eval.mockResolvedValue(4);

        expect(await limiter.consume(k("k"), 3, HOUR)).toEqual({ allowed: false, retryAfterMs: null });
        expect(await limiter.allow(k("k"), 3, HOUR)).toBe(false);
    });

    it("peek reads the counter without touching it", async () => {
        const limiter = await loadRedis();

        client.get.mockResolvedValue("2");
        expect(await limiter.peek(k("k"), 3)).toEqual({ allowed: true, retryAfterMs: 0 });
        client.get.mockResolvedValue("3");
        expect(await limiter.peek(k("k"), 3)).toEqual({ allowed: false, retryAfterMs: null });
        client.get.mockResolvedValue(null);
        expect(await limiter.peek(k("k"), 3)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(client.get).toHaveBeenCalledWith(HASHED);
        expect(client.eval).not.toHaveBeenCalled();
    });

    it("unchanged, and the reason production refuses it: Redis failing lets the request through", async () => {
        const limiter = await loadRedis();
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        client.eval.mockRejectedValue(new Error("connection refused"));
        client.get.mockRejectedValue(new Error("connection refused"));

        expect(await limiter.consume(k("k"), 3, HOUR)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(await limiter.peek(k("k"), 3)).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(log).toHaveBeenCalled();
    });
});

// ── giving a counted request back ───────────────────────────

describe("rate limit - giving a counted request back", () => {
    let limiter: Limiter;
    beforeEach(async () => { limiter = await load(); });

    /** A limit that counts emails per mailbox - the only kind a request is given back to. */
    const box = (id: string) => ({ scope: "email-signin:request:email", id });
    /** How many more requests the key takes before it refuses. */
    async function placesLeft(key: { scope: string; id: string }, limit: number): Promise<number> {
        let n = 0;
        while ((await limiter.consume(key, limit, HOUR)).allowed) n++;
        return n;
    }

    it("a counted request comes with the right to give it back - and using it frees exactly one place", async () => {
        const first  = await limiter.consumeReturnable(box("a"), 3, HOUR);
        const second = await limiter.consumeReturnable(box("a"), 3, HOUR);
        await limiter.consumeReturnable(box("a"), 3, HOUR);
        expect((await limiter.peek(box("a"), 3)).allowed).toBe(false);

        expect(await second.giveBack!()).toBe("given_back");

        expect(first.verdict).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(await placesLeft(box("a"), 3)).toBe(1);
    });

    it("it decides exactly as `consume` does - the same verdicts, request for request", async () => {
        const plain = [], returnable = [];
        for (let i = 0; i < 5; i++) {
            at(i * 10 * MIN);
            plain.push(await limiter.consume({ scope: "delete-request:email", id: "p" }, 3, HOUR));
            returnable.push((await limiter.consumeReturnable({ scope: "delete-request:email", id: "r" }, 3, HOUR)).verdict);
        }

        expect(returnable).toEqual(plain);
        expect(returnable.map((v) => v.allowed)).toEqual([true, true, true, false, false]);
    });

    it("the end of the window does not move: after a give-back a refusal names the same moment as before", async () => {
        const first = await limiter.consumeReturnable(box("a"), 1, HOUR);           // 0:00 - the window begins
        at(20 * MIN);
        expect((await limiter.consume(box("a"), 1, HOUR)).retryAfterMs).toBe(40 * MIN);

        await first.giveBack!();
        at(30 * MIN);
        const again   = await limiter.consume(box("a"), 1, HOUR);                    // counted in the SAME window
        const refusal = await limiter.consume(box("a"), 1, HOUR);

        expect(again.allowed).toBe(true);
        expect(refusal).toEqual({ allowed: false, retryAfterMs: 30 * MIN });         // still 1:00, not 1:30
    });

    it("a refused request has nothing to give back", async () => {
        await limiter.consumeReturnable(box("a"), 1, HOUR);

        const refused = await limiter.consumeReturnable(box("a"), 1, HOUR);

        expect(refused.verdict.allowed).toBe(false);
        expect(refused.giveBack).toBeNull();
    });

    it("used again - one call after the other, or several at the same moment - it gives back ONCE", async () => {
        await limiter.consumeReturnable(box("a"), 5, HOUR);
        await limiter.consumeReturnable(box("a"), 5, HOUR);
        const third = await limiter.consumeReturnable(box("a"), 5, HOUR);

        const together = await Promise.all([third.giveBack!(), third.giveBack!(), third.giveBack!()]);
        const later    = await third.giveBack!();

        expect([...together, later].filter((result) => result === "given_back")).toHaveLength(1);
        expect(later).toBe("not_given_back");
        // Two requests stay counted - not one, not none: nobody else's was taken off.
        expect(await placesLeft(box("a"), 5)).toBe(3);
    });

    it("every counted request has a right of its own: two give two places back, and the count stops at zero", async () => {
        const a = await limiter.consumeReturnable(box("a"), 2, HOUR);
        const b = await limiter.consumeReturnable(box("a"), 2, HOUR);

        expect(await Promise.all([a.giveBack!(), b.giveBack!(), a.giveBack!(), b.giveBack!()]))
            .toEqual(["given_back", "given_back", "not_given_back", "not_given_back"]);
        expect(await placesLeft(box("a"), 2)).toBe(2);
    });

    it("only in the window the request was counted in: once the next window has begun nothing is given back, and that window is untouched", async () => {
        const old = await limiter.consumeReturnable(box("a"), 2, HOUR);
        at(HOUR + 1);
        await limiter.consumeReturnable(box("a"), 2, HOUR);                           // a new window, one counted

        expect(await old.giveBack!()).toBe("not_given_back");

        expect(await placesLeft(box("a"), 2)).toBe(1);
    });

    it("a window that has ended with nothing after it: nothing is given back", async () => {
        const old = await limiter.consumeReturnable(box("a"), 2, HOUR);
        at(HOUR);

        expect(await old.giveBack!()).toBe("not_given_back");
    });

    it("another mailbox, and the same mailbox under the other limit, are never touched", async () => {
        const mine = await limiter.consumeReturnable(box("a"), 2, HOUR);
        await limiter.consumeReturnable(box("b"), 2, HOUR);
        await limiter.consumeReturnable({ scope: "delete-request:email", id: "a" }, 2, HOUR);

        await mine.giveBack!();

        expect(await placesLeft(box("a"), 2)).toBe(2);
        expect(await placesLeft(box("b"), 2)).toBe(1);
        expect(await placesLeft({ scope: "delete-request:email", id: "a" }, 2)).toBe(1);
    });

    it("only limits that count emails per mailbox: a limit per network address or per account cannot even ask - and nothing is counted for trying", async () => {
        expect([...limiter.RETURNABLE_SCOPES].sort()).toEqual(["delete-request:email", "email-signin:request:email"]);

        for (const scope of ["email-signin:request:ip", "delete-request:user", "email-signin:redeem:ip", "test"]) {
            await expect(limiter.consumeReturnable({ scope, id: "x" }, 1, HOUR)).rejects.toThrow(RangeError);
            await expect(limiter.limitRefusalReturnable({ scope, id: "x" }, 1, HOUR)).rejects.toThrow(RangeError);
            expect((await limiter.peek({ scope, id: "x" }, 1)).allowed).toBe(true);
        }
    });

    it("limitRefusalReturnable: nothing to send and the right while allowed; then the 429 the routes send, and no right with it", async () => {
        const allowed = await limiter.limitRefusalReturnable(box("a"), 1, HOUR);
        const refused = await limiter.limitRefusalReturnable(box("a"), 1, HOUR);

        expect(allowed.refusal).toBeNull();
        expect(refused.refusal?.status).toBe(429);
        expect(await refused.refusal?.json()).toEqual({ error: "Too many requests. Please try again later." });
        expect(refused.giveBack).toBeNull();
        expect(await allowed.giveBack!()).toBe("given_back");
    });
});

describe("rate limit - a give-back when the store does not answer, or cannot give back", () => {
    const POSTGRES: Config = { store: "postgres", keySecret: "a-secret-for-this-test-only-0123456789abcdef" };
    const box = { scope: "email-signin:request:email", id: "person@example.com" };

    /** The PostgreSQL store replaced by one that counts every request and gives back the way the test says. */
    function storeGivingBack(giveBack: (...args: unknown[]) => Promise<boolean>) {
        vi.doMock("@/lib/rate-limit-postgres", () => ({
            PostgresStore: class {
                consumeCounted = async () => ({ verdict: { allowed: true, retryAfterMs: 0 }, windowEndsAt: new Date(START + HOUR) });
                giveBack = giveBack;
            },
        }));
    }

    it("the store fails: 'not given back', nothing thrown - and it is NOT asked a second time", async () => {
        const limiter = await load(POSTGRES);
        const asked = vi.fn(async () => {
            throw new limiter.RateLimitUnavailableError("giveBack", new Error("Can't reach database server at `db.internal.example:5432`"));
        });
        storeGivingBack(asked);
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        const { giveBack } = await limiter.consumeReturnable(box, 5, HOUR);
        const results = [await giveBack!(), await giveBack!(), ...(await Promise.all([giveBack!(), giveBack!()]))];

        expect(results).toEqual(["not_given_back", "not_given_back", "not_given_back", "not_given_back"]);
        expect(asked).toHaveBeenCalledTimes(1);
        // The store reports its own outage; this adds no line of its own.
        expect(log).not.toHaveBeenCalled();
    });

    it("the store runs out of time and answers afterwards: still one call - a second one could take off somebody else's request", async () => {
        const limiter = await load(POSTGRES);
        let late!: (value: boolean) => void;
        const asked = vi.fn(() => new Promise<boolean>((resolve) => { late = resolve; }));
        storeGivingBack(asked);

        const { giveBack } = await limiter.consumeReturnable(box, 5, HOUR);
        const first = giveBack!();
        const second = await giveBack!();
        late(true);

        expect(second).toBe("not_given_back");
        expect(await first).toBe("given_back");
        expect(asked).toHaveBeenCalledTimes(1);
    });

    it("some other error: not thrown either - one line with its kind, nothing of its text", async () => {
        const limiter = await load(POSTGRES);
        storeGivingBack(async () => { throw new TypeError("secret text about person@example.com"); });
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        const { giveBack } = await limiter.consumeReturnable(box, 5, HOUR);

        expect(await giveBack!()).toBe("not_given_back");
        const said = log.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
        expect(said).toBe("[rate-limit] a request could not be given back (TypeError); it stays counted");
        expect(said).not.toContain("person@example.com");
    });

    it("the right is handed the key as the store sees it and the end of the window it was counted in - nothing readable", async () => {
        const limiter = await load(POSTGRES);
        const asked = vi.fn(async () => true);
        storeGivingBack(asked);

        const { giveBack } = await limiter.consumeReturnable(box, 5, HOUR);
        expect(await giveBack!()).toBe("given_back");

        expect(asked).toHaveBeenCalledWith(
            { scope: "email-signin:request:email", hash: limiter.hashKey(box) },
            new Date(START + HOUR),
        );
        expect(JSON.stringify(asked.mock.calls)).not.toContain("person@example.com");
    });

    it("a store that could not name the window: the request is counted and simply cannot be given back", async () => {
        const limiter = await load(POSTGRES);
        vi.doMock("@/lib/rate-limit-postgres", () => ({
            PostgresStore: class {
                consumeCounted = async () => ({ verdict: { allowed: true, retryAfterMs: 0 }, windowEndsAt: null });
                giveBack = async () => { throw new Error("must not be asked"); };
            },
        }));

        const counted = await limiter.consumeReturnable(box, 5, HOUR);

        expect(counted.verdict.allowed).toBe(true);
        expect(counted.giveBack).toBeNull();
    });

    it("limitRefusalReturnable when the limit cannot be checked: the 503, and no right", async () => {
        const limiter = await load(POSTGRES);
        vi.doMock("@/lib/rate-limit-postgres", async () => {
            const real = await import("@/lib/rate-limit");
            return { PostgresStore: class {
                consumeCounted = async () => { throw new real.RateLimitUnavailableError("consume", new Error("down")); };
            } };
        });

        const answer = await limiter.limitRefusalReturnable(box, 5, HOUR);

        expect(answer.refusal?.status).toBe(503);
        expect(await answer.refusal?.json()).toEqual({ error: "Temporarily unavailable. Please try again later." });
        expect(answer.giveBack).toBeNull();
    });
});

describe("rate limit - Redis store and a give-back", () => {
    it("the older store does not know its windows: a request counted in it has no right to be given back - the stricter side", async () => {
        const client = { eval: vi.fn().mockResolvedValue(1), get: vi.fn(), on: vi.fn() };
        const Module = require("module");
        const original = Module.prototype.require;
        vi.spyOn(Module.prototype, "require").mockImplementation(function (this: unknown, id: unknown) {
            if (id === "ioredis") return function Redis() { return client; };
            return original.call(this, id);
        });
        const limiter = await load({ store: "redis", keySecret: null, redisUrl: "redis://stand-in:6379" });

        const counted = await limiter.consumeReturnable({ scope: "email-signin:request:email", id: "a" }, 5, HOUR);

        expect(counted.verdict).toEqual({ allowed: true, retryAfterMs: 0 });
        expect(counted.giveBack).toBeNull();
        expect(client.eval).toHaveBeenCalledTimes(1);
    });
});
