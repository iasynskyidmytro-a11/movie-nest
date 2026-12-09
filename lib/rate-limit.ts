import { createHmac, randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { rateLimitConfig } from "@/lib/env";
import { UNAVAILABLE_MESSAGE } from "@/lib/retry-after";

/**
 * Request limits: "at most `limit` requests per `windowMs` for this key".
 * Rules every store keeps:
 *
 *  - A fixed window: it starts with the first request and ends `windowMs`
 *    later, whatever happens in between.
 *  - A refused request changes neither the count nor the window's end, so
 *    asking again while blocked never makes the wait longer.
 *  - A store never sees the key itself, only the limit's name and an
 *    HMAC-SHA-256 of name + identifier (`hashKey`): no email or IP address,
 *    no user id, and always 32 bytes whatever was sent.
 *
 * When the store cannot be asked (`RateLimitUnavailableError`) the caller
 * must refuse the request (503, or a refused sign-in), never let it through
 * unchecked. There is no fallback to another store. Which store:
 * `rateLimitConfig()` in `lib/env.ts`.
 */

// ---------------------------------------------------------------------------
// Verdict, key, failure
// ---------------------------------------------------------------------------

/**
 * What a limit says about a request. `retryAfterMs`: milliseconds until the
 * limit opens again - 0 while `allowed`, positive while refused, `null` when
 * the store refuses but cannot tell for how long. A caller must never turn
 * `null` into a number shown to a person.
 */
export type RateLimitVerdict = { allowed: boolean; retryAfterMs: number | null };

/**
 * `scope` names the limit (a constant of the code, nothing personal - it is
 * stored readable). `id` is whom it counts: a network address (worked out
 * by `lib/client-ip.ts`, the only place that does), a normalized email
 * address, a user id.
 */
export type RateLimitKey = { scope: string; id: string };

/** What a store is handed instead of the key. */
export type StoreKey = { scope: string; hash: Buffer };

/**
 * A verdict, and for a request that WAS counted the end of the window it
 * was counted in - what names that window when the count is given back
 * (`giveBack`). `null` when nothing was counted, and for a store that
 * cannot give anything back.
 */
export type CountedVerdict = { verdict: RateLimitVerdict; windowEndsAt: Date | null };

export interface RateLimitStore {
    /** Counts the request against `key` and says whether it may go on. */
    consume(key: StoreKey, limit: number, windowMs: number): Promise<RateLimitVerdict>;
    /** `consume`, decided in exactly the same way, that also names the window of a counted request. */
    consumeCounted(key: StoreKey, limit: number, windowMs: number): Promise<CountedVerdict>;
    /**
     * Takes one count off `key` - only in the window that ends at
     * `windowEndsAt`, only while that window lasts, and never below zero.
     * True when a place really came back. Changes nothing else: not the end
     * of the window, not another key, not a later window of the same key.
     */
    giveBack(key: StoreKey, windowEndsAt: Date): Promise<boolean>;
    /**
     * Counts nothing: would the NEXT request against `key` be refused, and
     * until when? Used to name one honest waiting time when a request runs
     * into more than one limit.
     */
    peek(key: StoreKey, limit: number): Promise<RateLimitVerdict>;
    /** Removes counters whose window has ended. `more`: one run did not get through all of them. */
    cleanup(): Promise<{ removed: number; more: boolean }>;
}

/** The limit could not be checked. The request must be refused, not let through. */
export class RateLimitUnavailableError extends Error {
    constructor(operation: string, cause: unknown) {
        super(`Rate limit store unavailable: ${operation}`, { cause });
        this.name = "RateLimitUnavailableError";
    }
}

const OPEN: RateLimitVerdict = { allowed: true, retryAfterMs: 0 };

/** Longest window a limit may have (and so the longest wait a refusal can name). */
export const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;

// A limit's name: lower-case letters, digits, ":" and "-". Being strict here
// is what makes the key unambiguous - the name can never contain the
// separator that stands between it and the identifier.
const SCOPE_PATTERN = /^[a-z0-9:-]{1,64}$/;

function checkArguments(key: RateLimitKey, limit: number, windowMs?: number): void {
    if (!SCOPE_PATTERN.test(key.scope)) {
        throw new RangeError(`rate limit: "${key.scope}" is not a usable name for a limit`);
    }
    if (!Number.isInteger(limit) || limit < 1) {
        throw new RangeError(`rate limit: limit must be a whole number of at least 1, got ${limit}`);
    }
    if (windowMs !== undefined && (!Number.isInteger(windowMs) || windowMs < 1 || windowMs > MAX_WINDOW_MS)) {
        throw new RangeError(`rate limit: window must be 1 ms to 24 h, got ${windowMs}`);
    }
}

// ---------------------------------------------------------------------------
// One line when the store stops answering, one when it answers again
// ---------------------------------------------------------------------------

// Error class and code only: a database error message can carry an address,
// and nothing about the request (no key, no IP, no email) is ever printed.
export function storeErrorKind(err: unknown): string {
    if (!(err instanceof Error)) return "unknown error";
    const code = (err as { code?: unknown }).code;
    const sqlState = (err as { meta?: { code?: unknown } }).meta?.code;
    let text = typeof code === "string" ? `${err.name} ${code}` : err.name;
    if (typeof sqlState === "string") text += ` ${sqlState}`;
    if (sqlState === "42P01") text += " - the table is missing: has the migration add_rate_limit_counters been applied?";
    return text;
}

type Outage = { since: number; refused: number };
let outage: Outage | null = null;

/** Called by a store for every call that failed. `refusesRequest`: a request was refused because of it. */
export function noteStoreFailure(err: unknown, refusesRequest: boolean): void {
    if (!outage) {
        outage = { since: Date.now(), refused: 0 };
        console.error(
            `[rate-limit] the limit store cannot be asked (${storeErrorKind(err)}); ` +
            "requests that need a limit are refused until it answers again",
        );
    }
    if (refusesRequest) outage.refused++;
}

/** Called by a store for every call that worked. */
export function noteStoreSuccess(): void {
    if (!outage) return;
    const seconds = Math.max(1, Math.round((Date.now() - outage.since) / 1000));
    console.warn(
        `[rate-limit] the limit store answers again after ${seconds} s; ` +
        `${outage.refused} request(s) were refused meanwhile`,
    );
    outage = null;
}

// ---------------------------------------------------------------------------
// Memory store (this process only: development and tests)
// ---------------------------------------------------------------------------

type MemEntry = { count: number; resetAt: number };

// The map lives on `globalThis`, like the database client in development:
// a module that is loaded twice in one process (hot reload, or a second
// bundle) must count in the same place, and the cleanup must reach it.
const MEMORY_KEY = Symbol.for("movienest.rateLimit.memory");

function memoryMap(): Map<string, MemEntry> {
    const holder = globalThis as unknown as Record<symbol, Map<string, MemEntry> | undefined>;
    return (holder[MEMORY_KEY] ??= new Map<string, MemEntry>());
}

class MemoryStore implements RateLimitStore {
    private readonly map = memoryMap();

    async consume(key: StoreKey, limit: number, windowMs: number): Promise<RateLimitVerdict> {
        return (await this.consumeCounted(key, limit, windowMs)).verdict;
    }

    async consumeCounted(key: StoreKey, limit: number, windowMs: number): Promise<CountedVerdict> {
        const id    = key.hash.toString("hex");
        const now   = Date.now();
        const entry = this.map.get(id);
        if (!entry || now >= entry.resetAt) {
            this.map.set(id, { count: 1, resetAt: now + windowMs });
            return { verdict: OPEN, windowEndsAt: new Date(now + windowMs) };
        }
        if (entry.count >= limit) return { verdict: { allowed: false, retryAfterMs: entry.resetAt - now }, windowEndsAt: null };
        entry.count++;
        return { verdict: OPEN, windowEndsAt: new Date(entry.resetAt) };
    }

    async giveBack(key: StoreKey, windowEndsAt: Date): Promise<boolean> {
        const entry = this.map.get(key.hash.toString("hex"));
        // The very window the request was counted in, still running, and
        // something left to take off.
        if (!entry || entry.resetAt !== windowEndsAt.getTime() || Date.now() >= entry.resetAt || entry.count <= 0) return false;
        entry.count--;
        return true;
    }

    async peek(key: StoreKey, limit: number): Promise<RateLimitVerdict> {
        const now   = Date.now();
        const entry = this.map.get(key.hash.toString("hex"));
        if (!entry || now >= entry.resetAt || entry.count < limit) return OPEN;
        return { allowed: false, retryAfterMs: entry.resetAt - now };
    }

    async cleanup(): Promise<{ removed: number; more: boolean }> {
        const now = Date.now();
        let removed = 0;
        this.map.forEach((entry, id) => {
            if (now >= entry.resetAt) {
                this.map.delete(id);
                removed++;
            }
        });
        return { removed, more: false };
    }
}

// ---------------------------------------------------------------------------
// Redis store - the older shared store. NOT accepted in production
// (`lib/env.ts`): it lets every request through when Redis fails and cannot
// tell how long a refusal lasts.
// Requires env: REDIS_URL (e.g. redis://localhost:6379)
// ---------------------------------------------------------------------------

class RedisStore {
    // Lua script: atomic INCR + PEXPIRE on first hit
    private static readonly SCRIPT = `
        local count = redis.call('INCR', KEYS[1])
        if count == 1 then
            redis.call('PEXPIRE', KEYS[1], ARGV[1])
        end
        return count
    `;

    private client: import("ioredis").Redis;

    constructor(url: string) {
        // Lazy require so ioredis is only loaded when Redis store is selected
        const Redis = require("ioredis");
        // `enableOfflineQueue: false` + `maxRetriesPerRequest: 1`: commands
        // fail fast when Redis is unreachable. The defaults queue and retry for
        // 20-30 s, which with the fail-open catch in `consume()` below would
        // hang every protected route for that long during an outage.
        this.client = new Redis(url, {
            lazyConnect:           false,
            enableReadyCheck:      true,
            enableOfflineQueue:    false,
            maxRetriesPerRequest:  1,
        });
        this.client.on("error", (err: Error) => {
            console.error("[rate-limit] Redis error:", err.message);
        });
    }

    // This store does not report HOW LONG a refusal lasts: it answers
    // `retryAfterMs: null`, and the caller then shows no time at all rather
    // than an invented one.

    async consume(key: string, limit: number, windowMs: number): Promise<RateLimitVerdict> {
        // Fail-open on Redis errors: rate-limit is protection, but a Redis
        // outage must not take down every protected route. Log the fallback
        // so the underlying incident is visible.
        try {
            const count = await this.client.eval(
                RedisStore.SCRIPT,
                1,
                key,
                String(windowMs)
            ) as number;
            return count <= limit ? OPEN : { allowed: false, retryAfterMs: null };
        } catch (err) {
            console.error(
                "[rate-limit] Redis allow failed; allowing request:",
                err instanceof Error ? err.message : err
            );
            return OPEN;
        }
    }

    async peek(key: string, limit: number): Promise<RateLimitVerdict> {
        // Same fail-open rule as `consume`.
        try {
            const count = Number(await this.client.get(key));
            return count >= limit ? { allowed: false, retryAfterMs: null } : OPEN;
        } catch (err) {
            console.error(
                "[rate-limit] Redis peek failed; treating the limit as open:",
                err instanceof Error ? err.message : err
            );
            return OPEN;
        }
    }
}

/** The Redis store behind the interface of today: it is handed the hashed key as text. */
function redisStore(url: string): RateLimitStore {
    const redis = new RedisStore(url);
    const text  = (key: StoreKey) => `${key.scope}:${key.hash.toString("hex")}`;
    return {
        consume: (key, limit, windowMs) => redis.consume(text(key), limit, windowMs),
        // This store does not know its windows, so nothing counted in it
        // can be given back: the stricter side.
        consumeCounted: async (key, limit, windowMs) => ({
            verdict:      await redis.consume(text(key), limit, windowMs),
            windowEndsAt: null,
        }),
        giveBack: async () => false,
        peek:    (key, limit) => redis.peek(text(key), limit),
        // Redis removes a counter itself when its window ends.
        cleanup: async () => ({ removed: 0, more: false }),
    };
}

// ---------------------------------------------------------------------------
// Store selection - `rateLimitConfig()`:
//   memory    this process only (development, tests)
//   postgres  shared by all instances, survives restarts (production)
//   redis     the older shared store (not accepted in production)
//
// Built on first use, not at import: a build loads this module too, and
// must neither read the server's settings nor open a connection.
// ---------------------------------------------------------------------------

async function buildStore(): Promise<RateLimitStore> {
    const config = rateLimitConfig();
    if (config.store === "postgres") {
        // Loaded only when chosen: the memory store needs no database client.
        const { PostgresStore } = await import("@/lib/rate-limit-postgres");
        return new PostgresStore();
    }
    if (config.store === "redis") return redisStore(config.redisUrl!);
    return new MemoryStore();
}

let storeInUse: Promise<RateLimitStore> | undefined;

async function store(): Promise<RateLimitStore> {
    try {
        return await (storeInUse ??= buildStore());
    } catch (err) {
        // A wrong setting (a server with one serves nothing at all - see
        // lib/env.ts - so this is the rare case of a module that could not
        // be loaded): refuse, do not guess a store.
        storeInUse = undefined;
        noteStoreFailure(err, true);
        throw new RateLimitUnavailableError("setup", err);
    }
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

// On `globalThis` for the same reason as the memory store's map: every copy
// of this module in the process must make the same key for the same caller.
const SECRET_KEY = Symbol.for("movienest.rateLimit.secret");

function keySecret(): string | Buffer {
    const configured = rateLimitConfig().keySecret;
    if (configured !== null) return configured;
    // No secret configured (the memory store outside production): the keys
    // never leave this process, so one made up at its start is enough.
    const holder = globalThis as unknown as Record<symbol, Buffer | undefined>;
    return (holder[SECRET_KEY] ??= randomBytes(32));
}

/**
 * The key as a store gets it: HMAC-SHA-256 over the limit's name and the
 * identifier. Without the secret nobody can turn a stored value back into
 * an address, nor check a guessed one against it (all IPv4 addresses can be
 * tried against a plain hash in seconds). Always 32 bytes, so a long forged
 * header cannot make a key grow. The name cannot contain a line break
 * (`SCOPE_PATTERN`), so name + line break + identifier never reads two ways.
 */
export function hashKey(key: RateLimitKey): Buffer {
    return createHmac("sha256", keySecret())
        .update(key.scope, "utf8")
        .update("\n")
        .update(key.id, "utf8")
        .digest();
}

function storeKey(key: RateLimitKey): StoreKey {
    try {
        return { scope: key.scope, hash: hashKey(key) };
    } catch (err) {
        noteStoreFailure(err, true);
        throw new RateLimitUnavailableError("setup", err);
    }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Counts the request and returns the verdict, with the time left when
 * refused. Throws `RateLimitUnavailableError` when the limit could not be
 * checked - the caller refuses the request then.
 */
export async function consume(key: RateLimitKey, limit: number, windowMs: number): Promise<RateLimitVerdict> {
    checkArguments(key, limit, windowMs);
    return (await store()).consume(storeKey(key), limit, windowMs);
}

/** Counts nothing: would the next request against `key` be refused, and until when? Throws like `consume`. */
export async function peek(key: RateLimitKey, limit: number): Promise<RateLimitVerdict> {
    checkArguments(key, limit);
    return (await store()).peek(storeKey(key), limit);
}

/** `consume` for callers that only need yes or no. Throws like `consume`. */
export async function allow(key: RateLimitKey, limit: number, windowMs: number): Promise<boolean> {
    return (await consume(key, limit, windowMs)).allowed;
}

/**
 * The one waiting time for a request that ran into several limits: the
 * latest of those that refuse - only then does a request really go through.
 * `null` as soon as one refusing limit cannot tell its time (the honest
 * answer is then "unknown", not the part that is known). 0 when none refuses.
 */
export function latestRetryAfterMs(verdicts: ReadonlyArray<RateLimitVerdict>): number | null {
    let latest = 0;
    for (const verdict of verdicts) {
        if (verdict.allowed) continue;
        if (verdict.retryAfterMs === null) return null;
        latest = Math.max(latest, verdict.retryAfterMs);
    }
    return latest;
}

export function rateLimitedResponse(): NextResponse {
    return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
    );
}

/** The limit could not be checked: 503, never 429 (no limit was found exceeded) and never a pass. */
export function rateLimitUnavailableResponse(): NextResponse {
    return NextResponse.json({ error: UNAVAILABLE_MESSAGE }, { status: 503 });
}

/**
 * For a route that only needs "go on" or the answer to send: null to go on,
 * 429 when the limit refuses, 503 when it could not be checked.
 *
 * The key may be a function: a per-address key is worked out from the
 * request (`lib/client-ip.ts`), which can fail too - no trustworthy address
 * means no key, and so a 503 as well.
 */
export async function limitRefusal(
    key: RateLimitKey | (() => RateLimitKey),
    limit: number,
    windowMs: number,
): Promise<NextResponse | null> {
    try {
        const resolved = typeof key === "function" ? key() : key;
        return (await consume(resolved, limit, windowMs)).allowed ? null : rateLimitedResponse();
    } catch (err) {
        if (err instanceof RateLimitUnavailableError) return rateLimitUnavailableResponse();
        throw err;
    }
}

// ---------------------------------------------------------------------------
// Giving a counted request back
// ---------------------------------------------------------------------------
//
// A limit on EMAILS PER MAILBOX counts the request before the email is sent.
// When the send then fails before the mail server was told who the message
// is for, nothing can arrive, and the request is taken off the count again
// so that a broken mail server does not lock people out of their address.
//
// The rules, and where each is kept:
//
//  - Only the limits in `RETURNABLE_SCOPES`. A limit per network address or
//    per account counts ATTEMPTS and is never given back: it is what stands
//    between one caller and a hammered mail server. Asking for another
//    limit is a programming error (RangeError).
//  - Only in the window the request was counted in, only while it lasts,
//    never below zero, nothing else changed (not the window's end, not
//    another key): the store's one statement (`giveBack`).
//  - At most ONCE per counted request. The right to give back is a function
//    made for that request, kept in memory only; it marks itself used before
//    it asks the store, so a second call - even a simultaneous one - does
//    nothing. It is never retried, whatever the first call came to: a
//    statement that ran out of time may still run in the database, and a
//    second one would take off a count of somebody else's request.
//  - It cannot fail a request or open a limit: it never throws, and when
//    the store does not answer the request simply stays counted.
//
// WHEN a request is given back is the caller's decision, from what
// `lib/mailer.ts` says about the failed send.

/** The limits a counted request may be given back to: emails per mailbox, and nothing else. */
export const RETURNABLE_SCOPES: ReadonlySet<string> = new Set([
    "email-signin:request:email",
    "delete-request:email",
]);

export type GiveBackResult = "given_back" | "not_given_back";

/** Gives ONE counted request back, at most once. Never throws. */
export type GiveBack = () => Promise<GiveBackResult>;

/** `giveBack` is null when the request was not counted (refused), or the store cannot give anything back. */
export type ReturnableVerdict = { verdict: RateLimitVerdict; giveBack: GiveBack | null };

/**
 * `consume` for a limit of `RETURNABLE_SCOPES`: the same decision, and for a
 * request that was counted the right to give it back. Throws like `consume`.
 */
export async function consumeReturnable(key: RateLimitKey, limit: number, windowMs: number): Promise<ReturnableVerdict> {
    checkArguments(key, limit, windowMs);
    if (!RETURNABLE_SCOPES.has(key.scope)) {
        throw new RangeError(`rate limit: a request counted by "${key.scope}" is never given back`);
    }
    const limiter = await store();
    const hashed  = storeKey(key);
    const { verdict, windowEndsAt } = await limiter.consumeCounted(hashed, limit, windowMs);
    if (!verdict.allowed || windowEndsAt === null) return { verdict, giveBack: null };

    let used = false;
    const giveBack: GiveBack = async () => {
        if (used) return "not_given_back";
        // Before the store is asked: whatever happens next, this request
        // has had its one give-back.
        used = true;
        try {
            return (await limiter.giveBack(hashed, windowEndsAt)) ? "given_back" : "not_given_back";
        } catch (err) {
            // A store that does not answer has said so itself (one line
            // per outage). The request stays counted; nothing is retried.
            if (!(err instanceof RateLimitUnavailableError)) {
                console.error(`[rate-limit] a request could not be given back (${storeErrorKind(err)}); it stays counted`);
            }
            return "not_given_back";
        }
    };
    return { verdict, giveBack };
}

/** `limitRefusal` for a limit of `RETURNABLE_SCOPES`: the answer to send, or null and the right to give the request back. */
export async function limitRefusalReturnable(
    key: RateLimitKey,
    limit: number,
    windowMs: number,
): Promise<{ refusal: NextResponse | null; giveBack: GiveBack | null }> {
    try {
        const { verdict, giveBack } = await consumeReturnable(key, limit, windowMs);
        return verdict.allowed ? { refusal: null, giveBack } : { refusal: rateLimitedResponse(), giveBack: null };
    } catch (err) {
        if (err instanceof RateLimitUnavailableError) return { refusal: rateLimitUnavailableResponse(), giveBack: null };
        throw err;
    }
}

// ---------------------------------------------------------------------------
// Periodic cleanup
// ---------------------------------------------------------------------------
//
// Counters whose window has ended are never used again (the next request
// starts a new window over the old row), but rows of keys that never come
// back would stay. A timer in the server process removes them: a minute
// after the start, then every ten minutes whether requests arrive or not,
// and sooner while a backlog is left.
//
// One chain of timers per process, however often it is started: the state
// is on `globalThis`, and the next run is scheduled only when the previous
// one has finished, so runs never pile up. A stopped or sleeping process
// does not clean up; those rows wait, unused, until the next start.

export const CLEANUP_FIRST_RUN_MS = 60 * 1000;
export const CLEANUP_INTERVAL_MS  = 10 * 60 * 1000;
export const CLEANUP_BACKLOG_MS   = 30 * 1000;

type CleanupState = {
    started: boolean;
    running: boolean;
    timer:   ReturnType<typeof setTimeout> | null;
    /** The run of the module instance loaded last (a hot reload replaces it). */
    run:     () => Promise<void>;
};

const CLEANUP_KEY = Symbol.for("movienest.rateLimit.cleanup");

function cleanupState(): CleanupState {
    const holder = globalThis as unknown as Record<symbol, CleanupState | undefined>;
    return (holder[CLEANUP_KEY] ??= { started: false, running: false, timer: null, run: async () => {} });
}

/** One cleanup run, now. Never throws: a failure is reported by the store and tried again by the next run. */
export async function runRateLimitCleanup(): Promise<{ removed: number; more: boolean }> {
    try {
        return await (await store()).cleanup();
    } catch {
        return { removed: 0, more: false };
    }
}

function scheduleCleanup(delayMs: number): void {
    const state = cleanupState();
    if (!state.started) return;
    state.timer = setTimeout(() => { void cleanupState().run(); }, delayMs);
    // The timer alone must not keep a process alive that wants to stop.
    state.timer.unref?.();
}

async function cleanupTick(): Promise<void> {
    const state = cleanupState();
    state.timer = null;
    if (!state.started || state.running) return;
    state.running = true;
    let next = CLEANUP_INTERVAL_MS;
    try {
        if ((await runRateLimitCleanup()).more) next = CLEANUP_BACKLOG_MS;
    } finally {
        state.running = false;
        scheduleCleanup(next);
    }
}

cleanupState().run = cleanupTick;

/**
 * Starts the periodic cleanup for this process. Called once, from
 * `instrumentation.ts`, when a server starts - not during a build. Calling
 * it again changes nothing. Returns whether this call started it.
 */
export function startRateLimitCleanup(): boolean {
    const state = cleanupState();
    if (state.started) return false;
    state.started = true;
    scheduleCleanup(CLEANUP_FIRST_RUN_MS);
    return true;
}

/** Stops the periodic cleanup (a run in progress finishes; no new one is scheduled). */
export function stopRateLimitCleanup(): void {
    const state = cleanupState();
    state.started = false;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
}

/** For tests: forget the store, the outage and the process's own secret. */
export function resetRateLimitForTests(): void {
    stopRateLimitCleanup();
    cleanupState().running = false;
    storeInUse = undefined;
    outage = null;
    delete (globalThis as unknown as Record<symbol, unknown>)[SECRET_KEY];
    memoryMap().clear();
}
