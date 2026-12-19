import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import type { Prisma } from "@prisma/client";

// The logic of the session registry with the database replaced: which
// conditions each statement carries, where the time boundaries are, and what
// every failure is reported as. What only PostgreSQL itself can show
// (concurrent requests, a blocked statement arriving late, the cascade) is in
// `__tests__/postgres/user-sessions-postgres.test.ts`.

// What the tests read of the conditions of a statement.
type Edges = { expiresAt?: unknown; lastActiveAt?: unknown };
type Conditions = { where: Edges & { OR?: Edges[] } };

const { db } = vi.hoisted(() => ({
    db: {
        create:     vi.fn<(args: Prisma.UserSessionCreateArgs) => Promise<unknown>>(),
        findUnique: vi.fn(),
        updateMany: vi.fn<(args: Prisma.UserSessionUpdateManyArgs) => Promise<{ count: number }>>(),
        upsert:     vi.fn(),
        deleteMany: vi.fn<(args: Conditions) => Promise<{ count: number }>>(),
        findMany:   vi.fn<(args: Conditions) => Promise<unknown>>(),
        count:      vi.fn<(args: Conditions) => Promise<number>>(),
    },
}));
vi.mock("@/lib/prisma", () => ({ prisma: { userSession: db } }));

import {
    createSession,
    checkSession,
    revokeSession,
    revokeAllSessions,
    listActiveSessions,
    countActiveSessions,
    cleanupExpiredSessions,
    cleanupExpiredSessionsIfDue,
    resetSessionCleanupForTests,
    SessionStoreUnavailableError,
    SESSION_ABSOLUTE_MS,
    SESSION_IDLE_MS,
    ACTIVITY_WRITE_INTERVAL_MS,
    SESSION_STORE_TIMEOUT_MS,
    CLEANUP_INTERVAL_MS,
    CLEANUP_RETRY_MS,
} from "@/lib/auth/sessions";

const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;
const NOW = new Date("2026-12-01T12:00:00.000Z");
const at  = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const CHROME_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** A stored row as `checkSession` reads it. */
const row = (over: Partial<{ userId: string; expiresAt: Date; lastActiveAt: Date }> = {}) => ({
    userId:       "user_1",
    expiresAt:    at(20 * DAY),
    lastActiveAt: at(-1 * MIN),
    ...over,
});

/** A statement the database never answers. */
const never = () => new Promise<never>(() => {});

let errorLog: MockInstance<typeof console.error>;

beforeEach(() => {
    vi.clearAllMocks();
    resetSessionCleanupForTests();
    db.updateMany.mockResolvedValue({ count: 1 });
    db.deleteMany.mockResolvedValue({ count: 0 });
    errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
    vi.useRealTimers();
    errorLog.mockRestore();
});

// ── the agreed numbers ───────────────────────────────────────────────────────

describe("limits", () => {
    it("are the agreed ones", () => {
        expect(SESSION_ABSOLUTE_MS).toBe(30 * DAY);
        expect(SESSION_IDLE_MS).toBe(14 * DAY);
        expect(ACTIVITY_WRITE_INTERVAL_MS).toBe(5 * MIN);
        expect(SESSION_STORE_TIMEOUT_MS).toBe(3000);
    });
});

// ── creating ─────────────────────────────────────────────────────────────────

describe("createSession", () => {
    it("stores the owner, two short device words and three times - and nothing else", async () => {
        db.create.mockResolvedValue({ id: "s1", expiresAt: at(SESSION_ABSOLUTE_MS) });

        const created = await createSession("user_1", CHROME_WINDOWS, NOW);

        expect(created).toEqual({ id: "s1", expiresAt: at(SESSION_ABSOLUTE_MS) });
        expect(db.create).toHaveBeenCalledTimes(1);
        expect(db.create.mock.calls[0][0].data).toEqual({
            userId:       "user_1",
            os:           "Windows",
            browser:      "Chrome",
            createdAt:    NOW,
            lastActiveAt: NOW,
            expiresAt:    at(30 * DAY),
        });
    });

    it("the User-Agent string itself is not part of what is stored", async () => {
        db.create.mockResolvedValue({ id: "s1", expiresAt: at(SESSION_ABSOLUTE_MS) });

        await createSession("user_1", CHROME_WINDOWS, NOW);

        expect(JSON.stringify(db.create.mock.calls[0][0])).not.toContain("Mozilla");
        expect(JSON.stringify(db.create.mock.calls[0][0])).not.toContain("537.36");
    });

    it("no User-Agent: the session is still created, labelled Unknown", async () => {
        db.create.mockResolvedValue({ id: "s1", expiresAt: at(SESSION_ABSOLUTE_MS) });

        await createSession("user_1", null, NOW);

        expect(db.create.mock.calls[0][0].data).toMatchObject({ os: "Unknown", browser: "Unknown" });
    });

    it("every call makes its own row - two sign-ins are two sessions", async () => {
        db.create.mockResolvedValueOnce({ id: "s1", expiresAt: at(SESSION_ABSOLUTE_MS) })
                 .mockResolvedValueOnce({ id: "s2", expiresAt: at(SESSION_ABSOLUTE_MS) });

        const first  = await createSession("user_1", CHROME_WINDOWS, NOW);
        const second = await createSession("user_1", CHROME_WINDOWS, NOW);

        // Two rows are asked for - nothing is reused. (That the ids differ is the database's doing:
        // `__tests__/postgres/user-sessions-postgres.test.ts`.)
        expect(db.create).toHaveBeenCalledTimes(2);
        expect([first.id, second.id]).toEqual(["s1", "s2"]);
    });

    it("the database fails: throws, so the sign-in cannot go on as if a session existed", async () => {
        const cause = new Error("Can't reach database server at `127.0.0.1:5432`");
        db.create.mockRejectedValue(cause);

        const error = await createSession("user_1", CHROME_WINDOWS, NOW).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(SessionStoreUnavailableError);
        expect((error as Error).cause).toBe(cause);
        // The address in the database's own message is not repeated.
        expect((error as Error).message).not.toContain("127.0.0.1");
    });
});

// ── checking ─────────────────────────────────────────────────────────────────

describe("checkSession - outcomes", () => {
    it("a row of this user, inside both limits: valid", async () => {
        db.findUnique.mockResolvedValue(row());

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
        expect(db.findUnique).toHaveBeenCalledWith({
            where:  { id: "s1" },
            select: { userId: true, expiresAt: true, lastActiveAt: true },
        });
    });

    it.each([
        ["no session id",        undefined, "user_1"],
        ["empty session id",     "",        "user_1"],
        ["session id not text",  42,        "user_1"],
        ["session id an object", {},        "user_1"],
        ["no user id",           "s1",      undefined],
        ["empty user id",        "s1",      ""],
        ["user id not text",     "s1",      7],
    ])("%s: invalid without asking the database", async (_name, sessionId, userId) => {
        expect(await checkSession(sessionId, userId, NOW)).toEqual({ status: "invalid", reason: "malformed" });
        expect(db.findUnique).not.toHaveBeenCalled();
    });

    it("no such row (revoked, or never existed): invalid", async () => {
        db.findUnique.mockResolvedValue(null);

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "invalid", reason: "missing" });
    });

    it("the row belongs to another user: invalid, and it is not touched", async () => {
        db.findUnique.mockResolvedValue(row({ userId: "user_2", lastActiveAt: at(-10 * MIN) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "invalid", reason: "wrong_user" });
        expect(db.updateMany).not.toHaveBeenCalled();
    });
});

describe("checkSession - 30 days since sign-in", () => {
    it("one millisecond before the end: valid", async () => {
        db.findUnique.mockResolvedValue(row({ expiresAt: at(1) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
    });

    it("at the very moment of the end: invalid", async () => {
        db.findUnique.mockResolvedValue(row({ expiresAt: at(0) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "invalid", reason: "expired" });
    });

    it("after the end, however recent the activity: invalid, and not touched", async () => {
        db.findUnique.mockResolvedValue(row({ expiresAt: at(-1), lastActiveAt: at(-10 * MIN) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "invalid", reason: "expired" });
        expect(db.updateMany).not.toHaveBeenCalled();
    });
});

describe("checkSession - 14 days without activity", () => {
    it("exactly 14 days: still valid", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-14 * DAY) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
    });

    it("14 days and one millisecond: invalid", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-14 * DAY - 1) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "invalid", reason: "idle" });
    });

    it("an idle session is not woken up by the request that found it idle", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-15 * DAY) }));

        await checkSession("s1", "user_1", NOW);

        expect(db.updateMany).not.toHaveBeenCalled();
    });
});

describe("checkSession - recording activity", () => {
    it.each([
        ["a moment ago",       -1000],
        ["4 minutes ago",      -4 * MIN],
        ["exactly 5 minutes",  -5 * MIN],
    ])("last write %s: nothing is written", async (_name, offset) => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(offset) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
        expect(db.updateMany).not.toHaveBeenCalled();
    });

    it("last write 5 minutes and one millisecond ago: one conditional UPDATE", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-5 * MIN - 1) }));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
        expect(db.updateMany).toHaveBeenCalledTimes(1);
        expect(db.updateMany).toHaveBeenCalledWith({
            where: {
                id:           "s1",
                userId:       "user_1",
                // still inside the 30 days...
                expiresAt:    { gt: NOW },
                // ...still inside the 14 days, and not already moved within
                // the last five minutes by another request
                lastActiveAt: { gte: at(-14 * DAY), lt: at(-5 * MIN) },
            },
            data: { lastActiveAt: NOW },
        });
    });

    it("the write changes lastActiveAt only - the 30-day end is never written", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-6 * MIN) }));

        await checkSession("s1", "user_1", NOW);

        expect(Object.keys(db.updateMany.mock.calls[0][0].data)).toEqual(["lastActiveAt"]);
    });

    it("it is an UPDATE of an existing row, never an insert or upsert - a deleted session cannot come back", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-6 * MIN) }));

        await checkSession("s1", "user_1", NOW);

        expect(db.create).not.toHaveBeenCalled();
        expect(db.upsert).not.toHaveBeenCalled();
    });

    it("another request already recorded the activity (0 rows changed): still valid", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-6 * MIN) }));
        db.updateMany.mockResolvedValue({ count: 0 });

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
    });

    it("the write fails: the request is still let through and the failure is logged", async () => {
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-6 * MIN) }));
        db.updateMany.mockRejectedValue(new Error("connection reset"));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(String(errorLog.mock.calls[0][0])).toMatch(/activity not recorded/);
    });
});

describe("checkSession - the answer is never remembered", () => {
    it("every check asks the database again", async () => {
        db.findUnique.mockResolvedValue(row());

        await checkSession("s1", "user_1", NOW);
        await checkSession("s1", "user_1", NOW);
        await checkSession("s1", "user_1", NOW);

        expect(db.findUnique).toHaveBeenCalledTimes(3);
    });

    it("valid, then revoked: the very next check says invalid", async () => {
        db.findUnique.mockResolvedValueOnce(row()).mockResolvedValueOnce(null);

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "invalid", reason: "missing" });
    });

    it("unavailable, then the database is back: valid again - an outage ends nothing", async () => {
        db.findUnique.mockRejectedValueOnce(new Error("connection refused")).mockResolvedValueOnce(row());

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "unavailable" });
        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
    });
});

describe("checkSession - the database does not answer", () => {
    it("the read fails (database stopped): unavailable - not valid, not invalid, and no exception", async () => {
        db.findUnique.mockRejectedValue(new Error("Can't reach database server at `db.internal:5432`"));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "unavailable" });
    });

    it("...logged once, without the address from the database's message", async () => {
        db.findUnique.mockRejectedValue(Object.assign(new Error("Can't reach database server at `db.internal:5432`"), { code: "P1001" }));

        await checkSession("s1", "user_1", NOW);

        expect(errorLog).toHaveBeenCalledTimes(1);
        const line = String(errorLog.mock.calls[0][0]);
        expect(line).toMatch(/access refused/);
        expect(line).toContain("P1001");
        expect(line).not.toContain("db.internal");
    });

    it("the read hangs (database frozen): unavailable after the time limit, not before", async () => {
        vi.useFakeTimers();
        db.findUnique.mockReturnValue(never());
        let answer: unknown = "pending";

        void checkSession("s1", "user_1", NOW).then((result) => { answer = result; });

        await vi.advanceTimersByTimeAsync(SESSION_STORE_TIMEOUT_MS - 1);
        expect(answer).toBe("pending");
        await vi.advanceTimersByTimeAsync(1);
        expect(answer).toEqual({ status: "unavailable" });
        expect(String(errorLog.mock.calls[0][0])).toMatch(/timed out/);
    });

    it("the read answers just inside the time limit: its answer counts", async () => {
        vi.useFakeTimers();
        db.findUnique.mockReturnValue(new Promise((resolve) => setTimeout(() => resolve(row()), SESSION_STORE_TIMEOUT_MS - 1)));

        const pending = checkSession("s1", "user_1", NOW);
        await vi.advanceTimersByTimeAsync(SESSION_STORE_TIMEOUT_MS - 1);

        expect(await pending).toEqual({ status: "valid" });
    });

    it("a statement that fails long after its time limit does not surface anywhere", async () => {
        vi.useFakeTimers();
        db.findUnique.mockReturnValue(new Promise((_resolve, reject) => setTimeout(() => reject(new Error("terminated")), 60_000)));

        const pending = checkSession("s1", "user_1", NOW);
        await vi.advanceTimersByTimeAsync(SESSION_STORE_TIMEOUT_MS);
        expect(await pending).toEqual({ status: "unavailable" });

        // Vitest fails the run on an unhandled rejection; getting past this
        // line is the assertion.
        await vi.advanceTimersByTimeAsync(60_000);
    });

    it("the activity write hangs: the request waits no longer than the time limit and is let through", async () => {
        vi.useFakeTimers();
        db.findUnique.mockResolvedValue(row({ lastActiveAt: at(-6 * MIN) }));
        db.updateMany.mockReturnValue(never());
        let answer: unknown = "pending";

        void checkSession("s1", "user_1", NOW).then((result) => { answer = result; });

        await vi.advanceTimersByTimeAsync(SESSION_STORE_TIMEOUT_MS - 1);
        expect(answer).toBe("pending");
        await vi.advanceTimersByTimeAsync(1);
        expect(answer).toEqual({ status: "valid" });
    });
});

// ── ending ───────────────────────────────────────────────────────────────────

describe("revokeSession", () => {
    it("deletes the row, scoped by its owner: true when it was there", async () => {
        db.deleteMany.mockResolvedValue({ count: 1 });

        expect(await revokeSession("user_1", "s1")).toBe(true);
        expect(db.deleteMany).toHaveBeenCalledWith({ where: { id: "s1", userId: "user_1" } });
    });

    it("somebody else's session, an unknown id, or one already ended: false, and all three look the same", async () => {
        db.deleteMany.mockResolvedValue({ count: 0 });

        expect(await revokeSession("user_2", "s1")).toBe(false);
        // The owner is always part of the condition - there is no lookup by
        // id alone that could tell a caller the id exists.
        expect(db.deleteMany).toHaveBeenCalledWith({ where: { id: "s1", userId: "user_2" } });
        expect(db.findUnique).not.toHaveBeenCalled();
    });

    it("the database fails: throws - a revocation is never reported that did not happen", async () => {
        db.deleteMany.mockRejectedValue(new Error("connection refused"));

        await expect(revokeSession("user_1", "s1")).rejects.toBeInstanceOf(SessionStoreUnavailableError);
    });

    it("the database hangs: throws after the time limit", async () => {
        vi.useFakeTimers();
        db.deleteMany.mockReturnValue(never());

        const outcome = revokeSession("user_1", "s1").catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(SESSION_STORE_TIMEOUT_MS);

        expect(await outcome).toBeInstanceOf(SessionStoreUnavailableError);
    });
});

describe("revokeAllSessions", () => {
    it("deletes every row of that user and of nobody else", async () => {
        db.deleteMany.mockResolvedValue({ count: 3 });

        expect(await revokeAllSessions("user_1")).toBe(3);
        expect(db.deleteMany).toHaveBeenCalledWith({ where: { userId: "user_1" } });
    });

    it("the database fails: throws", async () => {
        db.deleteMany.mockRejectedValue(new Error("connection refused"));

        await expect(revokeAllSessions("user_1")).rejects.toBeInstanceOf(SessionStoreUnavailableError);
    });
});

// ── listing and counting ─────────────────────────────────────────────────────

describe("listActiveSessions / countActiveSessions", () => {
    const stored = [
        { id: "s2", os: "Android", browser: "Chrome", createdAt: at(-3 * DAY), lastActiveAt: at(-2 * MIN) },
        { id: "s1", os: "Windows", browser: "Chrome", createdAt: at(-9 * DAY), lastActiveAt: at(-2 * DAY) },
    ];

    it("asks for this user's rows that are inside both limits, most recently active first", async () => {
        db.findMany.mockResolvedValue(stored);

        await listActiveSessions("user_1", "s1", NOW);

        expect(db.findMany).toHaveBeenCalledWith({
            where:   { userId: "user_1", expiresAt: { gt: NOW }, lastActiveAt: { gte: at(-14 * DAY) } },
            orderBy: [{ lastActiveAt: "desc" }, { createdAt: "desc" }],
            select:  { id: true, os: true, browser: true, createdAt: true, lastActiveAt: true },
        });
    });

    it("marks exactly the current session", async () => {
        db.findMany.mockResolvedValue(stored);

        const list = await listActiveSessions("user_1", "s1", NOW);

        expect(list.map((s) => [s.id, s.current])).toEqual([["s2", false], ["s1", true]]);
    });

    it("no current session known: none is marked", async () => {
        db.findMany.mockResolvedValue(stored);

        expect((await listActiveSessions("user_1", null, NOW)).some((s) => s.current)).toBe(false);
    });

    it("what a listed session says about itself: id, two device words, two times - no owner, no end time", async () => {
        db.findMany.mockResolvedValue(stored);

        const [first] = await listActiveSessions("user_1", "s1", NOW);

        expect(Object.keys(first).sort()).toEqual(["browser", "createdAt", "current", "id", "lastActiveAt", "os"]);
    });

    it("the count uses the very same conditions as the list", async () => {
        db.findMany.mockResolvedValue(stored);
        db.count.mockResolvedValue(2);

        await listActiveSessions("user_1", null, NOW);
        expect(await countActiveSessions("user_1", NOW)).toBe(2);

        expect(db.count.mock.calls[0][0].where).toEqual(db.findMany.mock.calls[0][0].where);
    });

    it("the database fails: both throw rather than show an empty list", async () => {
        db.findMany.mockRejectedValue(new Error("connection refused"));
        db.count.mockRejectedValue(new Error("connection refused"));

        await expect(listActiveSessions("user_1", null, NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
        await expect(countActiveSessions("user_1", NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
    });
});

// ── cleaning up ──────────────────────────────────────────────────────────────

describe("cleanupExpiredSessions", () => {
    it("deletes rows past the 30 days or past the 14 days, of any user, and reports how many", async () => {
        db.deleteMany.mockResolvedValue({ count: 7 });

        expect(await cleanupExpiredSessions(NOW)).toBe(7);
        expect(db.deleteMany).toHaveBeenCalledWith({
            where: { OR: [{ expiresAt: { lte: NOW } }, { lastActiveAt: { lt: at(-14 * DAY) } }] },
        });
    });

    it("its conditions are the exact opposite of 'still good' - it cannot delete a session a check would accept", async () => {
        db.findMany.mockResolvedValue([]);
        await listActiveSessions("user_1", null, NOW);
        await cleanupExpiredSessions(NOW);

        const active = db.findMany.mock.calls[0][0].where;
        const [byEnd, byIdle] = db.deleteMany.mock.calls[0][0].where.OR!;

        // "good": expiresAt > now AND lastActiveAt >= edge
        // "ended": expiresAt <= now OR lastActiveAt < edge
        expect(active.expiresAt).toEqual({ gt: NOW });
        expect(byEnd.expiresAt).toEqual({ lte: NOW });
        expect(active.lastActiveAt).toEqual({ gte: at(-14 * DAY) });
        expect(byIdle.lastActiveAt).toEqual({ lt: at(-14 * DAY) });
    });

    it.each([
        ["ends exactly now",          { expiresAt: at(0) },                "expired"],
        ["idle 14 days + 1 ms",       { lastActiveAt: at(-14 * DAY - 1) }, "idle"],
    ])("a row that %s is refused by the check - the same rows the cleanup removes", async (_name, over, reason) => {
        db.findUnique.mockResolvedValue(row(over));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "invalid", reason });
    });

    it.each([
        ["ends in 1 ms",              { expiresAt: at(1) }],
        ["idle exactly 14 days",      { lastActiveAt: at(-14 * DAY) }],
    ])("a row that %s is accepted by the check - and the cleanup's conditions leave it alone", async (_name, over) => {
        db.findUnique.mockResolvedValue(row(over));

        expect(await checkSession("s1", "user_1", NOW)).toEqual({ status: "valid" });
    });

    it("the database fails: throws", async () => {
        db.deleteMany.mockRejectedValue(new Error("connection refused"));

        await expect(cleanupExpiredSessions(NOW)).rejects.toBeInstanceOf(SessionStoreUnavailableError);
    });
});

describe("cleanupExpiredSessionsIfDue", () => {
    it("runs the first time it is called", async () => {
        await cleanupExpiredSessionsIfDue(NOW);

        expect(db.deleteMany).toHaveBeenCalledTimes(1);
    });

    it("does not run again within the hour, runs again after it", async () => {
        await cleanupExpiredSessionsIfDue(NOW);
        await cleanupExpiredSessionsIfDue(at(CLEANUP_INTERVAL_MS - 1));
        expect(db.deleteMany).toHaveBeenCalledTimes(1);

        await cleanupExpiredSessionsIfDue(at(CLEANUP_INTERVAL_MS));
        expect(db.deleteMany).toHaveBeenCalledTimes(2);
    });

    it("a failed run does not count as done: it is tried again in five minutes, not in an hour", async () => {
        db.deleteMany.mockRejectedValueOnce(new Error("connection refused"));

        await cleanupExpiredSessionsIfDue(NOW);
        await cleanupExpiredSessionsIfDue(at(CLEANUP_RETRY_MS - 1));
        expect(db.deleteMany).toHaveBeenCalledTimes(1);

        await cleanupExpiredSessionsIfDue(at(CLEANUP_RETRY_MS));
        expect(db.deleteMany).toHaveBeenCalledTimes(2);
        // ...and that second run, having worked, starts the full hour.
        await cleanupExpiredSessionsIfDue(at(CLEANUP_RETRY_MS + CLEANUP_INTERVAL_MS - 1));
        expect(db.deleteMany).toHaveBeenCalledTimes(2);
    });

    it("never throws, whatever the database does - and says so in the log", async () => {
        db.deleteMany.mockRejectedValue(new Error("connection refused"));

        await expect(cleanupExpiredSessionsIfDue(NOW)).resolves.toBeUndefined();
        expect(String(errorLog.mock.calls[0][0])).toMatch(/cleanup of ended sessions failed/);
    });

    it("many callers at the same moment share one run", async () => {
        let finish!: (value: { count: number }) => void;
        db.deleteMany.mockReturnValue(new Promise((resolve) => { finish = resolve; }));

        const callers = [cleanupExpiredSessionsIfDue(NOW), cleanupExpiredSessionsIfDue(NOW), cleanupExpiredSessionsIfDue(NOW)];
        finish({ count: 0 });
        await Promise.all(callers);

        expect(db.deleteMany).toHaveBeenCalledTimes(1);
    });

    it("a run that hangs gives up at the time limit and frees the way for the next attempt", async () => {
        vi.useFakeTimers();
        db.deleteMany.mockReturnValueOnce(never()).mockResolvedValue({ count: 0 });

        const first = cleanupExpiredSessionsIfDue(NOW);
        await vi.advanceTimersByTimeAsync(SESSION_STORE_TIMEOUT_MS);
        await first;

        await cleanupExpiredSessionsIfDue(at(CLEANUP_RETRY_MS));
        expect(db.deleteMany).toHaveBeenCalledTimes(2);
    });
});

// ── the module's boundary ────────────────────────────────────────────────────

describe("the registry module stands on its own", () => {
    it("imports nothing from the sign-in library or from the framework - only the database client and the device label", async () => {
        const { readFileSync } = await import("fs");
        const { join } = await import("path");
        const imports = (file: string) =>
            [...readFileSync(join(process.cwd(), file), "utf8").matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]).sort();

        expect(imports("lib/auth/sessions.ts")).toEqual(["@/lib/auth/device-label", "@/lib/prisma"]);
        expect(imports("lib/auth/device-label.ts")).toEqual([]);
    });
});
