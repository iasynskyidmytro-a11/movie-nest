import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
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
 * The session registry against a REAL PostgreSQL: the migration, the
 * cascade, concurrent requests, and what happens when the database stops
 * answering - first the module on its own, then the session management
 * API on top of it (real route handlers, tokens made with NextAuth's own
 * encoder).
 *
 * Runs only when TEST_DATABASE_URL names a throwaway database, and only
 * after `lib/test-database-guard.ts` has accepted both the connection string
 * and the database behind it (see that file: this computer, a server other
 * than the app's, a marker a person put there, no foreign data). Without the
 * variable every test here is skipped. How to set one up:
 * `docs/agent-operations/TESTING_STRATEGY.md`.
 *
 * What this file does to that database, and nothing more:
 *   - `prisma migrate deploy` (pending migrations only; never a reset);
 *   - creates users in the test mail domain and sessions for them, and
 *     deletes only those users (their sessions go with them);
 *   - takes short table locks on "UserSession" to imitate a database that
 *     has stopped answering.
 *
 * The app's own database client is never created here: the registry module
 * gets the client below instead.
 */

const TEST_URL = (process.env.TEST_DATABASE_URL ?? "").trim();
const enabled = TEST_URL !== "";

const holder = vi.hoisted(() => ({ current: null as any }));
vi.mock("@/lib/prisma", () => ({
    prisma: new Proxy({}, { get: (_target, property) => holder.current[property] }),
}));

import {
    createSession,
    checkSession,
    revokeSession,
    revokeAllSessions,
    listActiveSessions,
    countActiveSessions,
    cleanupExpiredSessions,
    SessionStoreUnavailableError,
    SESSION_STORE_TIMEOUT_MS,
} from "@/lib/auth/sessions";
import { NextRequest } from "next/server";
import { encode } from "next-auth/jwt";
import * as sessionsRoute from "@/app/api/account/sessions/route";
import { DELETE as sessionDelete } from "@/app/api/account/sessions/[id]/route";
import { DELETE as currentDelete } from "@/app/api/account/sessions/current/route";

const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;
const NOW = new Date("2026-12-01T12:00:00.000Z");
const at  = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const UA  = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SLOW = { timeout: 30_000 };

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

describe.skipIf(!enabled)("session registry on PostgreSQL (TEST_DATABASE_URL)", () => {
    let database = "";
    let raw: PrismaClient;          // the test's own hands: setup, inspection
    let locker: PrismaClient;       // holds table locks
    let rowsChangedByUpdate = 0;    // rows the MODULE's updates really changed
    let migrate = { status: null as number | null, output: "" };
    let drift   = { status: null as number | null, output: "" };

    const testEmail = (label: string) => `${label}-${Math.random().toString(36).slice(2, 10)}@${TEST_USER_EMAIL_DOMAIN}`;
    const newUser = async (label: string) => {
        const email = testEmail(label);
        return raw.user.create({ data: { email, emailNormalized: email }, select: { id: true } });
    };
    const stored = (id: string) => raw.userSession.findUnique({ where: { id } });
    const setTimes = (id: string, data: { createdAt?: Date; expiresAt?: Date; lastActiveAt?: Date }) =>
        raw.userSession.update({ where: { id }, data });
    const removeTestUsers = () => raw.user.deleteMany({ where: { email: { endsWith: `@${TEST_USER_EMAIL_DOMAIN}` } } });

    async function eventually(condition: () => Promise<boolean>, ms = 8000): Promise<boolean> {
        const until = Date.now() + ms;
        while (Date.now() < until) {
            if (await condition()) return true;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return condition();
    }

    /**
     * Runs `body` while "UserSession" is locked by another connection.
     * ACCESS EXCLUSIVE blocks every statement on the table (a database that
     * answers nothing); EXCLUSIVE lets plain reads through and blocks
     * writes. Statements sent meanwhile wait, and are carried out when the
     * lock goes - exactly what a frozen database does when it thaws.
     */
    function whileLocked<T>(mode: "ACCESS EXCLUSIVE" | "EXCLUSIVE", body: (holderOfLock: any) => Promise<T>): Promise<T> {
        return locker.$transaction(
            async (tx) => {
                await tx.$executeRawUnsafe(`LOCK TABLE "UserSession" IN ${mode} MODE`);
                return body(tx);
            },
            { timeout: 25_000, maxWait: 10_000 },
        );
    }

    /** Runs `body` with the registry pointed at an address where nothing listens. */
    async function withStoppedDatabase<T>(body: () => Promise<T>): Promise<T> {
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
        const working = holder.current;
        holder.current = stopped;
        try {
            return await body();
        } finally {
            holder.current = working;
            await stopped.$disconnect().catch(() => {});
        }
    }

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

        locker = new PrismaClient({ datasources: { db: { url: TEST_URL } }, log: [] });
        holder.current = raw.$extends({
            query: {
                userSession: {
                    async updateMany({ args, query }) {
                        const result = await query(args);
                        rowsChangedByUpdate += result.count;
                        return result;
                    },
                },
            },
        });

        await removeTestUsers();
    }, 180_000);

    afterAll(async () => {
        if (raw) {
            await removeTestUsers().catch(() => {});
            await raw.$disconnect();
        }
        if (locker) await locker.$disconnect();
    });

    beforeEach(() => {
        rowsChangedByUpdate = 0;
    });

    // ── the ground the rest stands on ────────────────────────────────────────

    describe("the test database", () => {
        it("is the one the connection string names, and the registry module talks to it", async () => {
            const [row] = await holder.current.$queryRawUnsafe(`SELECT current_database()::text AS name`);

            expect(row.name).toBe(database);
        });
    });

    describe("the migration", () => {
        it("all migrations apply to the database, and a second run finds nothing left to do", () => {
            expect(migrate.status).toBe(0);

            const again = prismaCli(["migrate", "deploy"]);
            expect(again.status).toBe(0);
            expect(again.output).toMatch(/No pending migrations to apply/);
        });

        it("what the migrations build is exactly what schema.prisma describes", () => {
            expect(drift.status, drift.output).toBe(0);
        });

        it("UserSession has the agreed columns, all required, and none that could hold a User-Agent or an address", async () => {
            const columns = await raw.$queryRawUnsafe<Array<{ column_name: string; data_type: string; is_nullable: string }>>(
                `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'UserSession' ORDER BY ordinal_position`,
            );

            expect(columns.map((c) => `${c.column_name} ${c.data_type} ${c.is_nullable}`)).toEqual([
                "id text NO",
                "userId text NO",
                "os text NO",
                "browser text NO",
                "createdAt timestamp without time zone NO",
                "expiresAt timestamp without time zone NO",
                "lastActiveAt timestamp without time zone NO",
            ]);
        });

        it("it belongs to a user and is deleted with them; lookups by owner and by end time are indexed", async () => {
            const foreignKeys = await raw.$queryRawUnsafe<Array<{ target: string; on_delete: string }>>(
                `SELECT confrelid::regclass::text AS target, confdeltype::text AS on_delete FROM pg_constraint WHERE conrelid = '"UserSession"'::regclass AND contype = 'f'`,
            );
            const indexes = await raw.$queryRawUnsafe<Array<{ indexname: string }>>(
                `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'UserSession' ORDER BY indexname`,
            );

            expect(foreignKeys).toEqual([{ target: '"User"', on_delete: "c" }]);
            expect(indexes.map((i) => i.indexname)).toEqual([
                "UserSession_expiresAt_idx",
                "UserSession_pkey",
                "UserSession_userId_idx",
            ]);
        });
    });

    // ── creating ─────────────────────────────────────────────────────────────

    describe("creating", () => {
        it("each sign-in is its own row with its own id; the row holds two short words about the device", async () => {
            const user = await newUser("create");

            const first  = await createSession(user.id, UA, NOW);
            const second = await createSession(user.id, UA, NOW);

            expect(first.id).not.toBe(second.id);
            expect(await raw.userSession.count({ where: { userId: user.id } })).toBe(2);
            expect(await stored(first.id)).toEqual({
                id:           first.id,
                userId:       user.id,
                os:           "Windows",
                browser:      "Chrome",
                createdAt:    NOW,
                lastActiveAt: NOW,
                expiresAt:    at(30 * DAY),
            });
        });

        it("a session cannot be created for a user that does not exist", async () => {
            await expect(createSession("no-such-user", UA, NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
        });
    });

    // ── ownership ────────────────────────────────────────────────────────────

    describe("ownership", () => {
        it("a session is good for its own user only", async () => {
            const alice = await newUser("alice");
            const bob   = await newUser("bob");
            const { id } = await createSession(alice.id, UA, NOW);

            expect(await checkSession(id, alice.id, NOW)).toEqual({ status: "valid" });
            expect(await checkSession(id, bob.id, NOW)).toEqual({ status: "invalid", reason: "wrong_user" });
        });

        it("one user cannot end another user's session", async () => {
            const alice = await newUser("alice");
            const bob   = await newUser("bob");
            const { id } = await createSession(alice.id, UA, NOW);

            expect(await revokeSession(bob.id, id)).toBe(false);

            expect(await stored(id)).not.toBeNull();
            expect(await checkSession(id, alice.id, NOW)).toEqual({ status: "valid" });
        });

        it("ending all sessions of one user leaves everybody else's alone", async () => {
            const alice = await newUser("alice");
            const bob   = await newUser("bob");
            await createSession(alice.id, UA, NOW);
            await createSession(alice.id, UA, NOW);
            const bobs = await createSession(bob.id, UA, NOW);

            expect(await revokeAllSessions(alice.id)).toBe(2);

            expect(await raw.userSession.count({ where: { userId: alice.id } })).toBe(0);
            expect(await checkSession(bobs.id, bob.id, NOW)).toEqual({ status: "valid" });
        });

        it("each user's list and count hold only their own sessions", async () => {
            const alice = await newUser("alice");
            const bob   = await newUser("bob");
            const a = await createSession(alice.id, UA, NOW);
            await createSession(bob.id, UA, NOW);

            expect((await listActiveSessions(alice.id, null, NOW)).map((s) => s.id)).toEqual([a.id]);
            expect(await countActiveSessions(alice.id, NOW)).toBe(1);
            expect(await countActiveSessions(bob.id, NOW)).toBe(1);
        });
    });

    // ── the two time limits, on stored timestamps ────────────────────────────

    describe("30 days since sign-in", () => {
        it("valid up to the last millisecond, invalid from the moment of the end - however recent the activity", async () => {
            const user = await newUser("absolute");
            const { id } = await createSession(user.id, UA, at(-30 * DAY + 1));
            await setTimes(id, { lastActiveAt: at(-1 * MIN) });

            expect((await stored(id))!.expiresAt).toEqual(at(1));
            expect(await checkSession(id, user.id, NOW)).toEqual({ status: "valid" });
            expect(await checkSession(id, user.id, at(1))).toEqual({ status: "invalid", reason: "expired" });
            expect(await checkSession(id, user.id, at(1 * DAY))).toEqual({ status: "invalid", reason: "expired" });
        });

        it("a month of daily activity does not move the end by a millisecond", async () => {
            const user = await newUser("absolute");
            const start = at(-30 * DAY);
            const { id, expiresAt } = await createSession(user.id, UA, start);

            for (let day = 1; day < 30; day++) {
                expect(await checkSession(id, user.id, new Date(start.getTime() + day * DAY))).toEqual({ status: "valid" });
            }

            const row = await stored(id);
            expect(rowsChangedByUpdate).toBe(29);
            expect(row!.lastActiveAt).toEqual(new Date(start.getTime() + 29 * DAY));
            expect(row!.expiresAt).toEqual(expiresAt);
            expect(row!.expiresAt).toEqual(NOW);
            expect(await checkSession(id, user.id, NOW)).toEqual({ status: "invalid", reason: "expired" });
        });
    });

    describe("14 days without activity", () => {
        it("valid at exactly 14 days, invalid one millisecond later", async () => {
            const user = await newUser("idle");
            const { id } = await createSession(user.id, UA, at(-14 * DAY));

            expect(await checkSession(id, user.id, at(1))).toEqual({ status: "invalid", reason: "idle" });
            expect(await checkSession(id, user.id, NOW)).toEqual({ status: "valid" });
        });

        it("the request that finds a session idle does not wake it up", async () => {
            const user = await newUser("idle");
            const { id } = await createSession(user.id, UA, at(-20 * DAY));

            expect(await checkSession(id, user.id, NOW)).toEqual({ status: "invalid", reason: "idle" });

            expect(rowsChangedByUpdate).toBe(0);
            expect((await stored(id))!.lastActiveAt).toEqual(at(-20 * DAY));
        });
    });

    // ── activity ─────────────────────────────────────────────────────────────

    describe("recording activity", () => {
        it("within five minutes of the last write nothing is written; after that, once", async () => {
            const user = await newUser("activity");
            const { id } = await createSession(user.id, UA, at(-5 * MIN));

            for (let i = 0; i < 10; i++) await checkSession(id, user.id, NOW);
            expect(rowsChangedByUpdate).toBe(0);

            await checkSession(id, user.id, at(1));
            expect(rowsChangedByUpdate).toBe(1);
            expect((await stored(id))!.lastActiveAt).toEqual(at(1));

            for (let i = 0; i < 10; i++) await checkSession(id, user.id, at(2 * MIN));
            expect(rowsChangedByUpdate).toBe(1);
        });

        it("40 simultaneous requests on a session due for a write: all accepted, the row changes once", async () => {
            const user = await newUser("activity");
            const { id, expiresAt } = await createSession(user.id, UA, at(-6 * MIN));

            const answers = await Promise.all(Array.from({ length: 40 }, () => checkSession(id, user.id, NOW)));

            expect(answers.every((a) => a.status === "valid")).toBe(true);
            expect(rowsChangedByUpdate).toBe(1);
            const row = await stored(id);
            expect(row!.lastActiveAt).toEqual(NOW);
            expect(row!.expiresAt).toEqual(expiresAt);
        });
    });

    // ── ending ───────────────────────────────────────────────────────────────

    describe("ending a session", () => {
        it("it is refused from the very next check, and its row is gone", async () => {
            const user = await newUser("revoke");
            const keep = await createSession(user.id, UA, NOW);
            const end  = await createSession(user.id, UA, NOW);

            expect(await revokeSession(user.id, end.id)).toBe(true);

            expect(await checkSession(end.id, user.id, NOW)).toEqual({ status: "invalid", reason: "missing" });
            expect(await stored(end.id)).toBeNull();
            expect(await checkSession(keep.id, user.id, NOW)).toEqual({ status: "valid" });
        });

        it("ending it twice: the second time there is nothing to end", async () => {
            const user = await newUser("revoke");
            const { id } = await createSession(user.id, UA, NOW);

            expect(await revokeSession(user.id, id)).toBe(true);
            expect(await revokeSession(user.id, id)).toBe(false);
        });

        it("two requests end the same session at once: exactly one of them did it", async () => {
            const user = await newUser("revoke");
            const { id } = await createSession(user.id, UA, NOW);

            const results = await Promise.all(Array.from({ length: 8 }, () => revokeSession(user.id, id)));

            expect(results.filter(Boolean)).toHaveLength(1);
        });

        it("an ended session cannot be brought back by further requests with its id", async () => {
            const user = await newUser("revoke");
            // Due for an activity write, so every check below would try one.
            const { id } = await createSession(user.id, UA, at(-6 * MIN));
            await revokeSession(user.id, id);

            const answers = await Promise.all(Array.from({ length: 20 }, () => checkSession(id, user.id, NOW)));

            expect(answers.every((a) => a.status === "invalid")).toBe(true);
            expect(await stored(id)).toBeNull();
            expect(rowsChangedByUpdate).toBe(0);
        });

        it("requests and the revocation at the same time: nothing is accepted once the revocation is confirmed, and the row stays gone", async () => {
            const user = await newUser("revoke");
            const { id } = await createSession(user.id, UA, at(-6 * MIN));
            let revokedAt = 0;
            const shots: Array<Promise<{ started: number; status: string }>> = [];

            for (let i = 0; i < 60; i++) {
                const started = Date.now();
                shots.push(checkSession(id, user.id, NOW).then((answer) => ({ started, status: answer.status })));
                if (i === 25) void revokeSession(user.id, id).then(() => { revokedAt = Date.now(); });
                await new Promise((resolve) => setTimeout(resolve, 2));
            }
            const done = await Promise.all(shots);

            const afterRevocation = done.filter((shot) => revokedAt > 0 && shot.started > revokedAt);
            expect(revokedAt).toBeGreaterThan(0);
            expect(done.every((shot) => shot.status === "valid" || shot.status === "invalid")).toBe(true);
            expect(afterRevocation.length).toBeGreaterThan(0);
            expect(afterRevocation.every((shot) => shot.status === "invalid")).toBe(true);
            expect(await stored(id)).toBeNull();
        });
    });

    // ── list and count ───────────────────────────────────────────────────────

    describe("list and count", () => {
        it("show only sessions that are still good, even while the ended rows are still in the table", async () => {
            const user = await newUser("list");
            const fresh   = await createSession(user.id, UA, at(-1 * MIN));
            const older   = await createSession(user.id, UA, at(-3 * DAY));
            const idle    = await createSession(user.id, UA, at(-14 * DAY - 1));
            const expired = await createSession(user.id, UA, at(-30 * DAY));
            await setTimes(expired.id, { lastActiveAt: at(-1 * MIN) });

            const list = await listActiveSessions(user.id, older.id, NOW);

            expect(list.map((s) => s.id)).toEqual([fresh.id, older.id]);
            expect(list.map((s) => s.current)).toEqual([false, true]);
            expect(await countActiveSessions(user.id, NOW)).toBe(2);
            expect(await raw.userSession.count({ where: { userId: user.id } })).toBe(4);
            // ...and the check agrees with the list about each of them.
            expect((await checkSession(idle.id, user.id, NOW)).status).toBe("invalid");
            expect((await checkSession(expired.id, user.id, NOW)).status).toBe("invalid");
        });

        it("after one is ended the list and the count follow at once", async () => {
            const user = await newUser("list");
            const a = await createSession(user.id, UA, NOW);
            const b = await createSession(user.id, UA, NOW);

            await revokeSession(user.id, a.id);

            expect((await listActiveSessions(user.id, null, NOW)).map((s) => s.id)).toEqual([b.id]);
            expect(await countActiveSessions(user.id, NOW)).toBe(1);
        });
    });

    // ── deleting the account ─────────────────────────────────────────────────

    describe("deleting the user", () => {
        it("removes every session of that user with the user row, and only those", async () => {
            const leaving = await newUser("leaving");
            const staying = await newUser("staying");
            const a = await createSession(leaving.id, UA, NOW);
            const b = await createSession(leaving.id, UA, NOW);
            const c = await createSession(staying.id, UA, NOW);

            await raw.user.delete({ where: { id: leaving.id } });

            expect(await stored(a.id)).toBeNull();
            expect(await stored(b.id)).toBeNull();
            expect(await checkSession(a.id, leaving.id, NOW)).toEqual({ status: "invalid", reason: "missing" });
            expect(await checkSession(c.id, staying.id, NOW)).toEqual({ status: "valid" });
        });
    });

    // ── cleanup ──────────────────────────────────────────────────────────────

    describe("cleanup of ended sessions", () => {
        it("deletes exactly the rows a check would refuse, and reports how many", async () => {
            // The cleanup works on the whole table, so the ended sessions
            // earlier tests left behind (all of them this run's own) go first.
            await raw.userSession.deleteMany({ where: { user: { email: { endsWith: `@${TEST_USER_EMAIL_DOMAIN}` } } } });
            const user = await newUser("cleanup");
            const good      = await createSession(user.id, UA, at(-1 * DAY));
            const edgeIdle  = await createSession(user.id, UA, at(-14 * DAY));       // exactly 14 days: still good
            const idle      = await createSession(user.id, UA, at(-14 * DAY - 1));
            const edgeEnd   = await createSession(user.id, UA, at(-30 * DAY + 1));   // ends in 1 ms: still good
            const ended     = await createSession(user.id, UA, at(-30 * DAY));       // ends exactly now
            await setTimes(edgeEnd.id, { lastActiveAt: at(-1 * MIN) });
            await setTimes(ended.id,   { lastActiveAt: at(-1 * MIN) });

            const before: Record<string, string> = {};
            for (const s of [good, edgeIdle, idle, edgeEnd, ended]) before[s.id] = (await checkSession(s.id, user.id, NOW)).status;

            expect(await cleanupExpiredSessions(NOW)).toBe(2);

            for (const s of [good, edgeIdle, edgeEnd]) {
                expect(before[s.id]).toBe("valid");
                expect(await stored(s.id)).not.toBeNull();
                expect((await checkSession(s.id, user.id, NOW)).status).toBe("valid");
            }
            for (const s of [idle, ended]) {
                expect(before[s.id]).toBe("invalid");
                expect(await stored(s.id)).toBeNull();
            }
        });

        it("with nothing ended it deletes nothing", async () => {
            const user = await newUser("cleanup");
            await cleanupExpiredSessions(NOW);
            await createSession(user.id, UA, NOW);

            expect(await cleanupExpiredSessions(NOW)).toBe(0);
        });
    });

    // ── the database is stopped ──────────────────────────────────────────────

    describe("nothing listens at the database address (a stopped database)", () => {
        it("a check answers 'unavailable' - promptly, and without an exception", SLOW, async () => {
            const user = await newUser("stopped");
            const { id } = await createSession(user.id, UA, NOW);
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            const started = Date.now();
            const answer = await withStoppedDatabase(() => checkSession(id, user.id, NOW));

            expect(answer).toEqual({ status: "unavailable" });
            expect(Date.now() - started).toBeLessThan(SESSION_STORE_TIMEOUT_MS + 1500);
            expect(String(log.mock.calls[0][0])).toMatch(/access refused/);
            expect(String(log.mock.calls[0][0])).not.toMatch(/127\.0\.0\.1|postgresql:/);
            log.mockRestore();
        });

        it("ending, creating, listing and cleaning up all fail loudly instead of pretending", SLOW, async () => {
            const user = await newUser("stopped");
            const { id } = await createSession(user.id, UA, NOW);

            await withStoppedDatabase(async () => {
                await expect(revokeSession(user.id, id)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
                await expect(revokeAllSessions(user.id)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
                await expect(createSession(user.id, UA, NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
                await expect(listActiveSessions(user.id, null, NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
                await expect(countActiveSessions(user.id, NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
                await expect(cleanupExpiredSessions(NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
            });
        });

        it("the outage ended nothing: with the database back the same session is valid", SLOW, async () => {
            const user = await newUser("stopped");
            const { id } = await createSession(user.id, UA, NOW);
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            expect(await withStoppedDatabase(() => checkSession(id, user.id, NOW))).toEqual({ status: "unavailable" });
            log.mockRestore();

            expect(await checkSession(id, user.id, NOW)).toEqual({ status: "valid" });
            expect(await raw.userSession.count({ where: { userId: user.id } })).toBe(1);
        });
    });

    // ── the database accepts the connection and stays silent ─────────────────

    describe("the database stops answering (a frozen database)", () => {
        it("a check gives up at the time limit and answers 'unavailable'; the session is valid again afterwards", SLOW, async () => {
            const user = await newUser("frozen");
            const { id } = await createSession(user.id, UA, NOW);
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            const { answer, waited } = await whileLocked("ACCESS EXCLUSIVE", async () => {
                const started = Date.now();
                return { answer: await checkSession(id, user.id, NOW), waited: Date.now() - started };
            });

            expect(answer).toEqual({ status: "unavailable" });
            expect(waited).toBeGreaterThanOrEqual(SESSION_STORE_TIMEOUT_MS - 100);
            expect(waited).toBeLessThan(SESSION_STORE_TIMEOUT_MS + 1500);
            expect(String(log.mock.calls[0][0])).toMatch(/timed out/);
            log.mockRestore();

            expect(await checkSession(id, user.id, NOW)).toEqual({ status: "valid" });
        });

        it("ending a session fails loudly at the time limit - and the DELETE that was sent is still carried out when the database answers again", SLOW, async () => {
            const user = await newUser("frozen");
            const { id } = await createSession(user.id, UA, NOW);

            const error = await whileLocked("ACCESS EXCLUSIVE", () => revokeSession(user.id, id).catch((e) => e));

            expect(error).toBeInstanceOf(SessionStoreUnavailableError);
            // Not reported as done - yet it arrives late. A caller must never
            // conclude "the session survived" from the failure.
            expect(await eventually(async () => (await stored(id)) === null)).toBe(true);
        });

        it("an activity write that arrives late cannot bring back a session ended in the meantime", SLOW, async () => {
            const user = await newUser("frozen");
            const { id } = await createSession(user.id, UA, at(-6 * MIN));
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            // Reads pass, writes wait: the check reads a good row, then its
            // UPDATE is stuck. While it is stuck, the session is ended.
            const answer = await whileLocked("EXCLUSIVE", async (lockHolder) => {
                const result = await checkSession(id, user.id, NOW);
                await lockHolder.userSession.deleteMany({ where: { id } });
                return result;
            });
            log.mockRestore();

            expect(answer).toEqual({ status: "valid" });           // it was, when it was read
            await new Promise((resolve) => setTimeout(resolve, 1000));   // the stuck UPDATE runs now
            expect(await stored(id)).toBeNull();
            expect(rowsChangedByUpdate).toBe(0);
            expect(await checkSession(id, user.id, NOW)).toEqual({ status: "invalid", reason: "missing" });
        });

        it("an activity write that arrives late records the time of the request and never touches the 30-day end", SLOW, async () => {
            const user = await newUser("frozen");
            const { id, expiresAt } = await createSession(user.id, UA, at(-6 * MIN));
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            const answer = await whileLocked("EXCLUSIVE", () => checkSession(id, user.id, NOW));
            log.mockRestore();

            expect(answer).toEqual({ status: "valid" });
            expect(await eventually(async () => (await stored(id))!.lastActiveAt.getTime() === NOW.getTime())).toBe(true);
            expect((await stored(id))!.expiresAt).toEqual(expiresAt);
        });

        it("KNOWN LIMIT: a sign-in that fails at the time limit may still leave a row - unused, listed, and removable", SLOW, async () => {
            const user = await newUser("frozen");

            const error = await whileLocked("ACCESS EXCLUSIVE", () => createSession(user.id, UA, NOW).catch((e) => e));

            expect(error).toBeInstanceOf(SessionStoreUnavailableError);
            expect(await eventually(async () => (await raw.userSession.count({ where: { userId: user.id } })) === 1)).toBe(true);
            // Nobody was given its id, so no token points at it. It is an
            // ordinary row otherwise: the owner sees it and can end it.
            const [leftover] = await listActiveSessions(user.id, null, NOW);
            expect(await revokeSession(user.id, leftover.id)).toBe(true);
        });
    });

    // ── the session API, end to end: real tokens, real routes, real rows ─────

    describe("the session management API", () => {
        const ORIGIN = "http://localhost:3000";
        const SECRET = "test-secret-32-chars-long-enough!";
        const UA_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
        const UA_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
        const saved: Record<string, string | undefined> = {};

        /** The cookie a browser would hold for that session - made with NextAuth's own encoder. */
        const cookieFor = async (userId: string, sessionId?: string) =>
            `next-auth.session-token=${await encode({ token: { id: userId, sub: userId, ...(sessionId ? { sid: sessionId } : {}) }, secret: SECRET })}`;
        const call = (method: string, path: string, cookie: string, origin: string | null = ORIGIN) =>
            new NextRequest(`${ORIGIN}${path}`, { method, headers: { cookie, ...(origin ? { origin } : {}) } });
        const list = async (cookie: string) => {
            const res = await sessionsRoute.GET(call("GET", "/api/account/sessions", cookie, null));
            return { status: res.status, body: await res.json() };
        };
        const endOne = (cookie: string, id: string, origin?: string) =>
            sessionDelete(call("DELETE", `/api/account/sessions/${id}`, cookie, origin), { params: Promise.resolve({ id }) });
        const endAll = (cookie: string, origin?: string) => sessionsRoute.DELETE(call("DELETE", "/api/account/sessions", cookie, origin));
        const endCurrent = (cookie: string) => currentDelete(call("DELETE", "/api/account/sessions/current", cookie));
        /** A user with one session per User-Agent given, and the cookie of each. */
        const signedIn = async (label: string, userAgents: string[] = [UA]) => {
            const user = await newUser(label);
            const sessions = [];
            for (const userAgent of userAgents) {
                const { id } = await createSession(user.id, userAgent);
                sessions.push({ id, cookie: await cookieFor(user.id, id) });
            }
            return { user, sessions };
        };
        const rowsOf = (userId: string) => raw.userSession.count({ where: { userId } });

        beforeAll(() => {
            for (const name of ["NEXTAUTH_SECRET", "NEXTAUTH_URL", "NEXT_PUBLIC_APP_URL"]) saved[name] = process.env[name];
            process.env.NEXTAUTH_SECRET     = SECRET;
            process.env.NEXTAUTH_URL        = ORIGIN;
            process.env.NEXT_PUBLIC_APP_URL = ORIGIN;
        });
        afterAll(() => {
            for (const [name, value] of Object.entries(saved)) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
        });

        // ── the list ─────────────────────────────────────────────────────────

        it("one user, one session: a list of one, marked current", async () => {
            const { sessions: [only] } = await signedIn("api-one");

            const { status, body } = await list(only.cookie);

            expect(status).toBe(200);
            expect(body.count).toBe(1);
            expect(body.sessions).toHaveLength(1);
            expect(body.sessions[0]).toMatchObject({ id: only.id, os: "Windows", browser: "Chrome", isCurrent: true });
            expect(new Date(body.sessions[0].createdAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
            expect(body.sessions[0].lastActiveAt).toBe(body.sessions[0].createdAt);
        });

        it("one user, three browsers: three sessions, and each browser sees ITS OWN as the current one", async () => {
            const { sessions } = await signedIn("api-three", [UA, UA_ANDROID, UA_MAC]);

            for (const mine of sessions) {
                const { body } = await list(mine.cookie);

                expect(body.count).toBe(3);
                expect(body.sessions.map((s: { id: string }) => s.id).sort()).toEqual(sessions.map((s) => s.id).sort());
                expect(body.sessions.filter((s: { isCurrent: boolean }) => s.isCurrent).map((s: { id: string }) => s.id)).toEqual([mine.id]);
            }
            const { body } = await list(sessions[0].cookie);
            expect(body.sessions.map((s: { os: string; browser: string }) => `${s.os}/${s.browser}`).sort())
                .toEqual(["Android/Chrome", "Windows/Chrome", "macOS/Safari"]);
        });

        it("several users: each list holds that user's sessions and nothing of anybody else's", async () => {
            const alice = await signedIn("api-alice", [UA, UA_MAC]);
            const bob   = await signedIn("api-bob");

            const a = (await list(alice.sessions[0].cookie)).body;
            const b = (await list(bob.sessions[0].cookie)).body;

            expect(a.count).toBe(2);
            expect(b.count).toBe(1);
            expect(a.sessions.map((s: { id: string }) => s.id)).not.toContain(bob.sessions[0].id);
            expect(b.sessions.map((s: { id: string }) => s.id)).toEqual([bob.sessions[0].id]);
            expect(JSON.stringify(a)).not.toContain(bob.user.id);
            expect(JSON.stringify(a)).not.toContain(alice.user.id);
        });

        it("sessions past the 14 days or the 30 days are not listed or counted, cleaned up or not", async () => {
            const { user, sessions: [current, idle, expired] } = await signedIn("api-expired", [UA, UA_ANDROID, UA_MAC]);
            await setTimes(idle.id,    { lastActiveAt: new Date(Date.now() - 14 * DAY - MIN) });
            await setTimes(expired.id, { expiresAt: new Date(Date.now() - MIN) });

            const { body } = await list(current.cookie);

            expect(body.count).toBe(1);
            expect(body.sessions.map((s: { id: string }) => s.id)).toEqual([current.id]);
            expect(await rowsOf(user.id)).toBe(3);                 // the rows are still in the table
            // ...and neither of the two can read the list any more.
            expect((await list(idle.cookie)).status).toBe(401);
            expect((await list(expired.cookie)).status).toBe(401);
        });

        it("the most recently active session comes first", async () => {
            const { sessions: [a, b, c] } = await signedIn("api-order", [UA, UA_ANDROID, UA_MAC]);
            await setTimes(a.id, { lastActiveAt: new Date(Date.now() - 3 * 60 * MIN) });
            await setTimes(b.id, { lastActiveAt: new Date(Date.now() - 1 * MIN) });
            await setTimes(c.id, { lastActiveAt: new Date(Date.now() - 2 * DAY) });

            // Asked from the session that is already the freshest, so the
            // request itself changes nothing.
            const { body } = await list(b.cookie);

            expect(body.sessions.map((s: { id: string }) => s.id)).toEqual([b.id, a.id, c.id]);
        });

        it("asking for the list is activity too: a session last seen hours ago moves to the top by asking", async () => {
            const { sessions: [a, b] } = await signedIn("api-order-touch", [UA, UA_ANDROID]);
            await setTimes(a.id, { lastActiveAt: new Date(Date.now() - 3 * 60 * MIN) });
            await setTimes(b.id, { lastActiveAt: new Date(Date.now() - 1 * MIN) });

            const { body } = await list(a.cookie);

            expect(body.sessions.map((s: { id: string }) => s.id)).toEqual([a.id, b.id]);
            expect(Date.now() - new Date(body.sessions[0].lastActiveAt).getTime()).toBeLessThan(60_000);
        });

        // ── who is not let in ────────────────────────────────────────────────

        it("tokens that name no valid session of that user get 401 from every route", async () => {
            const alice = await signedIn("api-token-a");
            const bob   = await signedIn("api-token-b");
            const tokens = {
                "no session id (a token from before the registry)": await cookieFor(alice.user.id),
                "an unknown session id":                            await cookieFor(alice.user.id, "cthissessionneverexisted"),
                "another user's session id":                        await cookieFor(alice.user.id, bob.sessions[0].id),
                "not a token at all":                               "next-auth.session-token=garbage",
            };

            for (const [name, cookie] of Object.entries(tokens)) {
                expect((await list(cookie)).status, name).toBe(401);
                expect((await endOne(cookie, bob.sessions[0].id)).status, name).toBe(401);
                expect((await endAll(cookie)).status, name).toBe(401);
            }
            expect(await rowsOf(alice.user.id)).toBe(1);
            expect(await rowsOf(bob.user.id)).toBe(1);
        });

        // ── ending one chosen session ────────────────────────────────────────

        it("ending a chosen session: that browser is out at once, the others are untouched, the count follows", async () => {
            const { user, sessions: [laptop, phone, tablet] } = await signedIn("api-end-one", [UA, UA_ANDROID, UA_MAC]);

            const res = await endOne(laptop.cookie, phone.id);

            expect(res.status).toBe(200);
            expect(await stored(phone.id)).toBeNull();
            // the saved token of the ended session opens nothing any more
            expect((await list(phone.cookie)).status).toBe(401);
            expect(await checkSession(phone.id, user.id)).toEqual({ status: "invalid", reason: "missing" });
            // the other two go on
            const after = (await list(laptop.cookie)).body;
            expect(after.count).toBe(2);
            expect(after.sessions.map((s: { id: string }) => s.id).sort()).toEqual([laptop.id, tablet.id].sort());
            expect((await list(tablet.cookie)).status).toBe(200);
        });

        it("ending it a second time: 404, nothing else changes", async () => {
            const { user, sessions: [laptop, phone] } = await signedIn("api-end-twice", [UA, UA_ANDROID]);

            expect((await endOne(laptop.cookie, phone.id)).status).toBe(200);
            expect((await endOne(laptop.cookie, phone.id)).status).toBe(404);
            expect(await rowsOf(user.id)).toBe(1);
        });

        it("someone else's session: 404 - the same answer as for an id that does not exist - and it stays", async () => {
            const alice   = await signedIn("api-foreign-a", [UA, UA_MAC]);
            const mallory = await signedIn("api-foreign-m");

            const theirs  = await endOne(mallory.sessions[0].cookie, alice.sessions[1].id);
            const nobodys = await endOne(mallory.sessions[0].cookie, "cthissessionneverexisted");

            expect(theirs.status).toBe(404);
            expect(nobodys.status).toBe(404);
            expect(await theirs.text()).toBe(await nobodys.text());
            expect(await rowsOf(alice.user.id)).toBe(2);
            expect((await list(alice.sessions[1].cookie)).status).toBe(200);
        });

        it("the caller's own current session: 409, and it is not ended", async () => {
            const { sessions: [current] } = await signedIn("api-current");

            const res = await endOne(current.cookie, current.id);

            expect(res.status).toBe(409);
            expect(await stored(current.id)).not.toBeNull();
            expect((await list(current.cookie)).status).toBe(200);
        });

        it("eight requests end the same session at once: one of them did it, the rest find nothing", async () => {
            const { user, sessions: [laptop, phone] } = await signedIn("api-race-one", [UA, UA_ANDROID]);

            const answers = await Promise.all(Array.from({ length: 8 }, () => endOne(laptop.cookie, phone.id)));

            expect(answers.map((r) => r.status).sort()).toEqual([200, 404, 404, 404, 404, 404, 404, 404]);
            expect(await rowsOf(user.id)).toBe(1);
        });

        // ── ending all sessions ──────────────────────────────────────────────

        it("'sign out from all devices': every session of the user ends, the caller's own included", async () => {
            const { user, sessions } = await signedIn("api-all", [UA, UA_ANDROID, UA_MAC]);
            const other = await signedIn("api-all-other", [UA, UA_ANDROID]);

            const res = await endAll(sessions[1].cookie);

            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ ok: true });
            expect(await rowsOf(user.id)).toBe(0);
            for (const session of sessions) {
                expect((await list(session.cookie)).status).toBe(401);
                expect((await checkSession(session.id, user.id)).status).toBe("invalid");
            }
            // nobody else is affected
            expect(await rowsOf(other.user.id)).toBe(2);
            expect((await list(other.sessions[0].cookie)).body.count).toBe(2);
        });

        it("after it, the Log out step for the caller's own (now ended) session answers 200 - so the browser can go on and clear its cookie", async () => {
            const { sessions: [current] } = await signedIn("api-all-then-logout");

            expect((await endAll(current.cookie)).status).toBe(200);

            expect((await endCurrent(current.cookie)).status).toBe(200);
            // while a second "sign out everywhere" has nobody to act for
            expect((await endAll(current.cookie)).status).toBe(401);
        });

        it("several browsers press it at the same moment: every session ends, each answer is 200 or 401, none is an error", async () => {
            const { user, sessions } = await signedIn("api-race-all", [UA, UA_ANDROID, UA_MAC, UA, UA_ANDROID]);

            const answers = await Promise.all(sessions.map((s) => endAll(s.cookie)));
            const statuses = answers.map((r) => r.status);

            expect(statuses.every((s) => s === 200 || s === 401)).toBe(true);
            expect(statuses).toContain(200);
            expect(await rowsOf(user.id)).toBe(0);
        });

        it("requests that would record activity cannot bring a session back while all of them are being ended", async () => {
            const { user, sessions } = await signedIn("api-race-touch", [UA, UA_ANDROID, UA_MAC]);
            // Due for an activity write: every list request below tries one.
            for (const session of sessions) await setTimes(session.id, { lastActiveAt: new Date(Date.now() - 6 * MIN) });

            const traffic: Array<Promise<{ status: number }>> = [];
            for (let i = 0; i < 30; i++) {
                traffic.push(list(sessions[i % 3].cookie));
                if (i === 12) traffic.push(endAll(sessions[0].cookie).then((r) => ({ status: r.status })));
                await new Promise((resolve) => setTimeout(resolve, 2));
            }
            const done = await Promise.all(traffic);
            await new Promise((resolve) => setTimeout(resolve, 300));

            expect(done.every((r) => r.status === 200 || r.status === 401)).toBe(true);
            expect(await rowsOf(user.id)).toBe(0);
            for (const session of sessions) expect((await list(session.cookie)).status).toBe(401);
        });

        // ── requests from elsewhere ──────────────────────────────────────────

        it("a request from another site is refused by both DELETE routes and changes nothing", async () => {
            const { user, sessions: [laptop, phone] } = await signedIn("api-csrf", [UA, UA_ANDROID]);

            expect((await endOne(laptop.cookie, phone.id, "https://evil.example")).status).toBe(403);
            expect((await endAll(laptop.cookie, "https://evil.example")).status).toBe(403);

            expect(await rowsOf(user.id)).toBe(2);
            expect((await list(phone.cookie)).status).toBe(200);
        });

        // ── together with what already exists ────────────────────────────────

        it("the ordinary Log out still ends just the caller's session; the list of the others follows", async () => {
            const { sessions: [laptop, phone] } = await signedIn("api-compat-logout", [UA, UA_ANDROID]);

            expect((await endCurrent(phone.cookie)).status).toBe(200);

            expect((await list(phone.cookie)).status).toBe(401);
            const { body } = await list(laptop.cookie);
            expect(body.count).toBe(1);
            expect(body.sessions[0]).toMatchObject({ id: laptop.id, isCurrent: true });
        });

        it("deleting the account ends its sessions for the API as well", async () => {
            const { user, sessions: [laptop, phone] } = await signedIn("api-compat-delete", [UA, UA_ANDROID]);

            await raw.user.delete({ where: { id: user.id } });

            for (const cookie of [laptop.cookie, phone.cookie]) {
                expect((await list(cookie)).status).toBe(401);
                expect((await endAll(cookie)).status).toBe(401);
            }
        });

        // ── the database does not answer ─────────────────────────────────────

        it("database stopped: all three routes answer 503, and nothing has ended when it is back", SLOW, async () => {
            const { user, sessions: [laptop, phone] } = await signedIn("api-stopped", [UA, UA_ANDROID]);
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            const answers = await withStoppedDatabase(async () => ({
                list: (await list(laptop.cookie)).status,
                one:  (await endOne(laptop.cookie, phone.id)).status,
                all:  (await endAll(laptop.cookie)).status,
            }));
            log.mockRestore();

            expect(answers).toEqual({ list: 503, one: 503, all: 503 });
            expect(await rowsOf(user.id)).toBe(2);
            expect((await list(laptop.cookie)).body.count).toBe(2);
            expect((await list(phone.cookie)).status).toBe(200);
        });

        it("database frozen: 503 at the time limit - and since the check itself got no answer, nothing was sent that could be carried out later", SLOW, async () => {
            const { user, sessions: [laptop, phone] } = await signedIn("api-frozen", [UA, UA_ANDROID]);
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            const answers = await whileLocked("ACCESS EXCLUSIVE", async () => {
                const started = Date.now();
                const all = (await endAll(laptop.cookie)).status;
                return { all, waited: Date.now() - started, one: (await endOne(laptop.cookie, phone.id)).status, list: (await list(laptop.cookie)).status };
            });
            log.mockRestore();

            expect(answers).toMatchObject({ all: 503, one: 503, list: 503 });
            expect(answers.waited).toBeGreaterThanOrEqual(SESSION_STORE_TIMEOUT_MS - 100);
            expect(answers.waited).toBeLessThan(SESSION_STORE_TIMEOUT_MS + 1500);
            await new Promise((resolve) => setTimeout(resolve, 1000));
            expect(await rowsOf(user.id)).toBe(2);
            expect((await list(phone.cookie)).status).toBe(200);
        });

        it("the DELETE itself gets no answer: 503, not success - and the statement that was sent may still be carried out afterwards", SLOW, async () => {
            const { sessions: [laptop, phone] } = await signedIn("api-frozen-write", [UA, UA_ANDROID]);
            const log = vi.spyOn(console, "error").mockImplementation(() => {});

            // Reads pass, writes wait: the caller is recognised, the DELETE is stuck.
            const res = await whileLocked("EXCLUSIVE", () => endOne(laptop.cookie, phone.id));
            log.mockRestore();

            expect(res.status).toBe(503);
            // Never reported as ended; it ends a moment later all the same.
            // A client must not conclude "that session survived" from a 503.
            expect(await eventually(async () => (await stored(phone.id)) === null)).toBe(true);
            expect((await list(laptop.cookie)).body.count).toBe(1);
        });
    });
});
