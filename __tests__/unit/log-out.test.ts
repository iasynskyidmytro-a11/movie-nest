import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const calls: string[] = [];
const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("next-auth/react", () => ({ signOut }));

import { leaveThroughSessionExpired, logOut, logOutEverywhere } from "@/lib/log-out";

const fetchMock = vi.fn();
const assign = vi.fn();

const answer = (status: number) => new Response(status === 200 ? '{"ok":true}' : '{"error":"x"}', { status });

beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
    fetchMock.mockImplementation(async () => { calls.push("server"); return answer(200); });
    signOut.mockImplementation(async () => { calls.push("signOut"); });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", { location: { assign, origin: "http://localhost:3000" } });
});
afterEach(() => {
    vi.unstubAllGlobals();
});

describe("logOut - the normal case", () => {
    it("ends the session on the server first, and only then lets NextAuth clear the cookie", async () => {
        const result = await logOut("/");

        expect(result).toEqual({ ok: true });
        expect(calls).toEqual(["server", "signOut"]);
    });

    it("the server step is a DELETE of the caller's current session - no id is sent", async () => {
        await logOut("/");

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith("/api/account/sessions/current", { method: "DELETE" });
    });

    it("the browser then goes where the caller asked", async () => {
        await logOut("/login");

        expect(signOut).toHaveBeenCalledWith({ callbackUrl: "/login" });
    });

    it("what must happen only on a real sign-out runs after the server step and before leaving the page", async () => {
        await logOut("/", () => calls.push("callback"));

        expect(calls).toEqual(["server", "callback", "signOut"]);
    });
});

describe("logOut - the server could not end the session", () => {
    it.each([
        ["503 - the database does not answer", 503],
        ["500 - anything unexpected",          500],
        ["403 - refused",                      403],
        ["429 - limited",                      429],
    ])("%s: NOT signed out - the cookie is left alone and the caller is told", async (_name, status) => {
        fetchMock.mockResolvedValue(answer(status));
        const onEnded = vi.fn();

        const result = await logOut("/", onEnded);

        expect(result).toEqual({ ok: false, reason: "unavailable" });
        expect(signOut).not.toHaveBeenCalled();
        expect(onEnded).not.toHaveBeenCalled();
        expect(assign).not.toHaveBeenCalled();
    });

    it("the request never reached the server: NOT signed out, reported as a connection problem", async () => {
        fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

        const result = await logOut("/");

        expect(result).toEqual({ ok: false, reason: "network" });
        expect(signOut).not.toHaveBeenCalled();
    });

    it("the same action can simply be repeated: once the server answers, it goes through", async () => {
        fetchMock.mockResolvedValueOnce(answer(503));

        expect((await logOut("/")).ok).toBe(false);
        expect(await logOut("/")).toEqual({ ok: true });

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(signOut).toHaveBeenCalledTimes(1);
    });
});

describe("logOut - edge cases", () => {
    it("401 - the server sees no session in this browser: nothing to end, the leftover cookie is cleared", async () => {
        fetchMock.mockResolvedValue(answer(401));

        expect(await logOut("/")).toEqual({ ok: true });
        expect(signOut).toHaveBeenCalledTimes(1);
    });

    it("the session is ended but clearing the cookie fails: the browser is sent where a dead cookie gets removed", async () => {
        signOut.mockRejectedValue(new TypeError("Failed to fetch"));

        const result = await logOut("/");

        // The session IS over on the server, so this is not a failed log out.
        expect(result).toEqual({ ok: true });
        expect(assign).toHaveBeenCalledWith("http://localhost:3000/session-expired");
    });
});

// ── sign out from all devices ────────────────────────────────────────────────

describe("logOutEverywhere - the normal case", () => {
    it("ends all sessions on the server first, and only then lets NextAuth clear the cookie", async () => {
        const result = await logOutEverywhere();

        expect(result).toEqual({ ok: true });
        expect(calls).toEqual(["server", "signOut"]);
    });

    it("the server step is a DELETE of the whole collection - no user id is sent", async () => {
        await logOutEverywhere();

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith("/api/account/sessions", { method: "DELETE" });
    });

    it("the browser then goes to the sign-in page", async () => {
        await logOutEverywhere();

        expect(signOut).toHaveBeenCalledWith({ callbackUrl: "/login" });
    });

    it("the cookie could not be cleared after the sessions were ended: the browser goes where a dead cookie gets removed", async () => {
        signOut.mockRejectedValue(new TypeError("Failed to fetch"));

        expect(await logOutEverywhere()).toEqual({ ok: true });
        expect(assign).toHaveBeenCalledWith("http://localhost:3000/session-expired");
    });
});

describe("logOutEverywhere - the outcome is not known", () => {
    it.each([
        ["503 - the database did not answer or could not confirm", 503],
        ["500 - anything unexpected",                               500],
        ["403 - refused",                                           403],
        ["429 - limited",                                           429],
    ])("%s: unconfirmed - NOT signed out here, nothing cleared, no page change", async (_name, status) => {
        fetchMock.mockResolvedValue(answer(status));

        const result = await logOutEverywhere();

        expect(result).toEqual({ ok: false, reason: "unconfirmed" });
        expect(signOut).not.toHaveBeenCalled();
        expect(assign).not.toHaveBeenCalled();
    });

    it("no answer at all: unconfirmed as well - the request may have reached the server", async () => {
        fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));

        const result = await logOutEverywhere();

        expect(result).toEqual({ ok: false, reason: "unconfirmed" });
        expect(signOut).not.toHaveBeenCalled();
        expect(assign).not.toHaveBeenCalled();
    });

    it("it can simply be pressed again: once the server answers, it goes through", async () => {
        fetchMock.mockResolvedValueOnce(answer(503));

        expect((await logOutEverywhere()).ok).toBe(false);
        expect(await logOutEverywhere()).toEqual({ ok: true });
        expect(signOut).toHaveBeenCalledTimes(1);
    });
});

describe("logOutEverywhere - this browser's own session is already over", () => {
    it("401: not reported as 'all devices signed out' - the browser leaves through the place that removes a dead cookie", async () => {
        fetchMock.mockResolvedValue(answer(401));

        const result = await logOutEverywhere();

        expect(result).toEqual({ ok: false, reason: "session-ended" });
        expect(assign).toHaveBeenCalledWith("http://localhost:3000/session-expired");
        // NextAuth's sign-out is not what does it: that route checks the
        // session once more by itself before it removes anything.
        expect(signOut).not.toHaveBeenCalled();
    });
});

describe("leaveThroughSessionExpired", () => {
    it("is a real page load of /session-expired on this site", () => {
        leaveThroughSessionExpired();

        expect(assign).toHaveBeenCalledTimes(1);
        expect(assign).toHaveBeenCalledWith("http://localhost:3000/session-expired");
    });
});
