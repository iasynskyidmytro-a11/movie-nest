import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { encode, type JWT } from "next-auth/jwt";

// The token is real: it is made and read with NextAuth's own functions.
// Only the registry behind it and Next's cookie store are replaced.
vi.mock("@/lib/auth/sessions", () => ({ checkSession: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { readSessionState } from "@/lib/auth/session-state";
import { checkSession } from "@/lib/auth/sessions";
import { cookies } from "next/headers";

const SECRET = "test-secret-32-chars-long-enough!";
const COOKIE = "next-auth.session-token";

const tokenFor = (claims: JWT, secret = SECRET) => encode({ token: claims, secret });

function requestWith(cookieHeader: string | null, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extraHeaders };
    if (cookieHeader) headers.cookie = cookieHeader;
    return new NextRequest("http://localhost:3000/session-expired", { headers });
}

beforeAll(() => {
    process.env.NEXTAUTH_SECRET = SECRET;
    process.env.NEXTAUTH_URL = "http://localhost:3000";
});
afterAll(() => {
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.NEXTAUTH_URL;
});
beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(checkSession).mockResolvedValue({ status: "valid" });
});

describe("readSessionState - what the cookie is", () => {
    it("no session cookie: none, and the registry is not asked", async () => {
        expect(await readSessionState(requestWith(null))).toEqual({ status: "none" });
        expect(await readSessionState(requestWith("theme=dark; other=1"))).toEqual({ status: "none" });
        expect(checkSession).not.toHaveBeenCalled();
    });

    it("a cookie that is not a token of this server: none, and the registry is not asked", async () => {
        const foreign = await tokenFor({ id: "u1", sid: "sess_1" }, "another-secret-32-chars-long-xxxxxx");

        expect(await readSessionState(requestWith(`${COOKIE}=not-a-token`))).toEqual({ status: "none" });
        expect(await readSessionState(requestWith(`${COOKIE}=${foreign}`))).toEqual({ status: "none" });
        expect(checkSession).not.toHaveBeenCalled();
    });

    it("the content of the cookie is never used without being decrypted by NextAuth", async () => {
        // A hand-made "token" that merely looks like the claims we want.
        const forged = Buffer.from(JSON.stringify({ id: "u1", sid: "sess_1" })).toString("base64url");

        expect(await readSessionState(requestWith(`${COOKIE}=${forged}`))).toEqual({ status: "none" });
        expect(checkSession).not.toHaveBeenCalled();
    });

    it("a token in an Authorization header is not accepted - the cookie only, like getServerSession", async () => {
        const token = await tokenFor({ id: "u1", sid: "sess_1" });

        expect(await readSessionState(requestWith(null, { authorization: `Bearer ${token}` }))).toEqual({ status: "none" });
        expect(checkSession).not.toHaveBeenCalled();
    });
});

describe("readSessionState - what the registry says", () => {
    it("valid: the account id and the session id from the token, both checked together", async () => {
        const token = await tokenFor({ id: "u1", sid: "sess_1", nickname: "nick" });

        expect(await readSessionState(requestWith(`${COOKIE}=${token}`))).toEqual({
            status:    "valid",
            userId:    "u1",
            sessionId: "sess_1",
        });
        expect(checkSession).toHaveBeenCalledWith("sess_1", "u1");
    });

    it.each(["missing", "wrong_user", "expired", "idle"] as const)("ended (%s): invalid, without the ids", async (reason) => {
        vi.mocked(checkSession).mockResolvedValue({ status: "invalid", reason });
        const token = await tokenFor({ id: "u1", sid: "sess_1" });

        expect(await readSessionState(requestWith(`${COOKIE}=${token}`))).toEqual({ status: "invalid" });
    });

    it("a token from before the registry (no sid): invalid", async () => {
        const actual = await vi.importActual<typeof import("@/lib/auth/sessions")>("@/lib/auth/sessions");
        vi.mocked(checkSession).mockImplementation(actual.checkSession);
        const token = await tokenFor({ id: "u1", nickname: "nick" });

        expect(await readSessionState(requestWith(`${COOKIE}=${token}`))).toEqual({ status: "invalid" });
    });

    it("the registry cannot be asked: unavailable - neither valid nor invalid", async () => {
        vi.mocked(checkSession).mockResolvedValue({ status: "unavailable" });
        const token = await tokenFor({ id: "u1", sid: "sess_1" });

        expect(await readSessionState(requestWith(`${COOKIE}=${token}`))).toEqual({ status: "unavailable" });
    });
});

describe("readSessionState - where the cookie comes from", () => {
    it("without a request (a server component) it reads Next's cookie store", async () => {
        const token = await tokenFor({ id: "u1", sid: "sess_1" });
        vi.mocked(cookies, { partial: true }).mockResolvedValue({ getAll: () => [{ name: COOKIE, value: token }] });

        expect(await readSessionState()).toEqual({ status: "valid", userId: "u1", sessionId: "sess_1" });
    });

    it("over https the cookie carries the __Secure- prefix, and that is the one read", async () => {
        process.env.NEXTAUTH_URL = "https://movienest.example";
        try {
            const token = await tokenFor({ id: "u1", sid: "sess_1" });

            expect(await readSessionState(requestWith(`__Secure-${COOKIE}=${token}`))).toMatchObject({ status: "valid" });
            // The plain name is not a session cookie on an https site.
            expect(await readSessionState(requestWith(`${COOKIE}=${token}`))).toEqual({ status: "none" });
        } finally {
            process.env.NEXTAUTH_URL = "http://localhost:3000";
        }
    });
});
