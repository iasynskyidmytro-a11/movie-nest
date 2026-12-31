import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session-state", () => ({ readSessionState: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/auth/sessions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/auth/sessions")>()),
    revokeSession: vi.fn(),
}));

import { DELETE } from "@/app/api/account/sessions/current/route";
import { readSessionState } from "@/lib/auth/session-state";
import { revokeSession, SessionStoreUnavailableError } from "@/lib/auth/sessions";

const ORIGIN = "http://localhost:3000";
const VALID = { status: "valid", userId: "user_1", sessionId: "sess_current" } as const;

const errors = vi.spyOn(console, "error").mockImplementation(() => {});

function request(origin: string | null = ORIGIN, url = `${ORIGIN}/api/account/sessions/current`, body?: unknown) {
    const headers: Record<string, string> = { cookie: "next-auth.session-token=abc" };
    if (origin) headers.origin = origin;
    if (body !== undefined) headers["content-type"] = "application/json";
    return new NextRequest(url, { method: "DELETE", headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

// The origin check of the routes is the real one: it compares with this.
beforeAll(() => { vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN); });
afterAll(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readSessionState).mockResolvedValue(VALID);
    vi.mocked(revokeSession).mockResolvedValue(true);
});

describe("DELETE /api/account/sessions/current - the session is ended on the server", () => {
    it("a valid session: its row is removed, then 200", async () => {
        const res = await DELETE(request());

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true });
        expect(revokeSession).toHaveBeenCalledTimes(1);
        expect(revokeSession).toHaveBeenCalledWith("user_1", "sess_current");
    });

    it("the answer does not carry the session id", async () => {
        const res = await DELETE(request());

        expect(await res.text()).not.toContain("sess_current");
    });

    it("a session that has already ended: 200 without touching the registry - there is nothing left to end", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });

        const res = await DELETE(request());

        expect(res.status).toBe(200);
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("the row disappeared between the check and the delete (two log outs at once): still 200", async () => {
        vi.mocked(revokeSession).mockResolvedValue(false);

        expect((await DELETE(request())).status).toBe(200);
    });
});

describe("DELETE /api/account/sessions/current - it could not be confirmed", () => {
    it("the registry cannot be asked: 503, nothing reported as ended, no delete attempted", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });

        const res = await DELETE(request());

        expect(res.status).toBe(503);
        expect(res.headers.get("retry-after")).toBe("30");
        expect(await res.json()).toEqual({ error: "Service temporarily unavailable" });
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("the delete itself fails: 503 - never a success for a session that may still be valid", async () => {
        vi.mocked(revokeSession).mockRejectedValue(new SessionStoreUnavailableError("FAKE", new Error("no answer from the database in 3000 ms FAKE")));

        const res = await DELETE(request());

        expect(res.status).toBe(503);
        expect((await res.json()).ok).toBeUndefined();
        expect(errors.mock.calls).toEqual([["[sessions] the end of the current session could not be confirmed: SessionStoreUnavailableError < Error - timed out: no answer from the database"]]);
    });

    it.each(["unavailable", "valid-but-delete-fails"])("%s: the answer does not touch the cookie", async (kind) => {
        if (kind === "unavailable") vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });
        else vi.mocked(revokeSession).mockRejectedValue(new Error("down"));

        const res = await DELETE(request());

        expect(res.headers.getSetCookie()).toEqual([]);
    });
});

describe("DELETE /api/account/sessions/current - who may call it, and for what", () => {
    it("no session cookie that decodes: 401", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "none" });

        const res = await DELETE(request());

        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: "Unauthorized" });
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("a request from another site: 403 before the session is even looked at", async () => {
        const res = await DELETE(request("https://evil.example"));

        expect(res.status).toBe(403);
        expect(readSessionState).not.toHaveBeenCalled();
        expect(revokeSession).not.toHaveBeenCalled();
    });

    it("the session to end is the caller's own, from their own cookie - an id in the request is ignored", async () => {
        const res = await DELETE(request(
            ORIGIN,
            `${ORIGIN}/api/account/sessions/current?id=sess_of_someone_else&sessionId=sess_of_someone_else&userId=user_2`,
            { id: "sess_of_someone_else", sessionId: "sess_of_someone_else", userId: "user_2" },
        ));

        expect(res.status).toBe(200);
        expect(revokeSession).toHaveBeenCalledTimes(1);
        expect(revokeSession).toHaveBeenCalledWith("user_1", "sess_current");
    });

    it("only DELETE exists: the session cannot be ended by a link or a form GET", async () => {
        const route = await import("@/app/api/account/sessions/current/route");

        expect(Object.keys(route).sort()).toEqual(["DELETE"]);
    });
});
