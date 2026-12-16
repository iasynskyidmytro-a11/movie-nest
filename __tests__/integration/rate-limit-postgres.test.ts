import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "fs";
import net from "net";
import path from "path";
import { spawnSync } from "child_process";
import { PrismaClient } from "@prisma/client";
import {
    checkTestDatabaseUrl,
    checkConnectedTestDatabase,
    testDatabaseRefusal,
    TEST_USER_EMAIL_DOMAIN,
} from "@/lib/test-database-guard";

/**
 * The request limiter against a REAL PostgreSQL: the migration, the one
 * statement that decides (concurrent requests, the lost race, time after a
 * lock wait, the edge of a window), the cleanup, what happens when the
 * database stops answering, a counted request given back - first the store
 * on its own, then the route for the sign-in email on top of it, and at the
 * end both routes that send mail with the real mail library and a mail
 * server made for the test (nothing is sent anywhere).
 *
 * Runs only when TEST_DATABASE_URL names a throwaway database, and only
 * after `lib/test-database-guard.ts` has accepted both the connection
 * string and the database behind it (this computer, a server other than the
 * app's, a marker a person put there, no foreign data). Without the
 * variable every test here is skipped. How to set one up:
 * `docs/agent-operations/TESTING_STRATEGY.md`.
 *
 * What this file does to that database, and nothing more:
 *   - `prisma migrate deploy` (pending migrations only; never a reset);
 *   - writes and deletes rows of "RateLimitCounter" (the table holds
 *     nothing else than such counters);
 *   - takes short locks on that table and its rows;
 *   - creates one empty schema and drops it again (a database without the
 *     table);
 *   - puts one CHECK on that table for the length of a single test and
 *     takes it off again ("test_counter_bounds": the database itself then refuses
 *     a counter above its limit or below zero);
 *   - writes and deletes rows of "EmailSignIn" for invented addresses, and
 *     one test user (an address of the test domain), deleted again.
 *
 * The app's own database client is never created here: the limiter gets the
 * client below instead.
 */

const TEST_URL = (process.env.TEST_DATABASE_URL ?? "").trim();
const enabled = TEST_URL !== "";

const shared = vi.hoisted(() => ({
    client: null as any,
    SECRET: "a-key-secret-for-the-postgres-tests-0123456789",
    ENTRY_SECRET: "entry-secret-for-the-postgres-tests-0123456789",
    trust:  { trust: "none" } as unknown,
}));
vi.mock("@/lib/prisma", () => ({
    prisma: new Proxy({}, { get: (_target, property) => shared.client[property] }),
}));
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "postgres", keySecret: shared.SECRET }),
    // Whose word about a caller's address is believed - the test's to set.
    clientIpConfig:  () => shared.trust,
}));
vi.mock("@/lib/request-security", () => ({
    isSameOrigin:      () => true,
    forbiddenResponse: () => new Response('{"error":"Forbidden"}', { status: 403 }),
}));
vi.mock("@/lib/auth/email-signin", () => ({ requestEmailSignIn: vi.fn() }));
// For the route of the deletion email only: who is signed in is the test's to say.
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));

import {
    PostgresStore,
    RATE_LIMIT_STORE_TIMEOUT_MS,
    CLEANUP_BATCH_ROWS,
    CLEANUP_MAX_BATCHES,
} from "@/lib/rate-limit-postgres";
import {
    hashKey,
    consume,
    consumeReturnable,
    runRateLimitCleanup,
    resetRateLimitForTests,
    RateLimitUnavailableError,
    type StoreKey,
} from "@/lib/rate-limit";
import { requestEmailSignIn } from "@/lib/auth/email-signin";
import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { emailLimitKey } from "@/lib/email-limit-key";
import { startSmtp, closedPort, stopAllSmtp, type SmtpScript } from "../helpers/smtp-stub";

const SEC  = 1000;
const MIN  = 60 * SEC;
const HOUR = 60 * MIN;
// Real waits (locks, time limits, a second of a window) and a real database:
// every test here may take its time.
vi.setConfig({ testTimeout: 60_000 });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The app's own connection strings, from wherever they are kept - only to make sure this is NOT one of them. */
function workingConnectionStrings(): Array<string | undefined> {
    const found: Array<string | undefined> = [process.env.DATABASE_URL, process.env.DIRECT_URL];
    for (const file of [".env", ".env.local"]) {
        let text: string;
        try {
            text = fs.readFileSync(path.join(process.cwd(), file), "utf8");
        } catch {
            continue;
        }
        for (const line of text.split(/\r?\n/)) {
            const match = /^\s*(?:DATABASE_URL|DIRECT_URL)\s*=\s*(.*)$/.exec(line);
            if (match) found.push(match[1].trim().replace(/^["']|["']$/g, ""));
        }
    }
    return found;
}

function prismaCli(args: string[]) {
    const run = spawnSync(process.execPath, [path.join("node_modules", "prisma", "build", "index.js"), ...args], {
        cwd:      process.cwd(),
        encoding: "utf8",
        // Both names point at the test database for this child process only.
        env:      { ...process.env, DATABASE_URL: TEST_URL, DIRECT_URL: TEST_URL },
    });
    const password = (() => { try { return new URL(TEST_URL).password; } catch { return ""; } })();
    const output = `${run.stdout}${run.stderr}`;
    return { status: run.status, output: password ? output.split(password).join("***") : output };
}

describe.skipIf(!enabled)("request limiter on PostgreSQL (TEST_DATABASE_URL)", () => {
    let database = "";
    let raw: PrismaClient;        // the test's own hands: setup, inspection - and "instance one"
    let second: PrismaClient;     // a second connection pool: "instance two"
    let locker: PrismaClient;     // holds locks
    let store: PostgresStore;
    let migrate = { status: null as number | null, output: "" };
    let drift   = { status: null as number | null, output: "" };

    let scopes = 0;
    /** A key of its own for every test: a new limit name each time. */
    const newScope = () => `test-${Date.now().toString(36)}-${++scopes}`;
    const keyOf = (scope: string, id: string): StoreKey => ({ scope, hash: hashKey({ scope, id }) });

    type Row = { count: number; left_ms: number; version: string };
    /** The stored counter, the time it has left by the database's clock, and which row version it is. */
    async function stored(key: StoreKey): Promise<Row | null> {
        const rows = await raw.$queryRaw<Row[]>`
            SELECT "count",
                   CAST(ROUND(EXTRACT(EPOCH FROM ("windowEndsAt" - clock_timestamp())) * 1000) AS int) AS left_ms,
                   CAST(xmin AS text) || '/' || CAST(ctid AS text) AS version
            FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash}`;
        return rows[0] ?? null;
    }
    // Counted from a whole millisecond: the column keeps no finer time and would
    // round the end up, to a moment later than `endsInMs` from now.
    const put = (key: StoreKey, count: number, endsInMs: number) => raw.$executeRaw`
        INSERT INTO "RateLimitCounter" ("keyHash", "scope", "count", "windowEndsAt")
        VALUES (${key.hash}, ${key.scope}, ${count}::int, date_trunc('milliseconds', clock_timestamp()) + ${endsInMs}::int * interval '1 millisecond')
        ON CONFLICT ("keyHash") DO UPDATE SET "count" = EXCLUDED."count", "windowEndsAt" = EXCLUDED."windowEndsAt"`;
    const rowsInTable = async () => Number((await raw.$queryRaw<Array<{ n: number }>>`SELECT CAST(count(*) AS int) AS n FROM "RateLimitCounter"`)[0].n);

    /** A client that counts the statements the store sends through it. */
    function counting(client: PrismaClient) {
        const sent = { queries: 0, executes: 0 };
        const db = {
            $queryRaw:   (strings: TemplateStringsArray, ...values: unknown[]) => { sent.queries++;  return (client.$queryRaw as any)(strings, ...values); },
            $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => { sent.executes++; return (client.$executeRaw as any)(strings, ...values); },
        };
        return { db: db as any, sent };
    }

    /** Runs `body` while another connection holds a transaction open in which `hold` was carried out. */
    function whileHeld<T>(hold: (tx: any) => Promise<unknown>, body: () => Promise<T>): Promise<T> {
        return locker.$transaction(
            async (tx) => {
                await hold(tx);
                return body();
            },
            { timeout: 25_000, maxWait: 10_000 },
        );
    }

    /** Runs `body` with a client pointed at an address where nothing listens. */
    async function withStoppedDatabase<T>(body: (stopped: PrismaClient) => Promise<T>): Promise<T> {
        const port = await new Promise<number>((resolve) => {
            const probe = net.createServer();
            probe.listen(0, "127.0.0.1", () => {
                const { port: free } = probe.address() as net.AddressInfo;
                probe.close(() => resolve(free));
            });
        });
        const stopped = new PrismaClient({
            datasources: { db: { url: `postgresql://nobody:not-a-real-password@127.0.0.1:${port}/none?connect_timeout=2` } },
            log:         [],
        });
        try {
            return await body(stopped);
        } finally {
            await stopped.$disconnect().catch(() => {});
        }
    }

    let errors: ReturnType<typeof vi.spyOn>;
    let warns: ReturnType<typeof vi.spyOn>;
    const everythingLogged: string[] = [];
    const logged = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.map((call: unknown[]) => call.map(String).join(" "));

    beforeAll(async () => {
        // 1. The connection string - before any connection exists.
        const url = checkTestDatabaseUrl(TEST_URL, process.env, workingConnectionStrings());
        if (!url.ok) throw testDatabaseRefusal(url.reasons);
        database = url.target.database;

        // 2. The database behind it - read-only, before anything is changed.
        raw = new PrismaClient({ datasources: { db: { url: TEST_URL } }, log: [] });
        const before = await checkConnectedTestDatabase(raw, database);
        if (before.length > 0) {
            await raw.$disconnect();
            throw testDatabaseRefusal(before);
        }

        // 3. Pending migrations only. `migrate deploy` never resets anything.
        migrate = prismaCli(["migrate", "deploy"]);
        if (migrate.status !== 0) throw new Error(`prisma migrate deploy failed on the test database:\n${migrate.output}`);
        drift = prismaCli(["migrate", "diff", "--from-url", TEST_URL, "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"]);

        // 4. Now that the tables exist: still nothing foreign in them?
        const after = await checkConnectedTestDatabase(raw, database);
        if (after.length > 0) throw testDatabaseRefusal(after);

        second = new PrismaClient({ datasources: { db: { url: TEST_URL } }, log: [] });
        locker = new PrismaClient({ datasources: { db: { url: TEST_URL } }, log: [] });
        shared.client = raw;
        store = new PostgresStore(raw);
        await raw.$executeRaw`DELETE FROM "RateLimitCounter"`;
    }, 180_000);

    afterAll(async () => {
        if (raw) {
            await raw.$executeRawUnsafe(`ALTER TABLE "RateLimitCounter" DROP CONSTRAINT IF EXISTS "test_counter_bounds"`).catch(() => {});
            await raw.$executeRaw`DELETE FROM "RateLimitCounter"`.catch(() => {});
            await raw.$executeRaw`DELETE FROM "EmailSignIn"`.catch(() => {});
            await raw.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "s303_without_table"`).catch(() => {});
            await raw.$disconnect();
        }
        if (second) await second.$disconnect();
        if (locker) await locker.$disconnect();
    });

    beforeEach(() => {
        resetRateLimitForTests();
        shared.client = raw;
        errors = vi.spyOn(console, "error").mockImplementation(() => {});
        warns  = vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
        everythingLogged.push(...logged(errors), ...logged(warns));
        errors.mockRestore();
        warns.mockRestore();
    });

    // ── the migration ────────────────────────────────────────────────────────

    describe("the migration", () => {
        it("applies cleanly, and the database then matches the schema exactly", () => {
            expect(migrate.status).toBe(0);
            expect(drift.output).toMatch(/No difference detected/i);
            expect(drift.status).toBe(0);
        });

        it("the table is what the plan said: a 32-byte key, a name, a count, an end with a time zone - and two indexes", async () => {
            const columns = await raw.$queryRaw<Array<{ column_name: string; data_type: string; datetime_precision: number | null; is_nullable: string }>>`
                SELECT column_name, data_type, datetime_precision, is_nullable
                FROM information_schema.columns WHERE table_name = 'RateLimitCounter' ORDER BY ordinal_position`;
            expect(columns.map((c) => `${c.column_name}:${c.data_type}:${c.is_nullable}`)).toEqual([
                "keyHash:bytea:NO",
                "scope:text:NO",
                "count:integer:NO",
                "windowEndsAt:timestamp with time zone:NO",
            ]);
            expect(columns[3].datetime_precision).toBe(3);

            const indexes = await raw.$queryRaw<Array<{ indexname: string }>>`
                SELECT indexname FROM pg_indexes WHERE tablename = 'RateLimitCounter' ORDER BY indexname`;
            expect(indexes.map((i) => i.indexname)).toEqual(["RateLimitCounter_pkey", "RateLimitCounter_windowEndsAt_idx"]);
        });

        it("it added a table and touched nothing else: no foreign key points at it or away from it", async () => {
            const constraints = await raw.$queryRaw<Array<{ conname: string; contype: string }>>`
                SELECT conname, CAST(contype AS text) AS contype FROM pg_constraint
                WHERE conrelid = '"RateLimitCounter"'::regclass OR confrelid = '"RateLimitCounter"'::regclass`;
            expect(constraints).toEqual([{ conname: "RateLimitCounter_pkey", contype: "p" }]);
        });
    });

    // ── one key ──────────────────────────────────────────────────────────────

    describe("one key", () => {
        it("lets `limit` requests through and refuses the next - the count stops at the limit", async () => {
            const key = keyOf(newScope(), "k");
            const verdicts = [];
            for (let i = 0; i < 5; i++) verdicts.push(await store.consume(key, 3, HOUR));

            expect(verdicts.map((v) => v.allowed)).toEqual([true, true, true, false, false]);
            expect(verdicts[0]).toEqual({ allowed: true, retryAfterMs: 0 });
            expect((await stored(key))?.count).toBe(3);
        });

        it("a refusal names what is left of the window that began with the FIRST request - by the database's clock", async () => {
            const key = keyOf(newScope(), "k");
            await store.consume(key, 1, HOUR);
            await sleep(1200);

            const refusal = await store.consume(key, 1, HOUR);
            const row = await stored(key);

            expect(refusal.allowed).toBe(false);
            expect(refusal.retryAfterMs).toBeLessThanOrEqual(HOUR - 1200);
            expect(refusal.retryAfterMs).toBeGreaterThan(HOUR - 4000);
            // The same time the row itself holds (read a moment later).
            expect(Math.abs(refusal.retryAfterMs! - row!.left_ms)).toBeLessThan(500);
        });

        it("refusals change NOTHING: the same row version after twenty of them - no write on a closed key", async () => {
            const key = keyOf(newScope(), "k");
            await store.consume(key, 2, HOUR);
            await store.consume(key, 2, HOUR);
            const before = await stored(key);

            const waits: number[] = [];
            for (let i = 0; i < 20; i++) waits.push((await store.consume(key, 2, HOUR)).retryAfterMs!);
            for (let i = 0; i < 5; i++) await store.peek(key, 2);
            const after = await stored(key);

            expect(after!.version).toBe(before!.version);
            expect(after!.count).toBe(2);
            // The wait only ever goes down: asking again never prolongs it.
            expect(waits).toEqual([...waits].sort((a, b) => b - a));
        });

        it("a closed key is refused with ONE statement, and without waiting for a lock somebody else holds on its row", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 3, 40 * SEC);
            const { db, sent } = counting(raw);
            const counted = new PostgresStore(db);

            const took = await whileHeld(
                (tx) => tx.$queryRaw`SELECT 1 FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash} FOR UPDATE`,
                async () => {
                    const started = Date.now();
                    const verdict = await counted.consume(key, 3, HOUR);
                    expect(verdict.allowed).toBe(false);
                    expect(verdict.retryAfterMs).toBeGreaterThan(38 * SEC);
                    return Date.now() - started;
                },
            );

            expect(took).toBeLessThan(1000);
            expect(sent).toEqual({ queries: 1, executes: 0 });
        });

        it("peek counts nothing and says what the next request would get", async () => {
            const key = keyOf(newScope(), "k");
            expect(await store.peek(key, 2)).toEqual({ allowed: true, retryAfterMs: 0 });      // never seen
            expect(await stored(key)).toBeNull();                                             // and still not there

            await store.consume(key, 2, HOUR);
            for (let i = 0; i < 10; i++) expect((await store.peek(key, 2)).allowed).toBe(true);
            expect((await stored(key))?.count).toBe(1);

            await store.consume(key, 2, HOUR);
            const full = await store.peek(key, 2);
            expect(full.allowed).toBe(false);
            expect(full.retryAfterMs).toBeGreaterThan(HOUR - 5000);
        });

        it("keys share nothing: another caller, and the same caller under another limit, start from zero", async () => {
            const scope = newScope();
            await store.consume(keyOf(scope, "a"), 1, HOUR);

            expect((await store.consume(keyOf(scope, "a"), 1, HOUR)).allowed).toBe(false);
            expect((await store.consume(keyOf(scope, "b"), 1, HOUR)).allowed).toBe(true);
            expect((await store.consume(keyOf(newScope(), "a"), 1, HOUR)).allowed).toBe(true);
        });
    });

    // ── the edge of a window ─────────────────────────────────────────────────

    describe("the edge of a fixed window", () => {
        it("waiting exactly as long as the refusal said is enough - and a new window begins there", async () => {
            const key = keyOf(newScope(), "k");
            const WINDOW = 1500;
            await store.consume(key, 2, WINDOW);
            await store.consume(key, 2, WINDOW);
            const refusal = await store.consume(key, 2, WINDOW);
            expect(refusal.allowed).toBe(false);
            expect(refusal.retryAfterMs).toBeLessThanOrEqual(WINDOW);

            await sleep(refusal.retryAfterMs! + 5);

            expect(await store.consume(key, 2, WINDOW)).toEqual({ allowed: true, retryAfterMs: 0 });
            const row = await stored(key);
            expect(row!.count).toBe(1);                         // the first of a new window
            expect(row!.left_ms).toBeGreaterThan(WINDOW - 600);
        });

        it("a moment before the end the key is still closed", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 5, 1500);

            const refusal = await store.consume(key, 5, HOUR);
            expect(refusal.allowed).toBe(false);
            expect(refusal.retryAfterMs).toBeLessThanOrEqual(1500);
            expect(refusal.retryAfterMs).toBeGreaterThan(0);
            expect((await store.peek(key, 5)).allowed).toBe(false);
        });

        it("an hour-long window that has ended (its end moved into the past - time is the database's): the next request starts a new one", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 5, -1);                              // full, ended a millisecond ago

            expect((await store.peek(key, 5)).allowed).toBe(true);
            expect(await store.consume(key, 5, HOUR)).toEqual({ allowed: true, retryAfterMs: 0 });
            const row = await stored(key);
            expect(row!.count).toBe(1);
            expect(row!.left_ms).toBeGreaterThan(HOUR - 5000);
            expect(row!.left_ms).toBeLessThanOrEqual(HOUR);
        });

        it("six windows in a row under load: never more than the limit in any of them", async () => {
            const key = keyOf(newScope(), "k");
            const WINDOW = 500, LIMIT = 4;
            const until = Date.now() + 3200;
            let allowed = 0, refused = 0;

            await Promise.all(Array.from({ length: 8 }, async (_unused, worker) => {
                const mine = new PostgresStore(worker % 2 === 0 ? raw : second);
                while (Date.now() < until) {
                    ((await mine.consume(key, LIMIT, WINDOW)).allowed ? allowed++ : refused++);
                }
            }));

            // 3.2 s of 0.5 s windows: at most seven windows can have begun.
            expect(allowed).toBeLessThanOrEqual(7 * LIMIT);
            expect(allowed).toBeGreaterThanOrEqual(4 * LIMIT);
            expect(refused).toBeGreaterThan(allowed);
            expect((await stored(key))!.count).toBeLessThanOrEqual(LIMIT);
        });
    });

    // ── many requests at once ────────────────────────────────────────────────

    describe("requests at the same time, from two instances", () => {
        it("sixty at once for one key through two connection pools: exactly `limit` get through, the count is exactly `limit`", async () => {
            const key = keyOf(newScope(), "k");
            const one = new PostgresStore(raw), two = new PostgresStore(second);

            const verdicts = await Promise.all(
                Array.from({ length: 60 }, (_unused, i) => (i % 2 === 0 ? one : two).consume(key, 7, HOUR)),
            );

            expect(verdicts.filter((v) => v.allowed)).toHaveLength(7);
            const refusals = verdicts.filter((v) => !v.allowed);
            expect(refusals).toHaveLength(53);
            for (const refusal of refusals) {
                expect(refusal.retryAfterMs).toBeGreaterThan(HOUR - 10_000);
                expect(refusal.retryAfterMs).toBeLessThanOrEqual(HOUR);
            }
            expect((await stored(key))!.count).toBe(7);
        });

        it("the very first requests for a new key, all at once: one row, the right count", async () => {
            const key = keyOf(newScope(), "k");

            const verdicts = await Promise.all(
                Array.from({ length: 30 }, (_unused, i) => new PostgresStore(i % 2 === 0 ? raw : second).consume(key, 30, HOUR)),
            );

            expect(verdicts.every((v) => v.allowed)).toBe(true);
            expect((await stored(key))!.count).toBe(30);
        });

        it("forty keys at once, each with its own limit: every one exact", async () => {
            const scope = newScope();
            const keys = Array.from({ length: 40 }, (_unused, i) => keyOf(scope, `caller-${i}`));

            const results = await Promise.all(keys.flatMap((key, i) =>
                Array.from({ length: 6 }, (_unused, n) => new PostgresStore(n % 2 === 0 ? raw : second)
                    .consume(key, 3, HOUR).then((verdict) => ({ i, allowed: verdict.allowed })))));

            for (let i = 0; i < keys.length; i++) {
                expect(results.filter((r) => r.i === i && r.allowed)).toHaveLength(3);
            }
            const counts = await Promise.all(keys.map(async (key) => (await stored(key))!.count));
            expect(new Set(counts)).toEqual(new Set([3]));
        });

        it("what one instance counted, the other sees - and so does a process started afterwards", async () => {
            const key = keyOf(newScope(), "k");
            const one = new PostgresStore(raw), two = new PostgresStore(second);

            expect((await one.consume(key, 3, HOUR)).allowed).toBe(true);
            expect((await two.consume(key, 3, HOUR)).allowed).toBe(true);
            expect((await one.consume(key, 3, HOUR)).allowed).toBe(true);
            expect((await two.consume(key, 3, HOUR)).allowed).toBe(false);
            expect((await one.peek(key, 3)).allowed).toBe(false);

            // "Restart": a new pool, a new store object - nothing kept in memory.
            const fresh = new PrismaClient({ datasources: { db: { url: TEST_URL } }, log: [] });
            try {
                const restarted = new PostgresStore(fresh);
                const verdict = await restarted.consume(key, 3, HOUR);
                expect(verdict.allowed).toBe(false);
                expect(verdict.retryAfterMs).toBeGreaterThan(HOUR - 10_000);
            } finally {
                await fresh.$disconnect();
            }
        });
    });

    // ── the lost race, and time after a lock wait ────────────────────────────

    describe("the race for the last free place", () => {
        it("the loser gets no row, reads the time left with ONE more statement, is refused - and wrote nothing", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 2, 40 * SEC);                        // 2 of 3
            const { db, sent } = counting(raw);
            const loser = new PostgresStore(db);

            // Another request takes the last place and commits half a second later.
            let pending!: Promise<{ allowed: boolean; retryAfterMs: number | null }>;
            await whileHeld(
                (tx) => tx.$executeRaw`UPDATE "RateLimitCounter" SET "count" = "count" + 1 WHERE "keyHash" = ${key.hash}`,
                async () => {
                    pending = loser.consume(key, 3, HOUR);       // open when it starts; waits for the row
                    await sleep(500);
                },
            );
            const winnersVersion = (await stored(key))!.version;
            const verdict = await pending;

            expect(verdict.allowed).toBe(false);
            expect(verdict.retryAfterMs).toBeGreaterThan(37 * SEC);
            expect(verdict.retryAfterMs).toBeLessThanOrEqual(40 * SEC);
            // consume (no row) + peek.
            expect(sent).toEqual({ queries: 2, executes: 0 });
            const row = await stored(key);
            expect(row!.count).toBe(3);                         // never 4
            expect(row!.version).toBe(winnersVersion);          // the loser left no row version behind
        });
    });

    describe("time after waiting for a row's lock", () => {
        it("a new window is measured from when the lock was GOT, not from when the statement began", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 1, -1000);                           // ended a second ago

            let pending!: Promise<unknown>;
            await whileHeld(
                (tx) => tx.$queryRaw`SELECT 1 FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash} FOR UPDATE`,
                async () => {
                    pending = store.consume(key, 3, MIN);
                    await sleep(1200);                          // the statement waits all this time
                },
            );
            expect(await pending).toEqual({ allowed: true, retryAfterMs: 0 });

            const row = await stored(key);
            expect(row!.count).toBe(1);
            // With the statement's start time the window would have 58.8 s left or less.
            expect(row!.left_ms).toBeGreaterThan(MIN - 700);
        });

        it("a window that ends DURING the wait is seen as ended: the request opens a new one instead of counting into the old", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 1, 400);                             // 1 of 3, ends in 0.4 s

            let pending!: Promise<unknown>;
            await whileHeld(
                (tx) => tx.$queryRaw`SELECT 1 FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash} FOR UPDATE`,
                async () => {
                    pending = store.consume(key, 3, MIN);
                    await sleep(1200);
                },
            );
            expect(await pending).toEqual({ allowed: true, retryAfterMs: 0 });

            const row = await stored(key);
            expect(row!.count).toBe(1);                         // not 2
            expect(row!.left_ms).toBeGreaterThan(MIN - 700);
        });
    });

    // ── cleanup ──────────────────────────────────────────────────────────────

    describe("cleanup", () => {
        const bulk = (scope: string, rows: number, endsInSeconds: number) => raw.$executeRaw`
            INSERT INTO "RateLimitCounter" ("keyHash", "scope", "count", "windowEndsAt")
            SELECT sha256(convert_to(${scope}::text || g::text, 'UTF8')), ${scope}::text, 1,
                   clock_timestamp() + ${endsInSeconds}::int * interval '1 second'
            FROM generate_series(1, ${rows}::int) g`;
        const countOf = async (scope: string) => Number((await raw.$queryRaw<Array<{ n: number }>>`
            SELECT CAST(count(*) AS int) AS n FROM "RateLimitCounter" WHERE "scope" = ${scope}`)[0].n);

        beforeEach(async () => { await raw.$executeRaw`DELETE FROM "RateLimitCounter"`; });

        it("deletes every counter whose window has ended, in batches, and none that is still running", async () => {
            const ended = newScope(), running = newScope();
            await bulk(ended, 2 * CLEANUP_BATCH_ROWS + 345, -5);
            await bulk(running, 25, 600);
            const { db, sent } = counting(raw);

            expect(await new PostgresStore(db).cleanup()).toEqual({ removed: 2 * CLEANUP_BATCH_ROWS + 345, more: false });
            expect(sent.executes).toBe(3);                      // 1000 + 1000 + 345
            expect(await countOf(ended)).toBe(0);
            expect(await countOf(running)).toBe(25);
        });

        it("one run takes at most 50 batches and says that more is left; the next run finishes", async () => {
            const ended = newScope();
            await bulk(ended, CLEANUP_MAX_BATCHES * CLEANUP_BATCH_ROWS + 1, -5);

            expect(await store.cleanup()).toEqual({ removed: CLEANUP_MAX_BATCHES * CLEANUP_BATCH_ROWS, more: true });
            expect(await countOf(ended)).toBe(1);
            expect(await store.cleanup()).toEqual({ removed: 1, more: false });
            expect(await rowsInTable()).toBe(0);
        });

        it("an empty table: nothing happens, nothing fails", async () => {
            expect(await store.cleanup()).toEqual({ removed: 0, more: false });
        });

        it("through the limiter, as the timer calls it: the same, and it never throws", async () => {
            const ended = newScope();
            await bulk(ended, 10, -5);

            expect(await runRateLimitCleanup()).toEqual({ removed: 10, more: false });
        });

        it("a counter that a request is reopening at this very moment is skipped at once - and is alive afterwards", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 3, -5000);                           // ended

            const took = await whileHeld(
                // A request resets the row; its transaction is still open.
                (tx) => tx.$executeRaw`UPDATE "RateLimitCounter" SET "count" = 1, "windowEndsAt" = clock_timestamp() + interval '1 hour' WHERE "keyHash" = ${key.hash}`,
                async () => {
                    const started = Date.now();
                    expect(await store.cleanup()).toEqual({ removed: 0, more: false });
                    return Date.now() - started;
                },
            );

            expect(took).toBeLessThan(1000);                    // it did not wait for the lock
            expect((await stored(key))!.count).toBe(1);
        });

        it("a request for a counter the cleanup is deleting at this moment waits for it and then counts in a new window", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 3, -5000);

            let pending!: Promise<unknown>;
            await whileHeld(
                (tx) => tx.$executeRaw`DELETE FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash}`,
                async () => {
                    pending = store.consume(key, 3, HOUR);
                    await sleep(400);
                },
            );

            expect(await pending).toEqual({ allowed: true, retryAfterMs: 0 });
            const row = await stored(key);
            expect(row!.count).toBe(1);
            expect(row!.left_ms).toBeGreaterThan(HOUR - 5000);
        });

        it("the cleanup's condition is the exact opposite of 'still counts': a row it would delete is never one that refuses", async () => {
            const scope = newScope();
            const ended = keyOf(scope, "ended"), running = keyOf(scope, "running");
            await put(ended, 3, -1);
            await put(running, 3, 30 * SEC);

            expect((await store.peek(ended, 3)).allowed).toBe(true);
            expect((await store.peek(running, 3)).allowed).toBe(false);
            await store.cleanup();
            expect(await stored(ended)).toBeNull();
            expect(await stored(running)).not.toBeNull();
        });
    });

    // ── what is stored, and what is logged ───────────────────────────────────

    // ── giving a counted request back ───────────────────────

    describe("giving a counted request back", () => {
        let boxes = 0;
        /** A mailbox of its own for every test, under a limit a request can be given back to. */
        const newBox = () => ({ scope: "email-signin:request:email", id: `giveback-${Date.now().toString(36)}-${++boxes}@example.com` });
        const endOf = async (key: StoreKey): Promise<Date | null> => (await raw.$queryRaw<Array<{ ends: Date }>>`
            SELECT "windowEndsAt" AS ends FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash}`)[0]?.ends ?? null;

        /**
         * While `body` runs the DATABASE refuses every statement that would
         * leave a counter of `scope` above `max` or below zero - at any
         * moment, also one no test could look at. A refused statement fails
         * the call that sent it, and so the test.
         */
        async function withBounds<T>(scope: string, max: number, body: () => Promise<T>): Promise<T> {
            if (!/^[a-z0-9:-]+$/.test(scope) || !Number.isInteger(max)) throw new Error("not a limit's name and a whole number");
            await raw.$executeRawUnsafe(
                `ALTER TABLE "RateLimitCounter" ADD CONSTRAINT "test_counter_bounds" CHECK ("scope" <> '${scope}' OR "count" BETWEEN 0 AND ${max})`,
            );
            try {
                return await body();
            } finally {
                await raw.$executeRawUnsafe(`ALTER TABLE "RateLimitCounter" DROP CONSTRAINT IF EXISTS "test_counter_bounds"`);
            }
        }

        it("frees exactly one place and leaves the end of the window where it was - for a request that made the row, one that added to it, and one that began a new window over an old row", async () => {
            const key = keyOf(newScope(), "k");

            const made = await store.consumeCounted(key, 3, HOUR);
            const end = (await endOf(key))!;
            expect(made.windowEndsAt!.getTime()).toBe(end.getTime());          // the stored end, to the millisecond
            expect(await store.giveBack(key, made.windowEndsAt!)).toBe(true);
            expect((await stored(key))!.count).toBe(0);
            expect((await endOf(key))!.getTime()).toBe(end.getTime());

            await store.consume(key, 3, HOUR);
            const added = await store.consumeCounted(key, 3, HOUR);
            expect(added.windowEndsAt!.getTime()).toBe(end.getTime());         // the same window
            expect((await stored(key))!.count).toBe(2);
            expect(await store.giveBack(key, added.windowEndsAt!)).toBe(true);
            expect((await stored(key))!.count).toBe(1);
            expect((await endOf(key))!.getTime()).toBe(end.getTime());

            await put(key, 3, -1000);                                          // a full window that has ended
            const reopened = await store.consumeCounted(key, 3, HOUR);
            const newEnd = (await endOf(key))!;
            expect(reopened.verdict.allowed).toBe(true);
            expect(reopened.windowEndsAt!.getTime()).toBe(newEnd.getTime());
            expect(newEnd.getTime()).toBeGreaterThan(end.getTime());
            expect(await store.giveBack(key, reopened.windowEndsAt!)).toBe(true);
            expect((await stored(key))!.count).toBe(0);
            expect((await endOf(key))!.getTime()).toBe(newEnd.getTime());
        });

        it("`consume` and the counting form are one statement: the same verdicts, the same rows, request for request", async () => {
            const scope = newScope();
            const plain = keyOf(scope, "plain"), counted = keyOf(scope, "counted");
            const verdicts: unknown[][] = [];
            for (let i = 0; i < 5; i++) {
                verdicts.push([
                    (await store.consume(plain, 3, HOUR)).allowed,
                    (await store.consumeCounted(counted, 3, HOUR)).verdict.allowed,
                ]);
            }

            expect(verdicts).toEqual([[true, true], [true, true], [true, true], [false, false], [false, false]]);
            expect((await stored(plain))!.count).toBe(3);
            expect((await stored(counted))!.count).toBe(3);
        });

        it("a refused request names no window, and neither does one that lost the race for the last place", async () => {
            const key = keyOf(newScope(), "k");
            await put(key, 2, 40 * SEC);                                       // 2 of 3

            // Another request takes the last place and commits half a second later.
            let pending!: ReturnType<PostgresStore["consumeCounted"]>;
            await whileHeld(
                (tx) => tx.$executeRaw`UPDATE "RateLimitCounter" SET "count" = "count" + 1 WHERE "keyHash" = ${key.hash}`,
                async () => {
                    pending = store.consumeCounted(key, 3, HOUR);              // open when it starts; waits for the row
                    await sleep(500);
                },
            );
            const lost    = await pending;
            const refused = await store.consumeCounted(key, 3, HOUR);

            expect(lost.verdict.allowed).toBe(false);
            expect(lost.windowEndsAt).toBeNull();
            expect(refused.verdict.allowed).toBe(false);
            expect(refused.windowEndsAt).toBeNull();
            expect((await stored(key))!.count).toBe(3);

            // ...and through the limiter there is then no right to give back at all.
            const box = newBox();
            await consumeReturnable(box, 1, HOUR);
            expect((await consumeReturnable(box, 1, HOUR)).giveBack).toBeNull();
        });

        it("the right of ONE request, used again - in a row and at the same moment: one statement reaches the database, one place comes back", async () => {
            const box = newBox();
            const { db, sent } = counting(raw);
            shared.client = db;
            await consumeReturnable(box, 5, HOUR);
            await consumeReturnable(box, 5, HOUR);
            const third = await consumeReturnable(box, 5, HOUR);
            const before = { ...sent };

            const together = await Promise.all([third.giveBack!(), third.giveBack!(), third.giveBack!(), third.giveBack!()]);
            const later    = await third.giveBack!();

            expect([...together, later].filter((result) => result === "given_back")).toHaveLength(1);
            expect(sent.executes - before.executes).toBe(1);
            expect(sent.queries).toBe(before.queries);
            // Two requests stay counted: nobody else's was taken off.
            expect((await stored(keyOf(box.scope, box.id)))!.count).toBe(2);
        });

        it("every counted request has a right of its own: five give five places back, at once - and each of them once", async () => {
            const box = newBox();
            const rights = [];
            for (let i = 0; i < 5; i++) rights.push((await consumeReturnable(box, 5, HOUR)).giveBack!);

            const results = await Promise.all([...rights, ...rights].map((right) => right()));

            expect(results.filter((result) => result === "given_back")).toHaveLength(5);
            expect((await stored(keyOf(box.scope, box.id)))!.count).toBe(0);
        });

        it("what the database guards by itself, and what it cannot: never below zero, never another window - but it cannot tell a repeat, which is why a right is used once", async () => {
            const key = keyOf(newScope(), "k");
            const one = await store.consumeCounted(key, 5, HOUR);
            await store.consume(key, 5, HOUR);
            await store.consume(key, 5, HOUR);                                  // three counted

            // The bare statement sent five times, as a caller without the
            // one-shot right would: the store obeys - down to zero, not further.
            const answers = [];
            for (let i = 0; i < 5; i++) answers.push(await store.giveBack(key, one.windowEndsAt!));

            expect(answers).toEqual([true, true, true, false, false]);
            expect((await stored(key))!.count).toBe(0);
        });

        it("the next window has begun: a give-back from the window before finds nothing, and the new window is not even rewritten", async () => {
            const key = keyOf(newScope(), "k");
            const old = await store.consumeCounted(key, 3, 400);
            await sleep(500);
            const fresh = await store.consumeCounted(key, 3, HOUR);             // a new window, one counted
            const version = (await stored(key))!.version;

            expect(await store.giveBack(key, old.windowEndsAt!)).toBe(false);

            const row = await stored(key);
            expect(row!.count).toBe(1);
            expect(row!.version).toBe(version);
            expect((await endOf(key))!.getTime()).toBe(fresh.windowEndsAt!.getTime());
            expect(fresh.windowEndsAt!.getTime()).toBeGreaterThan(old.windowEndsAt!.getTime());
        });

        it("the window has ended and nothing came after it: nothing is given back, the row is left as it is, and the next request starts at one", async () => {
            const key = keyOf(newScope(), "k");
            const old = await store.consumeCounted(key, 3, 300);
            await store.consume(key, 3, 300);
            await sleep(400);
            const version = (await stored(key))!.version;

            expect(await store.giveBack(key, old.windowEndsAt!)).toBe(false);
            expect((await stored(key))!.version).toBe(version);

            await store.consume(key, 3, HOUR);
            expect((await stored(key))!.count).toBe(1);
        });

        it("the cleanup has removed the row meanwhile: nothing is given back and no row is made", async () => {
            const key = keyOf(newScope(), "k");
            const old = await store.consumeCounted(key, 3, 300);
            await sleep(400);
            await store.cleanup();
            expect(await stored(key)).toBeNull();

            expect(await store.giveBack(key, old.windowEndsAt!)).toBe(false);
            expect(await stored(key)).toBeNull();
        });

        it("another key is never touched - not even one whose window ends at the very same millisecond", async () => {
            const scope = newScope();
            const mine = keyOf(scope, "mine"), theirs = keyOf(scope, "theirs");
            await put(mine, 2, HOUR);
            await put(theirs, 2, HOUR);
            await raw.$executeRaw`
                UPDATE "RateLimitCounter"
                SET "windowEndsAt" = (SELECT "windowEndsAt" FROM "RateLimitCounter" WHERE "keyHash" = ${mine.hash})
                WHERE "keyHash" = ${theirs.hash}`;
            const end = (await endOf(mine))!;
            expect((await endOf(theirs))!.getTime()).toBe(end.getTime());
            const theirVersion = (await stored(theirs))!.version;

            expect(await store.giveBack(mine, end)).toBe(true);

            expect((await stored(mine))!.count).toBe(1);
            expect(await stored(theirs)).toMatchObject({ count: 2, version: theirVersion });
        });

        it("forty at once for one key through two connection pools, every counted one given back at once, forty again: exact each time - and at no moment above the limit or below zero", async () => {
            const scope = newScope();
            const key = keyOf(scope, "k");
            const other = new PostgresStore(second);

            await withBounds(scope, 5, async () => {
                const burst = () => Promise.all(Array.from({ length: 40 }, (_unused, i) => (i % 2 ? store : other).consumeCounted(key, 5, HOUR)));

                const counted = (await burst()).filter((one) => one.verdict.allowed);
                expect(counted).toHaveLength(5);
                expect((await stored(key))!.count).toBe(5);

                const back = await Promise.all(counted.map((one, i) => (i % 2 ? store : other).giveBack(key, one.windowEndsAt!)));
                expect(back).toEqual([true, true, true, true, true]);
                expect((await stored(key))!.count).toBe(0);

                expect((await burst()).filter((one) => one.verdict.allowed)).toHaveLength(5);
                expect((await stored(key))!.count).toBe(5);
            });
        });

        it("requests and give-backs racing each other through eight short windows: no window ever holds more than the limit, and nothing is given back that was not counted in it", async () => {
            const scope = newScope();
            const key = keyOf(scope, "k");
            const other = new PostgresStore(second);
            const WINDOW = 400, LIMIT = 4;
            const windows = new Map<number, { counted: number; back: number }>();
            let late = 0;

            await withBounds(scope, LIMIT, async () => {
                const until = Date.now() + 8 * WINDOW;
                const worker = async (n: number) => {
                    const mine = n % 2 ? store : other;
                    let turn = 0;
                    while (Date.now() < until) {
                        const one = await mine.consumeCounted(key, LIMIT, WINDOW);
                        if (!one.windowEndsAt) { await sleep(5); continue; }
                        const at = one.windowEndsAt.getTime();
                        const tally = windows.get(at) ?? { counted: 0, back: 0 };
                        windows.set(at, tally);
                        tally.counted++;
                        if (++turn % 3 === 0) continue;                        // every third stays counted
                        await sleep(n * 12);                                   // some arrive after their window has ended
                        if (await mine.giveBack(key, one.windowEndsAt)) tally.back++; else late++;
                    }
                };
                await Promise.all(Array.from({ length: 12 }, (_unused, n) => worker(n)));
            });

            expect(windows.size).toBeGreaterThanOrEqual(6);
            let given = 0;
            for (const { counted, back } of windows.values()) {
                expect(back).toBeLessThanOrEqual(counted);
                expect(counted - back).toBeLessThanOrEqual(LIMIT);
                given += back;
            }
            expect(given).toBeGreaterThan(20);                                 // the race did happen
            expect(late).toBeGreaterThanOrEqual(0);
        });

        it("a give-back and ten requests arriving together at a full key, twenty times over: at most the one freed place is taken", async () => {
            const scope = newScope();
            const other = new PostgresStore(second);

            await withBounds(scope, 5, async () => {
                for (let round = 0; round < 20; round++) {
                    const key = keyOf(scope, `k${round}`);
                    const filled = [];
                    for (let i = 0; i < 5; i++) filled.push(await store.consumeCounted(key, 5, HOUR));

                    const [back, ...requests] = await Promise.all([
                        store.giveBack(key, filled[round % 5].windowEndsAt!),
                        ...Array.from({ length: 10 }, (_unused, i) => (i % 2 ? store : other).consumeCounted(key, 5, HOUR)),
                    ]);

                    const got = requests.filter((one) => (one as { verdict: { allowed: boolean } }).verdict.allowed).length;
                    expect(back).toBe(true);
                    expect(got).toBeLessThanOrEqual(1);
                    expect((await stored(key))!.count).toBe(4 + got);
                }
            });
        });

        it("the database is gone when the request is to be given back: 'not given back', nothing thrown, the request stays counted - and the right is spent", async () => {
            const box = newBox();
            const counted = await consumeReturnable(box, 5, HOUR);

            const outcome = await withStoppedDatabase(async (stopped) => {
                shared.client = stopped;
                try {
                    return await counted.giveBack!();
                } finally {
                    shared.client = raw;
                }
            });

            expect(outcome).toBe("not_given_back");
            expect(await counted.giveBack!()).toBe("not_given_back");          // the database is back; the right is not
            expect((await stored(keyOf(box.scope, box.id)))!.count).toBe(1);
            expect(logged(errors).join("\n")).toContain("the limit store cannot be asked");
        });

        it("the give-back waits behind somebody's lock for longer than the time limit: the answer is 'not given back' - the database carries it out afterwards, ONCE, and asking again adds nothing", async () => {
            const box = newBox();
            const key = keyOf(box.scope, box.id);
            await consumeReturnable(box, 5, HOUR);
            await consumeReturnable(box, 5, HOUR);
            const third = await consumeReturnable(box, 5, HOUR);                // three counted

            let answer = "", again = "", ms = 0;
            await whileHeld(
                (tx) => tx.$queryRaw`SELECT 1 FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash} FOR UPDATE`,
                async () => {
                    const t0 = Date.now();
                    answer = await third.giveBack!();
                    ms = Date.now() - t0;
                    again = await third.giveBack!();                           // while the first still waits in the database
                    expect((await stored(key))!.count).toBe(3);
                },
            );
            await sleep(500);                                                   // the lock is gone; the waiting statement goes through

            expect(answer).toBe("not_given_back");
            expect(again).toBe("not_given_back");
            expect(ms).toBeGreaterThanOrEqual(RATE_LIMIT_STORE_TIMEOUT_MS - 100);
            expect((await stored(key))!.count).toBe(2);                         // once - not twice, and not lost
            expect(await third.giveBack!()).toBe("not_given_back");
            expect((await stored(key))!.count).toBe(2);
        });

        it("a limit per network address or per account cannot be asked for a right at all, and nothing is counted for trying", async () => {
            for (const scope of ["email-signin:request:ip", "delete-request:user"]) {
                await expect(consumeReturnable({ scope, id: "203.0.113.200" }, 5, HOUR)).rejects.toThrow(RangeError);
                expect(await stored(keyOf(scope, "203.0.113.200"))).toBeNull();
            }
        });

        it("the table is as the migration left it: the check used by these tests is gone", async () => {
            const constraints = await raw.$queryRaw<Array<{ conname: string }>>`
                SELECT conname FROM pg_constraint WHERE conrelid = '"RateLimitCounter"'::regclass`;
            expect(constraints).toEqual([{ conname: "RateLimitCounter_pkey" }]);
        });
    });

    describe("what is in the table", () => {
        it("32 bytes and the limit's name - no IP address, no email address, no user id, however they are looked for", async () => {
            await raw.$executeRaw`DELETE FROM "RateLimitCounter"`;
            const plain = ["203.0.113.7", "person@example.com", "cku1x2y3z0000abcdefghijkl"];
            const scopes = ["email-signin:request:ip", "email-signin:request:email", "delete-request:user"];
            for (let i = 0; i < plain.length; i++) await consume({ scope: scopes[i], id: plain[i] }, 5, HOUR);

            const rows = await raw.$queryRaw<Array<{ bytes: number; scope: string; as_text: string; as_hex: string }>>`
                SELECT octet_length("keyHash") AS bytes, "scope",
                       encode("keyHash", 'escape') AS as_text, encode("keyHash", 'hex') AS as_hex
                FROM "RateLimitCounter" ORDER BY "scope"`;

            expect(rows).toHaveLength(3);
            expect(rows.map((r) => r.scope).sort()).toEqual([...scopes].sort());
            for (const row of rows) {
                expect(row.bytes).toBe(32);
                for (const value of plain) {
                    expect(row.as_text).not.toContain(value);
                    expect(row.scope).not.toContain(value);
                    expect(row.as_hex).not.toContain(Buffer.from(value).toString("hex"));
                }
            }
            // And it is the HMAC under the configured secret - not a plain hash anybody could redo.
            const { createHmac, createHash } = await import("crypto");
            const expected = createHmac("sha256", shared.SECRET).update(scopes[0]).update("\n").update(plain[0]).digest("hex");
            expect(rows.map((r) => r.as_hex)).toContain(expected);
            expect(rows.map((r) => r.as_hex)).not.toContain(createHash("sha256").update(plain[0]).digest("hex"));
        });

        it("a 16 000-character identifier is stored as 32 bytes like any other", async () => {
            const key = keyOf(newScope(), "x".repeat(16_000));
            await store.consume(key, 1, HOUR);

            const rows = await raw.$queryRaw<Array<{ bytes: number }>>`
                SELECT octet_length("keyHash") AS bytes FROM "RateLimitCounter" WHERE "keyHash" = ${key.hash}`;
            expect(rows).toEqual([{ bytes: 32 }]);
        });
    });

    // ── the database does not answer ─────────────────────────────────────────

    describe("the database cannot be asked", () => {
        it("nothing listens at its address: every call fails as 'cannot be checked' - within seconds, never a verdict", async () => {
            await withStoppedDatabase(async (stopped) => {
                const down = new PostgresStore(stopped);
                const key = keyOf(newScope(), "k");
                const started = Date.now();

                await expect(down.consume(key, 3, HOUR)).rejects.toBeInstanceOf(RateLimitUnavailableError);
                await expect(down.peek(key, 3)).rejects.toBeInstanceOf(RateLimitUnavailableError);
                await expect(down.cleanup()).rejects.toBeInstanceOf(RateLimitUnavailableError);

                expect(Date.now() - started).toBeLessThan(3 * RATE_LIMIT_STORE_TIMEOUT_MS + 2500);
            });
        });

        it("it accepts the statement and stays silent: given up after the time limit; when it thaws, the limiter simply works again", async () => {
            const key = keyOf(newScope(), "k");
            await store.consume(key, 3, HOUR);                  // 1 of 3
            const before = await stored(key);

            let failure: unknown, took = 0;
            await whileHeld(
                (tx) => tx.$executeRawUnsafe(`LOCK TABLE "RateLimitCounter" IN ACCESS EXCLUSIVE MODE`),
                async () => {
                    const started = Date.now();
                    failure = await store.consume(key, 3, HOUR).catch((e) => e);
                    took = Date.now() - started;
                },
            );

            expect(failure).toBeInstanceOf(RateLimitUnavailableError);
            expect(took).toBeGreaterThanOrEqual(RATE_LIMIT_STORE_TIMEOUT_MS - 50);
            expect(took).toBeLessThan(RATE_LIMIT_STORE_TIMEOUT_MS + 1500);

            // The statement that ran out of time is not cancelled: the thawed
            // database carries it out. A late count makes the limit stricter
            // by one - it cannot go above the limit and cannot move the end.
            await sleep(600);
            const late = await stored(key);
            expect(late!.count).toBe(2);
            expect(Math.abs((before!.left_ms - late!.left_ms) - 0)).toBeLessThan(6000);   // same window, only time has passed

            expect((await store.consume(key, 3, HOUR)).allowed).toBe(true);               // 3 of 3
            expect((await store.consume(key, 3, HOUR)).allowed).toBe(false);
            expect((await stored(key))!.count).toBe(3);

            // One line for the outage, one for the recovery.
            expect(logged(errors).filter((line) => line.includes("cannot be asked"))).toHaveLength(1);
            expect(logged(errors)[0]).toContain("RateLimitStoreTimeout");
            expect(logged(warns).filter((line) => line.includes("answers again"))).toHaveLength(1);
            expect(logged(warns)[0]).toContain("1 request(s) were refused");
        });

        it("the table is not there (the migration was not applied): refused, and the log says what to look at", async () => {
            await raw.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "s303_without_table"`);
            const url = new URL(TEST_URL);
            url.searchParams.set("schema", "s303_without_table");
            const without = new PrismaClient({ datasources: { db: { url: url.toString() } }, log: [] });
            try {
                await expect(new PostgresStore(without).consume(keyOf(newScope(), "k"), 3, HOUR))
                    .rejects.toBeInstanceOf(RateLimitUnavailableError);
            } finally {
                await without.$disconnect();
                await raw.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "s303_without_table"`);
            }

            expect(logged(errors)[0]).toContain("42P01");
            expect(logged(errors)[0]).toContain("has the migration add_rate_limit_counters been applied?");
        });

        it("through the limiter's own functions: the same refusal, and no quiet switch to counting in memory", async () => {
            await withStoppedDatabase(async (stopped) => {
                shared.client = stopped;
                resetRateLimitForTests();

                await expect(consume({ scope: "test-through-limiter", id: "k" }, 3, HOUR))
                    .rejects.toBeInstanceOf(RateLimitUnavailableError);
                expect(((globalThis as any)[Symbol.for("movienest.rateLimit.memory")] as Map<string, unknown>).size).toBe(0);
                expect(await runRateLimitCleanup()).toEqual({ removed: 0, more: false });     // reported, not thrown
            });
        });
    });

    // ── the route for the sign-in email on top of it ─────────────────────────

    describe("POST /api/email-signin/request with its limits in PostgreSQL", () => {
        const HOME = "203.0.113.7", OTHER = "198.51.100.20";
        type Answer = { status: number; retryAfter: number | null; body: { error?: string; code?: string; retryAfterSeconds?: number; ok?: boolean } };
        let POST: (request: Request) => Promise<Response>;

        /** `ip`: the address of the connection, as `server.js` writes it onto the request (null: no stamp). */
        async function ask(email: string, ip: string | null = HOME, extraHeaders: Record<string, string> = {}): Promise<Answer> {
            const payload = JSON.stringify({ email });
            const res = await POST(new Request("http://localhost:3000/api/email-signin/request", {
                method:  "POST",
                headers: {
                    "Content-Type":    "application/json",
                    "Content-Length":  String(Buffer.byteLength(payload)),
                    ...(ip === null ? {} : { "x-movienest-peer-address": ip }),
                    ...extraHeaders,
                },
                body: payload,
            }));
            const header = res.headers.get("Retry-After");
            return { status: res.status, retryAfter: header === null ? null : Number(header), body: await res.json() };
        }
        const counter = (scope: string, id: string) => stored(keyOf(scope, id));
        const IP_SCOPE = "email-signin:request:ip", ADDRESS_SCOPE = "email-signin:request:email";
        const sent = () => vi.mocked(requestEmailSignIn).mock.calls.length;

        beforeEach(async () => {
            await raw.$executeRaw`DELETE FROM "RateLimitCounter"`;
            vi.mocked(requestEmailSignIn).mockReset();
            vi.mocked(requestEmailSignIn).mockResolvedValue({ ok: true });
            shared.trust = { trust: "none" };
            (await import("@/lib/client-ip")).resetClientIpForTests();
            ({ POST } = await import("@/app/api/email-signin/request/route"));
        });

        it("five emails for an address; the sixth is refused with what is left of the hour - header and body agree", async () => {
            for (let i = 0; i < 5; i++) expect((await ask("user@example.com")).status).toBe(200);

            const sixth = await ask("user@example.com");

            expect(sixth.status).toBe(429);
            expect(sixth.body.code).toBe("too_many_emails");
            expect(sixth.retryAfter).toBeGreaterThan(3590);
            expect(sixth.retryAfter).toBeLessThanOrEqual(3600);
            expect(sixth.body.retryAfterSeconds).toBe(sixth.retryAfter);
            expect(sixth.body.error).toBe("Too many sign-in emails were requested. You can request another one in 60 minutes.");
            expect(sent()).toBe(5);
        });

        it("the time named is true: a second before it the request is refused, at it the email is sent", async () => {
            for (let i = 0; i < 5; i++) await ask("user@example.com");
            // Fifty-nine minutes and fifty-eight seconds later, by the database's clock.
            await raw.$executeRaw`UPDATE "RateLimitCounter" SET "windowEndsAt" = "windowEndsAt" - interval '3598 seconds'`;

            const early = await ask("user@example.com");
            expect(early.status).toBe(429);
            expect(early.retryAfter).toBeLessThanOrEqual(2);
            expect(early.retryAfter).toBeGreaterThanOrEqual(1);

            await sleep(early.retryAfter! * 1000 + 50);
            expect((await ask("user@example.com")).status).toBe(200);
            expect(sent()).toBe(6);
        });

        it("refused by the per-IP limit: the address it names is NOT used up - its counter is never created", async () => {
            for (let i = 0; i < 10; i++) expect((await ask(`someone${i}@example.com`)).status).toBe(200);

            for (let i = 0; i < 3; i++) expect((await ask("victim@example.com")).status).toBe(429);

            expect(await counter(ADDRESS_SCOPE, "victim@example.com")).toBeNull();
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(10);        // refused requests did not count either
            // From somewhere else the address still has all five.
            for (let i = 0; i < 5; i++) expect((await ask("victim@example.com", OTHER)).status).toBe(200);
            expect((await ask("victim@example.com", OTHER)).status).toBe(429);
        });

        it("the one exception, on purpose: a request refused by the per-ADDRESS limit still counts for the network address", async () => {
            for (let i = 0; i < 5; i++) expect((await ask("user@example.com")).status).toBe(200);
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(5);

            // Five more for the same, closed address: each refused, each counted for the IP.
            for (let i = 0; i < 5; i++) expect((await ask("user@example.com")).status).toBe(429);

            expect((await counter(ADDRESS_SCOPE, "user@example.com"))!.count).toBe(5);    // unchanged
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(10);
            // So the network address is closed now - also for an address it never asked for.
            expect((await ask("fresh@example.com")).status).toBe(429);
            expect(await counter(ADDRESS_SCOPE, "fresh@example.com")).toBeNull();
            expect(sent()).toBe(5);
        });

        it("closed by both limits: the later of the two times is named", async () => {
            for (let i = 0; i < 5; i++) await ask("user@example.com", OTHER);              // the address: closed for an hour
            for (let i = 0; i < 10; i++) await ask(`someone${i}@example.com`);            // the network address: closed too
            // The network address opens in ten minutes, the address in fifty.
            await raw.$executeRaw`UPDATE "RateLimitCounter" SET "windowEndsAt" = clock_timestamp() + interval '10 minutes' WHERE "scope" = ${IP_SCOPE}`;
            await raw.$executeRaw`UPDATE "RateLimitCounter" SET "windowEndsAt" = clock_timestamp() + interval '50 minutes' WHERE "scope" = ${ADDRESS_SCOPE}`;

            const refusal = await ask("user@example.com");

            expect(refusal.status).toBe(429);
            expect(refusal.retryAfter).toBeGreaterThan(49 * 60);
            expect(refusal.retryAfter).toBeLessThanOrEqual(50 * 60);
        });

        it("the store fails between the two limits: 503, nothing is sent, the network address stays counted, the address is untouched", async () => {
            let statements = 0;
            shared.client = {
                // The first statement (the per-IP limit) goes through, the second fails.
                $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) =>
                    ++statements === 1
                        ? (raw.$queryRaw as any)(strings, ...values)
                        : Promise.reject(Object.assign(new Error("Can't reach database server at `127.0.0.1:55439`"), { name: "PrismaClientInitializationError", code: "P1001" })),
                $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => (raw.$executeRaw as any)(strings, ...values),
            };
            resetRateLimitForTests();

            const answer = await ask("user@example.com");

            expect(answer.status).toBe(503);
            expect(answer.retryAfter).toBeNull();
            expect(answer.body).toEqual({
                error: "Sign-in by email is temporarily unavailable. Please try again later.",
                code:  "sign_in_unavailable",
            });
            expect(sent()).toBe(0);
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(1);
            expect(await counter(ADDRESS_SCOPE, "user@example.com")).toBeNull();
        });

        it("the database is gone: 503 for every request, nothing is sent - and when it is back, the limits are where they were", async () => {
            for (let i = 0; i < 4; i++) expect((await ask("user@example.com")).status).toBe(200);

            await withStoppedDatabase(async (stopped) => {
                shared.client = stopped;
                resetRateLimitForTests();
                for (let i = 0; i < 3; i++) {
                    const answer = await ask("user@example.com");
                    expect(answer.status).toBe(503);
                    expect(answer.body.code).toBe("sign_in_unavailable");
                }
            });
            expect(sent()).toBe(4);

            shared.client = raw;
            resetRateLimitForTests();                                                     // "the process restarted" as well
            expect((await ask("user@example.com")).status).toBe(200);                     // the fifth
            expect((await ask("user@example.com")).status).toBe(429);                     // the outage bought nothing
            expect(sent()).toBe(5);
        });

        it("a copy of the app started later (a second instance, or the same one after a restart) refuses what the first one filled", async () => {
            for (let i = 0; i < 5; i++) expect((await ask("user@example.com")).status).toBe(200);

            vi.resetModules();
            const laterCopy = await import("@/app/api/email-signin/request/route");
            (await import("@/lib/rate-limit")).resetRateLimitForTests();
            (await import("@/lib/client-ip")).resetClientIpForTests();
            POST = laterCopy.POST;

            const refusal = await ask("user@example.com");
            expect(refusal.status).toBe(429);
            expect(refusal.retryAfter).toBeGreaterThan(3580);
        });

        // ── whose address is counted ────────────────────────
        //
        // The same route, the counters in PostgreSQL: nothing a client sends
        // decides which counter is used, and a request without a trustworthy
        // address makes no row at all.

        const ipRows = async () => Number((await raw.$queryRaw<Array<{ n: number }>>`
            SELECT CAST(count(*) AS int) AS n FROM "RateLimitCounter" WHERE "scope" = ${IP_SCOPE}`)[0].n);
        const forged = (n: number) => ({
            "x-forwarded-for":       `198.51.100.${n}, 198.51.100.${n + 100}`,
            "x-real-ip":             `198.51.100.${n}`,
            "forwarded":             `for=198.51.100.${n}`,
            "cf-connecting-ip":      `198.51.100.${n}`,
            "x-movienest-client-ip": `198.51.100.${n}`,
        });

        it("eleven requests naming eleven other addresses: one counter - the connection's - and the eleventh is refused", async () => {
            const statuses: number[] = [];
            for (let i = 0; i < 11; i++) statuses.push((await ask(`forger${i}@example.com`, HOME, forged(i + 1))).status);

            expect(statuses).toEqual([...Array(10).fill(200), 429]);
            expect(await ipRows()).toBe(1);
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(10);
            for (let i = 1; i <= 11; i++) expect(await counter(IP_SCOPE, `198.51.100.${i}`)).toBeNull();
        });

        it("thirty at the same moment with forged addresses: exactly ten pass, still one counter", async () => {
            const statuses = await Promise.all(Array.from({ length: 30 }, (_unused, i) =>
                ask(`burst${i}@example.com`, HOME, forged(i + 1)).then((answer) => answer.status)));

            expect(statuses.filter((status) => status === 200)).toHaveLength(10);
            expect(statuses.filter((status) => status === 429)).toHaveLength(20);
            expect(await ipRows()).toBe(1);
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(10);
        });

        it("naming somebody else's address makes no counter for them and takes nothing from their limit", async () => {
            for (let i = 0; i < 12; i++) await ask(`blame${i}@example.com`, HOME, { "x-forwarded-for": OTHER, "x-real-ip": OTHER, "x-movienest-client-ip": OTHER });

            expect(await counter(IP_SCOPE, OTHER)).toBeNull();
            for (let i = 0; i < 10; i++) expect((await ask(`fine${i}@example.com`, OTHER)).status).toBe(200);
            expect((await ask("fine-eleven@example.com", OTHER)).status).toBe(429);
        });

        it("IPv6: ten addresses of one /64 share one counter; the neighbouring /64 has its own", async () => {
            for (let i = 0; i < 10; i++) {
                expect((await ask(`v6-${i}@example.com`, `2001:db8:1:2:${(i + 1).toString(16)}::${(i * 7 + 1).toString(16)}`)).status).toBe(200);
            }

            expect((await ask("v6-eleven@example.com", "2001:DB8:1:2:FFFF::1")).status).toBe(429);
            expect(await ipRows()).toBe(1);
            expect((await counter(IP_SCOPE, "2001:db8:1:2::/64"))!.count).toBe(10);
            expect((await ask("v6-neighbour@example.com", "2001:db8:1:3::1")).status).toBe(200);
            expect(await ipRows()).toBe(2);
        });

        it("an IPv4 address written as IPv6 uses the IPv4 address's counter", async () => {
            for (let i = 0; i < 6; i++) await ask(`mapped${i}@example.com`, i % 2 ? "::ffff:203.0.113.7" : HOME);

            expect(await ipRows()).toBe(1);
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(6);
        });

        it("no trustworthy address: 503 every time - and not one row is written", async () => {
            const tries: Array<[string | null, Record<string, string>]> = [
                [null, forged(1)], ["", forged(2)], ["unknown", forged(3)], ["203.0.113.7, 198.51.100.1", {}], ["203.0.113.7:443", {}], ["x".repeat(3000), {}],
            ];
            for (let round = 0; round < 5; round++) {
                for (const [stamp, headers] of tries) {
                    const answer = await ask("user@example.com", stamp, headers);
                    expect(answer.status).toBe(503);
                    expect(answer.body.code).toBe("sign_in_unavailable");
                }
            }

            expect(await rowsInTable()).toBe(0);
            expect(sent()).toBe(0);
        });

        it("a trusted proxy: only a connection FROM it has its header read - a caller that goes round it is counted by its own address", async () => {
            shared.trust = { trust: "proxy-address", proxies: ["10.0.0.5"], header: "x-real-ip" };
            (await import("@/lib/client-ip")).resetClientIpForTests();

            // Through the proxy: two clients, two counters.
            for (let i = 0; i < 3; i++) await ask(`a${i}@example.com`, "10.0.0.5", { "x-real-ip": HOME });
            for (let i = 0; i < 2; i++) await ask(`b${i}@example.com`, "10.0.0.5", { "x-real-ip": OTHER });
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(3);
            expect((await counter(IP_SCOPE, OTHER))!.count).toBe(2);

            // Round the proxy, claiming to be HOME: counted as the connection it really is.
            for (let i = 0; i < 4; i++) await ask(`direct${i}@example.com`, "192.0.2.77", { "x-real-ip": HOME, ...forged(9) });
            expect((await counter(IP_SCOPE, "192.0.2.77"))!.count).toBe(4);
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(3);                       // untouched

            // The proxy itself without the header: no address, no row.
            const rowsBefore = await rowsInTable();
            expect((await ask("silent@example.com", "10.0.0.5")).status).toBe(503);
            expect((await ask("silent@example.com", "10.0.0.5", { "x-real-ip": "198.51.100.1, 203.0.113.7" })).status).toBe(503);
            expect(await rowsInTable()).toBe(rowsBefore);
        });

        it("an entry point with a secret: without the right secret there is no address - with it, the entry point's header counts", async () => {
            shared.trust = { trust: "entry-secret", secrets: [shared.ENTRY_SECRET] };
            (await import("@/lib/client-ip")).resetClientIpForTests();
            const entry = (address: string, secret = shared.ENTRY_SECRET) => ({ "x-movienest-client-ip": address, "x-movienest-entry-secret": secret });

            for (let i = 0; i < 3; i++) expect((await ask(`in${i}@example.com`, null, entry(HOME))).status).toBe(200);
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(3);

            // An internal caller, or one that goes round the entry point: it can
            // name any address, but not the secret.
            const rowsBefore = await rowsInTable();
            const without = await ask("round@example.com", "10.0.0.9", { "x-movienest-client-ip": HOME });
            const guessed = await ask("round@example.com", "10.0.0.9", entry(HOME, "a-guess-at-the-secret-0123456789-0123456789"));
            const twice   = await ask("round@example.com", "10.0.0.9", { "x-movienest-client-ip": HOME, "x-movienest-entry-secret": `${shared.ENTRY_SECRET}, ${shared.ENTRY_SECRET}` });
            expect([without.status, guessed.status, twice.status]).toEqual([503, 503, 503]);
            expect(await rowsInTable()).toBe(rowsBefore);
            expect(await counter(IP_SCOPE, "10.0.0.9")).toBeNull();                       // the connection's address is no substitute
            expect((await counter(IP_SCOPE, HOME))!.count).toBe(3);

            // The right secret but a client that slipped a second address in: refused as well.
            expect((await ask("two@example.com", null, entry(`${OTHER}, ${HOME}`))).status).toBe(503);
            expect(sent()).toBe(3);
        });

        // ── one mailbox under many names ────────────────────
        //
        // The limit per address counts `name+tag@` under `name@` for the
        // providers that deliver both to one mailbox: one row, whichever
        // spelling is asked for, whichever network address asks.

        const addressRows = async () => Number((await raw.$queryRaw<Array<{ n: number }>>`
            SELECT CAST(count(*) AS int) AS n FROM "RateLimitCounter" WHERE "scope" = ${ADDRESS_SCOPE}`)[0].n);

        it("ten spellings of one Proton mailbox from five network addresses: ONE counter, five emails, then refused", async () => {
            const statuses: number[] = [];
            for (let i = 0; i < 10; i++) statuses.push((await ask(`victim+${i}@proton.me`, `203.0.113.${20 + (i % 5)}`)).status);

            expect(statuses).toEqual([...Array(5).fill(200), ...Array(5).fill(429)]);
            expect(await addressRows()).toBe(1);
            expect((await counter(ADDRESS_SCOPE, "victim@proton.me"))!.count).toBe(5);
            for (let i = 0; i < 10; i++) expect(await counter(ADDRESS_SCOPE, `victim+${i}@proton.me`)).toBeNull();
            expect(sent()).toBe(5);
        });

        it("thirty at the same moment for thirty spellings of one mailbox: exactly five pass", async () => {
            const statuses = await Promise.all(Array.from({ length: 30 }, (_unused, i) =>
                ask(`burst+${i}@fastmail.com`, `203.0.113.${40 + (i % 10)}`).then((answer) => answer.status)));

            expect(statuses.filter((status) => status === 200)).toHaveLength(5);
            expect(statuses.filter((status) => status === 429)).toHaveLength(25);
            expect(await addressRows()).toBe(1);
            expect((await counter(ADDRESS_SCOPE, "burst@fastmail.com"))!.count).toBe(5);
        });

        it("where no rule of the provider is known every spelling keeps a counter of its own", async () => {
            for (let i = 0; i < 4; i++) expect((await ask(`person+${i}@outlook.com`)).status).toBe(200);

            expect(await addressRows()).toBe(4);
            expect((await counter(ADDRESS_SCOPE, "person+0@outlook.com"))!.count).toBe(1);
            expect(await counter(ADDRESS_SCOPE, "person@outlook.com")).toBeNull();
        });

        it("the email is asked for with the address as it was typed - only the counter uses the folded form", async () => {
            await ask("Victim+Shop@proton.me");

            expect(vi.mocked(requestEmailSignIn).mock.calls[0][0]).toBe("Victim+Shop@proton.me");
            expect((await counter(ADDRESS_SCOPE, "victim@proton.me"))!.count).toBe(1);
        });
    });

    // ── a send that fails, and the limit of the address ─────
    //
    // Nothing is replaced here but the mail server: the limiter counts in
    // PostgreSQL, the code is issued into the database, the mail library is
    // the real one - and talks to a few lines of SMTP on a local port.
    // Nothing is sent anywhere.

    describe("a send that fails, and the limit of the address", () => {
        const HOME = "203.0.113.7", OTHER = "198.51.100.20";
        const IP_SCOPE = "email-signin:request:ip", BOX_SCOPE = "email-signin:request:email";
        const FAILED = { error: "We couldn't send the email. Please try again in a few minutes." };
        const ENV = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "FROM_EMAIL", "NEXTAUTH_SECRET"];
        const savedEnv: Record<string, string | undefined> = {};
        let POST: (request: Request) => Promise<Response>;
        // The copies the route itself uses. An earlier test of this file
        // loads the app a second time ("a copy started later"), so what was
        // imported at the top of the file is no longer what a route runs.
        let actual: typeof import("@/lib/auth/email-signin");
        let mailer: typeof import("@/lib/mailer");
        let quiet: ReturnType<typeof vi.spyOn>;

        async function ask(email: string, ip: string = HOME): Promise<{ status: number; body: Record<string, unknown> }> {
            const payload = JSON.stringify({ email });
            const res = await POST(new Request("http://localhost:3000/api/email-signin/request", {
                method:  "POST",
                headers: {
                    "Content-Type":             "application/json",
                    "Content-Length":           String(Buffer.byteLength(payload)),
                    "x-movienest-peer-address": ip,
                },
                body: payload,
            }));
            return { status: res.status, body: await res.json() };
        }
        const boxKey   = (email: string) => keyOf(BOX_SCOPE, emailLimitKey(email));
        const boxCount = async (email: string) => (await stored(boxKey(email)))?.count ?? null;
        const ipCount  = async (ip: string) => (await stored(keyOf(IP_SCOPE, ip)))?.count ?? null;
        /** The mail settings of the app point at this port - of THIS computer - from now on. */
        const mailAt = (port: number) => {
            // These tests talk to a mail server made for them and to nothing else.
            if (process.env.SMTP_HOST !== "127.0.0.1") throw new Error("the mail settings of the test do not point at this computer");
            process.env.SMTP_PORT = String(port);
        };
        const statusesOf = async (n: number, email: string, ip: string) => {
            const statuses: number[] = [];
            for (let i = 0; i < n; i++) statuses.push((await ask(email, ip)).status);
            return statuses;
        };

        beforeEach(async () => {
            await raw.$executeRaw`DELETE FROM "RateLimitCounter"`;
            await raw.$executeRaw`DELETE FROM "EmailSignIn"`;
            shared.trust = { trust: "none" };
            (await import("@/lib/client-ip")).resetClientIpForTests();
            ({ POST } = await import("@/app/api/email-signin/request/route"));
            actual = await vi.importActual<typeof import("@/lib/auth/email-signin")>("@/lib/auth/email-signin");
            mailer = await import("@/lib/mailer");
            vi.mocked(requestEmailSignIn).mockReset();
            vi.mocked(requestEmailSignIn).mockImplementation(actual.requestEmailSignIn);
            for (const name of ENV) savedEnv[name] = process.env[name];
            process.env.SMTP_HOST       = "127.0.0.1";
            process.env.SMTP_USER       = "smtp-user-of-the-test";
            process.env.SMTP_PASS       = "smtp-password-of-the-test";
            process.env.FROM_EMAIL      = "noreply@sender-test.example";
            process.env.NEXTAUTH_SECRET = "a-server-secret-for-the-postgres-tests-0123456789";
            mailer.configureMailerForTests({ connection: 400, greeting: 400, socket: 500, dns: 400, deadline: 2500 });
            // The mail server of these tests speaks no TLS: the one exception lib/mailer.ts
            // has, for a test and a literal address of this computer.
            mailer.allowPlaintextToLoopbackForTests();
            quiet = vi.spyOn(console, "log").mockImplementation(() => {});
        });

        afterEach(async () => {
            quiet.mockRestore();
            mailer.resetMailerForTests();
            await stopAllSmtp();
            for (const name of ENV) {
                if (savedEnv[name] === undefined) delete process.env[name];
                else process.env[name] = savedEnv[name];
            }
            shared.client = raw;
            await raw.$executeRaw`DELETE FROM "EmailSignIn"`;
        });

        it("the limits of a send set here are the ones the route's own copy of the mail module uses", async () => {
            const stub = await startSmtp({ greet: false });
            mailAt(stub.port);

            const t0 = Date.now();
            const answer = await ask("person@example.com");

            expect(answer.status).toBe(502);
            expect(Date.now() - t0).toBeLessThan(3000);                        // the 400 ms of this file, not the real 10 s
        });

        it("the mail server takes the message: one email, one counted for the address, one for the network address", async () => {
            const stub = await startSmtp();
            mailAt(stub.port);

            const answer = await ask("person@example.com");

            expect(answer).toEqual({ status: 200, body: { ok: true } });
            expect(stub.messages).toHaveLength(1);
            expect(stub.messages[0]).toContain("To: person@example.com");
            expect(await boxCount("person@example.com")).toBe(1);
            expect(await ipCount(HOME)).toBe(1);
        });

        it.each([
            ["nothing listens at the mail server's address",              null],
            ["the mail server accepts the connection and never greets",   { greet: false }],
            ["the mail server refuses EHLO and ends the session",         { ehlo: "421 4.3.2 Service not available" }],
            ["the switch to TLS is refused",                              { startTls: "454 4.7.0 TLS not available" }],
            ["the mail server does not accept OUR sign-in",               { auth: "535 5.7.8 Username and Password not accepted" }],
            ["...also when it takes the envelope in one packet",          { auth: "535 5.7.8 Username and Password not accepted", pipelining: true }],
        ] as Array<[string, SmtpScript | null]>)("GIVEN BACK - %s: seven requests in a row get the same 502, the address is not closed, the network address has counted all seven - and then the limit is whole", async (_what, script) => {
            const broken = script === null ? null : await startSmtp(script);
            mailAt(broken ? broken.port : await closedPort());

            const answers = [];
            for (let i = 0; i < 7; i++) answers.push(await ask("person@example.com", HOME));

            expect(answers.map((answer) => answer.status)).toEqual(Array(7).fill(502));
            for (const answer of answers) expect(answer.body).toEqual(FAILED);
            expect(await boxCount("person@example.com")).toBe(0);
            expect(await ipCount(HOME)).toBe(7);                               // never given back
            if (broken) {
                // The server's side of the wire: it was never told a sender or a recipient.
                expect(broken.commands).not.toContain("MAIL");
                expect(broken.commands).not.toContain("RCPT");
                expect(broken.connections).toBe(7);                            // one try per request, no more
            }

            // The mail server works again: five emails, the sixth is refused.
            const working = await startSmtp();
            mailAt(working.port);
            expect(await statusesOf(6, "person@example.com", OTHER)).toEqual([200, 200, 200, 200, 200, 429]);
            expect(working.messages).toHaveLength(5);
            expect(await boxCount("person@example.com")).toBe(5);
        });

        it.each([
            ["the mail server refuses in its greeting (the owner's decision)",  { greet: "421 4.7.0 Try again later" },                        false],
            ["the connection breaks while the session is set up",               { ehlo: "drop" },                                              false],
            ["the mail server goes silent while we sign in to it",              { auth: "silence" },                                           false],
            ["the sender is refused",                                           { mailFrom: "550 5.4.5 Daily user sending limit exceeded" },   true],
            ["the sender is refused - envelope in one packet",                  { mailFrom: "550 5.4.5 Daily user sending limit exceeded", pipelining: true }, true],
            ["the recipient is refused",                                        { rcpt: "550 5.1.1 <person@example.com>: User unknown" },      true],
            ["the recipient is refused - envelope in one packet",               { rcpt: "550 5.1.1 <person@example.com>: User unknown", pipelining: true }, true],
            ["the DATA command is refused",                                     { data: "554 5.7.1 Not now" },                                 true],
            ["the message is transmitted and refused",                          { final: "554 5.7.1 Message refused as spam" },                true],
            ["the message is transmitted and the server says nothing more",     { final: "silence" },                                          true],
            ["the message is transmitted and the connection breaks",            { final: "drop" },                                             true],
        ] as Array<[string, SmtpScript, boolean]>)("NOT given back - %s: five requests use the address up, the sixth is refused before anything is tried", async (_what, script, envelopeOnTheWire) => {
            const stub = await startSmtp(script);
            mailAt(stub.port);

            const answers = [];
            for (let i = 0; i < 6; i++) answers.push(await ask("person@example.com", HOME));

            expect(answers.map((answer) => answer.status)).toEqual([502, 502, 502, 502, 502, 429]);
            // The same words as for a failure that IS given back: the answer does not tell them apart.
            for (const answer of answers.slice(0, 5)) expect(answer.body).toEqual(FAILED);
            expect(await boxCount("person@example.com")).toBe(5);
            expect(await ipCount(HOME)).toBe(6);
            expect(stub.connections).toBe(5);                                  // the sixth never reached the mail server
            expect(stub.commands.includes("MAIL")).toBe(envelopeOnTheWire);
        });

        it("the whole send runs out of time: NOT given back - running out of time is not on the agreed list", async () => {
            const stub = await startSmtp({ delayMs: 250 });
            mailAt(stub.port);
            mailer.configureMailerForTests({ connection: 2000, greeting: 2000, socket: 2000, dns: 2000, deadline: 600 });

            const answer = await ask("person@example.com");

            expect(answer).toEqual({ status: 502, body: FAILED });
            expect(await boxCount("person@example.com")).toBe(1);
        });

        it("eight at the same moment for one address while the mail server is down: five are tried, three find the address full meanwhile - and every tried one gets its place back", async () => {
            const stub = await startSmtp({ greet: false });
            mailAt(stub.port);

            const answers = await Promise.all(Array.from({ length: 8 }, (_unused, i) => ask("person@example.com", `203.0.113.${50 + i}`)));

            const statuses = answers.map((answer) => answer.status);
            expect(statuses.filter((status) => status === 502)).toHaveLength(5);
            // A place is held while its send is on the way - a request
            // that arrives then is refused, it is not let through unchecked.
            expect(statuses.filter((status) => status === 429)).toHaveLength(3);
            expect(stub.connections).toBe(5);
            expect(await boxCount("person@example.com")).toBe(0);
            for (let i = 0; i < 8; i++) expect(await ipCount(`203.0.113.${50 + i}`)).toBe(1);
        });

        it("thirty at the same moment for six addresses, the mail server down: every address ends at zero, none above five at any moment", async () => {
            const stub = await startSmtp({ greet: false });
            mailAt(stub.port);
            await raw.$executeRawUnsafe(
                `ALTER TABLE "RateLimitCounter" ADD CONSTRAINT "test_counter_bounds" CHECK ("scope" <> '${BOX_SCOPE}' OR "count" BETWEEN 0 AND 5)`,
            );
            try {
                const answers = await Promise.all(Array.from({ length: 30 }, (_unused, i) =>
                    ask(`person${i % 6}@example.com`, `203.0.113.${60 + i}`)));

                expect(answers.map((answer) => answer.status).sort()).toEqual(Array(30).fill(502));
                for (let i = 0; i < 6; i++) expect(await boxCount(`person${i}@example.com`)).toBe(0);
            } finally {
                await raw.$executeRawUnsafe(`ALTER TABLE "RateLimitCounter" DROP CONSTRAINT IF EXISTS "test_counter_bounds"`);
            }
        });

        it("the mail server fails, recovers, and fails in other ways: the counter is exactly the sends it took or may have taken", async () => {
            const stub = await startSmtp({ auth: "535 5.7.8 Username and Password not accepted" });
            mailAt(stub.port);
            const statuses: number[] = [];
            const next = async (ip: string) => { statuses.push((await ask("person@example.com", ip)).status); };

            await next(HOME); await next(HOME); await next(HOME);              // before the envelope: given back
            expect(await boxCount("person@example.com")).toBe(0);
            stub.script({});
            await next(HOME); await next(HOME);                                // taken
            stub.script({ final: "silence" });
            await next(HOME);                                                  // not known
            stub.script({ rcpt: "550 5.1.1 <person@example.com>: User unknown" });
            await next(HOME);                                                  // the recipient refused
            stub.script({ greet: false });
            await next(OTHER);                                                 // before the envelope again: given back
            expect(await boxCount("person@example.com")).toBe(4);
            stub.script({});
            await next(OTHER);                                                 // the fifth
            await next(OTHER);                                                 // refused

            expect(statuses).toEqual([502, 502, 502, 200, 200, 502, 502, 502, 200, 429]);
            expect(await boxCount("person@example.com")).toBe(5);
            expect(stub.messages).toHaveLength(4);                             // three taken, one whose answer never came
            expect(await ipCount(HOME)).toBe(7);
            expect(await ipCount(OTHER)).toBe(3);
        });

        it("the hour of the address ends while a send hangs, and somebody opens the next hour: the late give-back changes nothing in it", async () => {
            const hangs = await startSmtp({ greet: false });
            mailAt(hangs.port);
            mailer.configureMailerForTests({ connection: 2000, greeting: 1200, socket: 2000, dns: 2000, deadline: 5000 });

            const hanging = ask("person@example.com", HOME);                   // counted; its send waits for a greeting
            await sleep(300);
            expect(await boxCount("person@example.com")).toBe(1);
            // The window ends (its end moved into the past - time is the database's) ...
            await raw.$executeRaw`UPDATE "RateLimitCounter" SET "windowEndsAt" = clock_timestamp() - interval '1 second' WHERE "keyHash" = ${boxKey("person@example.com").hash}`;
            // ... and another request opens the next one.
            const works = await startSmtp();
            mailAt(works.port);
            expect((await ask("person@example.com", OTHER)).status).toBe(200);
            const opened = await stored(boxKey("person@example.com"));

            expect((await hanging).status).toBe(502);

            const after = await stored(boxKey("person@example.com"));
            expect(opened!.count).toBe(1);
            expect(after!.count).toBe(1);                                      // not zero: that request was taken
            expect(after!.version).toBe(opened!.version);                      // the row was not even rewritten
        });

        it("the give-back itself fails (the limiter's database stops answering between the send and the give-back): the same 502, nothing thrown - the request stays counted", async () => {
            mailAt(await closedPort());
            const down = () => Promise.reject(Object.assign(new Error("Can't reach database server at `db.internal.example:5432`"), {
                name: "PrismaClientInitializationError",
                code: "P1001",
            }));
            let refused = 0;
            shared.client = new Proxy(raw, {
                get(target, property) {
                    if (property === "$executeRaw") {
                        return (strings: TemplateStringsArray, ...values: unknown[]) => {
                            if (!strings.join("?").includes('"count" - 1')) return (target.$executeRaw as any)(strings, ...values);
                            refused++;
                            return down();
                        };
                    }
                    const value = (target as any)[property];
                    return typeof value === "function" ? value.bind(target) : value;
                },
            });

            const first  = await ask("person@example.com", HOME);
            const second = await ask("person@example.com", HOME);

            expect(first).toEqual({ status: 502, body: FAILED });
            expect(second).toEqual({ status: 502, body: FAILED });
            expect(refused).toBe(2);                                           // asked once per request - never again
            expect(await boxCount("person@example.com")).toBe(2);              // counted: stricter, never looser
            expect(await ipCount(HOME)).toBe(2);
        });

        it("the address is locked after too many wrong codes, or the code cannot be issued: these are not failed sends - nothing is given back", async () => {
            mailAt(await closedPort());
            vi.mocked(requestEmailSignIn).mockResolvedValueOnce({ ok: false, reason: "locked", retryAt: new Date(Date.now() + 20 * MIN) });
            vi.mocked(requestEmailSignIn).mockRejectedValueOnce(new Error("the database of the codes is down"));

            const locked = await ask("person@example.com", HOME);
            const broken = await ask("person@example.com", HOME);

            expect(locked.status).toBe(429);
            expect(broken.status).toBe(500);
            expect(await boxCount("person@example.com")).toBe(2);
        });

        it("an address with an account and one without: the same answer and the same counters after a failed send - and no address in what was logged", async () => {
            const withAccount = `account-${Date.now().toString(36)}@${TEST_USER_EMAIL_DOMAIN}`;
            const without     = `nobody-${Date.now().toString(36)}@${TEST_USER_EMAIL_DOMAIN}`;
            await raw.user.create({ data: { email: withAccount, emailNormalized: withAccount } });
            try {
                mailAt(await closedPort());
                const early = [await ask(withAccount, HOME), await ask(without, OTHER)];
                const refuses = await startSmtp({ rcpt: "550 5.1.1 User unknown" });
                mailAt(refuses.port);
                const late = [await ask(withAccount, HOME), await ask(without, OTHER)];

                expect(early[0]).toEqual(early[1]);
                expect(late[0]).toEqual(late[1]);
                expect(early[0]).toEqual(late[0]);                             // given back or not: the same words
                expect([await boxCount(withAccount), await boxCount(without)]).toEqual([1, 1]);

                const said = logged(errors).join("\n");
                expect(said).toContain("[email-signin] Failed to send the sign-in email: ESOCKET ECONNREFUSED at CONN (not accepted by the mail server)");
                expect(said).toContain("[email-signin] Failed to send the sign-in email: EENVELOPE 550 at RCPT TO (not accepted by the mail server)");
                expect(said).not.toContain(TEST_USER_EMAIL_DOMAIN);
                expect(said).not.toContain("User unknown");
            } finally {
                await raw.user.deleteMany({ where: { email: withAccount } });
            }
        });

        // ── the confirmation email of an account deletion ────────────────────

        describe("POST /api/account/delete/request", () => {
            const USER_SCOPE = "delete-request:user", MAILBOX_SCOPE = "delete-request:email";
            let DELETE_REQUEST: (request: NextRequest) => Promise<Response>;

            /** A signed-in account whose row is not in the database: the route is handed it by a stand-in. */
            function signedIn(id: string, email: string) {
                vi.mocked(getServerSession).mockResolvedValue({ user: { id, email } } as any);
                shared.client = new Proxy(raw, {
                    get(target, property) {
                        if (property === "user") return { findUnique: async () => ({ email }) };
                        const value = (target as any)[property];
                        return typeof value === "function" ? value.bind(target) : value;
                    },
                });
            }
            const request = async () => {
                const res = await DELETE_REQUEST(new NextRequest("http://localhost:3000/api/account/delete/request", { method: "POST" }));
                return res.status;
            };
            const count = async (scope: string, id: string) => (await stored(keyOf(scope, id)))?.count ?? null;

            beforeEach(async () => {
                ({ POST: DELETE_REQUEST } = await import("@/app/api/account/delete/request/route"));
            });

            it("the mail server is down: the mailbox gets every request back, the account none - its three an hour stand between it and a mail server asked without end", async () => {
                mailAt(await closedPort());
                signedIn("user-1", "person@proton.me");

                const statuses = [await request(), await request(), await request(), await request()];

                expect(statuses).toEqual([502, 502, 502, 429]);
                expect(await count(USER_SCOPE, "user-1")).toBe(3);
                expect(await count(MAILBOX_SCOPE, "person@proton.me")).toBe(0);

                // Another account of the same mailbox is not made to pay for those failures.
                const works = await startSmtp();
                mailAt(works.port);
                signedIn("user-2", "Person+Shop@proton.me");
                expect([await request(), await request(), await request(), await request()]).toEqual([200, 200, 200, 429]);
                expect(works.messages).toHaveLength(3);
                expect(await count(MAILBOX_SCOPE, "person@proton.me")).toBe(3);
                expect(await count(USER_SCOPE, "user-2")).toBe(3);
            });

            it.each([
                ["the recipient is refused",                           { rcpt: "550 5.1.1 User unknown" }],
                ["the sender is refused",                              { mailFrom: "550 5.4.5 Daily user sending limit exceeded" }],
                ["the mail server refuses in its greeting",            { greet: "421 4.7.0 Try again later" }],
                ["the message is transmitted and nothing comes back",  { final: "silence" }],
            ] as Array<[string, SmtpScript]>)("%s: NOT given back - the mailbox and the account have both counted", async (_what, script) => {
                const stub = await startSmtp(script);
                mailAt(stub.port);
                signedIn("user-3", "person@proton.me");

                expect([await request(), await request()]).toEqual([502, 502]);

                expect(await count(USER_SCOPE, "user-3")).toBe(2);
                expect(await count(MAILBOX_SCOPE, "person@proton.me")).toBe(2);
            });

            it("the mailbox's limit is full: an account that has asked nothing yet is refused, and that refusal costs the mailbox nothing more", async () => {
                const works = await startSmtp();
                mailAt(works.port);
                signedIn("user-4", "person@proton.me");
                await request(); await request(); await request();
                signedIn("user-5", "person+other@proton.me");

                expect(await request()).toBe(429);

                expect(await count(MAILBOX_SCOPE, "person@proton.me")).toBe(3);
                expect(works.messages).toHaveLength(3);
            });
        });
    });

    // ── nothing personal in the log ──────────────────────────────────────────

    describe("what was logged by all of the above", () => {
        it("no address of a caller, no email address, no key, no address or password of the database", () => {
            const said = everythingLogged.join("\n");
            const password = new URL(TEST_URL).password;

            expect(said).toContain("[rate-limit]");            // the outages above were reported
            for (const inside of ["203.0.113.7", "198.51.100.", "10.0.0.", "192.0.2.77", "2001:db8", "example.com", "victim", shared.SECRET, shared.ENTRY_SECRET, "a-guess-at-the-secret", new URL(TEST_URL).port, "127.0.0.1"]) {
                expect(said).not.toContain(inside);
            }
            if (password) expect(said).not.toContain(password);
        });
    });
});
