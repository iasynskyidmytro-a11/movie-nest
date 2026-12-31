import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// The routes with the session check and the registry replaced: which
// answer each state gets, what the answers contain, and what the registry is
// asked to do. The same routes against a real PostgreSQL are in
// `user-sessions-postgres.test.ts`.
vi.mock("@/lib/auth/session-state", () => ({ readSessionState: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/auth/sessions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/auth/sessions")>()),
    listActiveSessions:  vi.fn(),
    countActiveSessions: vi.fn(),
    revokeSession:       vi.fn(),
    revokeAllSessions:   vi.fn(),
}));

import * as collection from "@/app/api/account/sessions/route";
import * as single from "@/app/api/account/sessions/[id]/route";
import { readSessionState } from "@/lib/auth/session-state";
import { countActiveSessions, listActiveSessions, revokeAllSessions, revokeSession, SessionStoreUnavailableError } from "@/lib/auth/sessions";

const ORIGIN = "http://localhost:3000";
const VALID = { status: "valid", userId: "user_1", sessionId: "sess_current" } as const;

const STORED = [
    { id: "sess_current", os: "Windows", browser: "Chrome", createdAt: new Date("2026-11-20T10:00:00.000Z"), lastActiveAt: new Date("2026-11-26T18:00:00.000Z"), current: true },
    { id: "sess_phone",   os: "Android", browser: "Chrome", createdAt: new Date("2026-11-22T08:30:00.000Z"), lastActiveAt: new Date("2026-11-26T16:00:00.000Z"), current: false },
    { id: "sess_mac",     os: "macOS",   browser: "Safari", createdAt: new Date("2026-11-10T09:00:00.000Z"), lastActiveAt: new Date("2026-11-25T12:00:00.000Z"), current: false },
];

/** What the registry throws when the database cannot be reached. */
const DOWN = new SessionStoreUnavailableError("FAKE", Object.assign(new Error("Can't reach database server at `FAKE_HOST:5432`"), { name: "PrismaClientInitializationError" }));
const errors = vi.spyOn(console, "error").mockImplementation(() => {});

function request(method: string, path: string, options: { origin?: string | null; body?: unknown } = {}) {
    const headers: Record<string, string> = { cookie: "next-auth.session-token=abc" };
    if (options.origin !== null) headers.origin = options.origin ?? ORIGIN;
    if (options.body !== undefined) headers["content-type"] = "application/json";
    return new NextRequest(`${ORIGIN}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const getList   = () => collection.GET(request("GET", "/api/account/sessions"));
const deleteAll = (options?: { origin?: string | null; body?: unknown }, path = "/api/account/sessions") =>
    collection.DELETE(request("DELETE", path, options));
const deleteOne = (id: string, options?: { origin?: string | null; body?: unknown }, query = "") =>
    single.DELETE(request("DELETE", `/api/account/sessions/${encodeURIComponent(id)}${query}`, options), params(id));

// The origin check of the routes is the real one: it compares with this.
beforeAll(() => { vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN); });
afterAll(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readSessionState).mockResolvedValue(VALID);
    vi.mocked(listActiveSessions).mockResolvedValue(STORED);
    vi.mocked(revokeSession).mockResolvedValue(true);
    vi.mocked(revokeAllSessions).mockResolvedValue(3);
});

describe("GET /api/account/sessions", () => {
    type SessionList = { count: number; sessions: { id: string; isCurrent: boolean }[] };

    it("answers with the caller's sessions and how many there are", async () => {
        const res = await getList();

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            count:    3,
            sessions: [
                { id: "sess_current", os: "Windows", browser: "Chrome", createdAt: "2026-11-20T10:00:00.000Z", lastActiveAt: "2026-11-26T18:00:00.000Z", isCurrent: true },
                { id: "sess_phone",   os: "Android", browser: "Chrome", createdAt: "2026-11-22T08:30:00.000Z", lastActiveAt: "2026-11-26T16:00:00.000Z", isCurrent: false },
                { id: "sess_mac",     os: "macOS",   browser: "Safari", createdAt: "2026-11-10T09:00:00.000Z", lastActiveAt: "2026-11-25T12:00:00.000Z", isCurrent: false },
            ],
        });
    });

    it("whose sessions, and which one is current, come from the caller's verified session - not from the request", async () => {
        await collection.GET(request("GET", "/api/account/sessions?userId=user_2&current=sess_phone&sessionId=sess_phone"));

        expect(listActiveSessions).toHaveBeenCalledTimes(1);
        expect(listActiveSessions).toHaveBeenCalledWith("user_1", "sess_current");
    });

    it("exactly one session is marked current", async () => {
        const body = (await (await getList()).json()) as SessionList;

        expect(body.sessions.filter((s) => s.isCurrent).map((s) => s.id)).toEqual(["sess_current"]);
    });

    it("a session says only this about itself - no owner, no end time, nothing about the token or the device beyond two words", async () => {
        const body = (await (await getList()).json()) as SessionList;

        for (const session of body.sessions) {
            expect(Object.keys(session).sort()).toEqual(["browser", "createdAt", "id", "isCurrent", "lastActiveAt", "os"]);
        }
        expect(Object.keys(body).sort()).toEqual(["count", "sessions"]);
        expect(JSON.stringify(body)).not.toMatch(/user_1|userId|expiresAt|token|cookie|Mozilla|\d+\.\d+\.\d+\.\d+/);
    });

    it("the count is the length of the list - no second query for it", async () => {
        const body = (await (await getList()).json()) as SessionList;

        expect(body.count).toBe(body.sessions.length);
        expect(countActiveSessions).not.toHaveBeenCalled();
    });

    it("no sessions left to show (the caller's own was just ended elsewhere): an empty list, count 0", async () => {
        vi.mocked(listActiveSessions).mockResolvedValue([]);

        expect(await (await getList()).json()).toEqual({ count: 0, sessions: [] });
    });

    it("the answer must not be stored by anything on the way", async () => {
        expect((await getList()).headers.get("cache-control")).toBe("no-store");
    });

    it.each(["none", "invalid"] as const)("session %s: 401, and the registry is not asked for a list", async (status) => {
        vi.mocked(readSessionState).mockResolvedValue({ status });

        const res = await getList();

        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: "Unauthorized" });
        expect(listActiveSessions).not.toHaveBeenCalled();
    });

    it("the session could not be checked: 503 - not 401, the session has not ended", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });

        const res = await getList();

        expect(res.status).toBe(503);
        expect(res.headers.get("retry-after")).toBe("30");
        expect(listActiveSessions).not.toHaveBeenCalled();
    });

    it("the list itself cannot be read: 503 - never an empty list that looks like 'no sessions'", async () => {
        vi.mocked(listActiveSessions).mockRejectedValue(DOWN);

        const res = await getList();

        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ error: "Service temporarily unavailable" });
        expect(errors.mock.calls).toEqual([["[sessions] the sessions of an account could not be listed: SessionStoreUnavailableError < PrismaClientInitializationError P1001 - the database server cannot be reached"]]);
    });

    it("no answer of this route touches the cookie", async () => {
        const states = [VALID, { status: "none" }, { status: "invalid" }, { status: "unavailable" }] as const;
        for (const state of states) {
            vi.mocked(readSessionState).mockResolvedValue(state);
            expect((await getList()).headers.getSetCookie()).toEqual([]);
        }
    });
});

describe("DELETE /api/account/sessions/[id]", () => {
    it("another session of the caller: ended, 200", async () => {
        const res = await deleteOne("sess_phone");

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true });
        expect(revokeSession).toHaveBeenCalledTimes(1);
        expect(revokeSession).toHaveBeenCalledWith("user_1", "sess_phone");
    });

    it("the owner is always the caller: a user id in the body or the address is not read", async () => {
        await deleteOne("sess_phone", { body: { userId: "user_2", ownerId: "user_2" } }, "?userId=user_2");

        expect(revokeSession).toHaveBeenCalledWith("user_1", "sess_phone");
    });

    it("somebody else's session and a session that does not exist get the very same answer: 404", async () => {
        vi.mocked(revokeSession).mockResolvedValue(false);

        const foreign = await deleteOne("sess_of_another_user");
        const missing = await deleteOne("cno-such-session");

        expect(foreign.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(await foreign.text()).toBe(await missing.text());
        // ...and it was looked for among the CALLER's sessions only.
        expect(revokeSession).toHaveBeenNthCalledWith(1, "user_1", "sess_of_another_user");
    });

    it("ending the same session twice: the second time 404", async () => {
        vi.mocked(revokeSession).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

        expect((await deleteOne("sess_phone")).status).toBe(200);
        expect((await deleteOne("sess_phone")).status).toBe(404);
    });

    it("the caller's CURRENT session: refused (409) and not ended - that one goes through Log out", async () => {
        const res = await deleteOne("sess_current");

        expect(res.status).toBe(409);
        expect((await res.json()).error).toMatch(/current session/);
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it.each([
        ["an id longer than any real one", "c" + "x".repeat(200)],
        ["an empty id",                    ""],
    ])("%s: 404 without the registry being asked", async (_name, id) => {
        const res = await single.DELETE(request("DELETE", "/api/account/sessions/x"), params(id));

        expect(res.status).toBe(404);
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("an id made of odd characters is handed to the registry as it is, and answered like any id that is not there", async () => {
        vi.mocked(revokeSession).mockResolvedValue(false);

        const res = await deleteOne("'; DROP TABLE \"UserSession\"; --");

        expect(res.status).toBe(404);
        expect(revokeSession).toHaveBeenCalledWith("user_1", "'; DROP TABLE \"UserSession\"; --");
    });

    it("a request from another site: 403 before anything is looked at", async () => {
        const res = await deleteOne("sess_phone", { origin: "https://evil.example" });

        expect(res.status).toBe(403);
        expect(readSessionState).not.toHaveBeenCalled();
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it.each(["none", "invalid"] as const)("session %s: 401, nothing ended", async (status) => {
        vi.mocked(readSessionState).mockResolvedValue({ status });

        const res = await deleteOne("sess_phone");

        expect(res.status).toBe(401);
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("the session could not be checked: 503, nothing ended", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });

        const res = await deleteOne("sess_phone");

        expect(res.status).toBe(503);
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("the registry fails while ending it: 503 - never reported as ended", async () => {
        vi.mocked(revokeSession).mockRejectedValue(DOWN);

        const res = await deleteOne("sess_phone");

        expect(res.status).toBe(503);
        expect((await res.json()).ok).toBeUndefined();
        expect(errors.mock.calls).toEqual([["[sessions] the end of a chosen session could not be confirmed: SessionStoreUnavailableError < PrismaClientInitializationError P1001 - the database server cannot be reached"]]);
    });

    it("the route can only DELETE: no GET that would show a session by its id", () => {
        expect(Object.keys(single).sort()).toEqual(["DELETE"]);
    });
});

describe("DELETE /api/account/sessions - sign out from all devices", () => {
    it("ends every session of the caller - and of nobody else - then 200", async () => {
        const res = await deleteAll();

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true });
        expect(revokeAllSessions).toHaveBeenCalledTimes(1);
        expect(revokeAllSessions).toHaveBeenCalledWith("user_1");
    });

    it("whose sessions is not for the request to say", async () => {
        await deleteAll({ body: { userId: "user_2" } }, "/api/account/sessions?userId=user_2");

        expect(revokeAllSessions).toHaveBeenCalledWith("user_1");
    });

    it("the answer does not touch the cookie: clearing it is the browser's next step, through NextAuth", async () => {
        expect((await deleteAll()).headers.getSetCookie()).toEqual([]);
    });

    it("calling it again when nothing is left to end is the caller's session being over: handled by the session check", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });

        const res = await deleteAll();

        expect(res.status).toBe(401);
        expect(revokeAllSessions).not.toHaveBeenCalled();
    });

    it("a request from another site: 403 before anything is looked at", async () => {
        const res = await deleteAll({ origin: "https://evil.example" });

        expect(res.status).toBe(403);
        expect(readSessionState).not.toHaveBeenCalled();
        expect(revokeAllSessions).not.toHaveBeenCalled();
    });

    it("no valid session: 401, nothing ended", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "none" });

        expect((await deleteAll()).status).toBe(401);
        expect(revokeAllSessions).not.toHaveBeenCalled();
    });

    it("the session could not be checked: 503, nothing ended", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });

        const res = await deleteAll();

        expect(res.status).toBe(503);
        expect(revokeAllSessions).not.toHaveBeenCalled();
    });

    it("the registry fails while ending them: 503 - never reported as done", async () => {
        vi.mocked(revokeAllSessions).mockRejectedValue(DOWN);

        const res = await deleteAll();

        expect(res.status).toBe(503);
        expect((await res.json()).ok).toBeUndefined();
        expect(errors.mock.calls).toEqual([["[sessions] the end of all sessions of an account could not be confirmed: SessionStoreUnavailableError < PrismaClientInitializationError P1001 - the database server cannot be reached"]]);
    });

    it("the collection can be read and emptied, nothing else", () => {
        expect(Object.keys(collection).sort()).toEqual(["DELETE", "GET"]);
    });
});
