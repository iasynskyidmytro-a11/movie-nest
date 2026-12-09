import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock("next-auth",               () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth",              () => ({ authOptions: {} }));
vi.mock("@/lib/prisma",            () => ({
    prisma: {
        user:         { findUnique: vi.fn() },
        $transaction: vi.fn(),
    },
}));
vi.mock("@/lib/request-security",  () => ({
    isSameOrigin:      vi.fn(),
    forbiddenResponse: vi.fn(() => new Response('{"error":"Forbidden"}', {
        status: 403, headers: { "Content-Type": "application/json" },
    })),
}));
// Only the sending is replaced: what a failure is called, and what may be
// said about it in a log, is the real code of lib/mailer.ts.
vi.mock("@/lib/mailer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/mailer")>()),
    sendEmail: vi.fn(),
}));
vi.mock("@/lib/auth/session-state", () => ({ readSessionState: vi.fn() }));
vi.mock("fs", () => ({
    default: { readFileSync: vi.fn().mockReturnValue("<html>deleted [footer-year]</html>") },
}));

import * as route from "@/app/api/account/delete/route";
import { getServerSession } from "next-auth";
import { prisma } from "@/lib/prisma";
import { isSameOrigin } from "@/lib/request-security";
import { sendEmail } from "@/lib/mailer";
import { buildDeleteToken, DELETE_TOKEN_TTL_MS } from "@/lib/auth/delete-token";
import { readSessionState } from "@/lib/auth/session-state";

const { POST } = route;

// ── Constants ─────────────────────────────────────────────────────────────────

const BASE_URL   = "http://localhost:3000";
const USER_ID    = "user_test_123";
const USER_EMAIL = "user@example.com";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeRequest(body: object, cookie?: string) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (cookie) headers.cookie = cookie;
    return new NextRequest(`${BASE_URL}/api/account/delete`, {
        method:  "POST",
        headers,
        body:    JSON.stringify(body),
    });
}

function makeMalformedRequest() {
    return new NextRequest(`${BASE_URL}/api/account/delete`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    "not{{json",
    });
}

function setSession(opts: { id?: string; email?: string | null } = {}) {
    vi.mocked(getServerSession).mockResolvedValue({
        user: {
            id:    opts.id    !== undefined ? opts.id    : USER_ID,
            email: opts.email !== undefined ? opts.email : USER_EMAIL,
        },
    } as any);
}

// Deletion is confirmed with the signed token from the confirmation email.
// The route reads only the account's email.
function setUser(email: string = USER_EMAIL) {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ email } as any);
}

function validToken() {
    return buildDeleteToken(USER_ID, USER_EMAIL);
}

function setTxSuccess() {
    const txUserDelete = vi.fn().mockResolvedValue(undefined);
    vi.mocked(prisma.$transaction).mockImplementation(async (fn: any) =>
        fn({ user: { delete: txUserDelete } })
    );
    return txUserDelete;
}

function setTxFailure() {
    vi.mocked(prisma.$transaction).mockRejectedValue(
        new Error("DB error: Unique constraint failed — internal details")
    );
}

// ── Environment ───────────────────────────────────────────────────────────────

beforeAll(() => {
    process.env.NEXT_PUBLIC_APP_URL = BASE_URL;
    process.env.NEXTAUTH_SECRET     = "test-secret-32-chars-long-enough!";
});

afterAll(() => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXTAUTH_SECRET;
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isSameOrigin).mockReturnValue(true);
    vi.mocked(readSessionState).mockResolvedValue({ status: "none" });
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /api/account/delete", () => {

    // 1. Cross-origin ─────────────────────────────────────────────────────────

    it("cross-origin request: returns 403 Forbidden", async () => {
        vi.mocked(isSameOrigin).mockReturnValue(false);

        const res = await POST(makeRequest({ token: "any" }));

        expect(res.status).toBe(403);
    });

    // 2. Unauthenticated ──────────────────────────────────────────────────────

    it("no session: returns 401 Unauthorized", async () => {
        vi.mocked(getServerSession).mockResolvedValue(null);

        const res  = await POST(makeRequest({ token: "any" }));
        const body = await res.json();

        expect(res.status).toBe(401);
        expect(body.error).toBe("Unauthorized");
    });

    // 3. Malformed body ───────────────────────────────────────────────────────

    it("malformed JSON body: returns 400 Invalid request body", async () => {
        setSession();

        const res  = await POST(makeMalformedRequest());
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Invalid request body");
    });

    // 4. A password is not a confirmation any more ────────────────────────────

    it("a typed password instead of the emailed token: returns 400 and deletes nothing", async () => {
        setSession();
        setUser();

        const res  = await POST(makeRequest({ password: "whatever-it-was" }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("the password column is not read", async () => {
        setSession();
        setUser();
        setTxSuccess();
        vi.mocked(sendEmail).mockResolvedValue(undefined as any);

        await POST(makeRequest({ token: validToken() }));

        expect(vi.mocked(prisma.user.findUnique)).toHaveBeenCalledWith({
            where:  { id: USER_ID },
            select: { email: true },
        });
    });

    // 5. Emailed confirmation token required ───────────────

    it("no token: returns 400 and deletes nothing", async () => {
        setSession();
        setUser();

        const res  = await POST(makeRequest({}));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("legacy typed DELETE confirmation: no longer accepted", async () => {
        setSession();
        setUser();

        const res  = await POST(makeRequest({ confirmation: "DELETE" }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("non-string token: returns 400", async () => {
        setSession();
        setUser();

        const res  = await POST(makeRequest({ token: { $ne: null } }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("tampered token: returns 400 and deletes nothing", async () => {
        setSession();
        setUser();
        const [tokenBody, sig] = validToken().split(".");
        const tampered = `${tokenBody}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;

        const res  = await POST(makeRequest({ token: tampered }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Confirmation link invalid");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("expired token: returns 400 and deletes nothing", async () => {
        setSession();
        setUser();
        const now = vi.spyOn(Date, "now");
        try {
            now.mockReturnValue(1_000_000);
            const token = validToken();
            now.mockReturnValue(1_000_000 + DELETE_TOKEN_TTL_MS + 1);

            const res  = await POST(makeRequest({ token }));
            const body = await res.json();

            expect(res.status).toBe(400);
            expect(body.error).toBe("Confirmation link expired");
            expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
        } finally {
            now.mockRestore();
        }
    });

    it("token issued for another user: returns 400 and deletes nothing", async () => {
        setSession();
        setUser();
        const foreignToken = buildDeleteToken("another_user", USER_EMAIL);

        const res  = await POST(makeRequest({ token: foreignToken }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Confirmation link is for another account");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("account email changed after the link was sent: old token is rejected", async () => {
        setSession();
        const token = validToken();
        setUser("changed@example.com");

        const res  = await POST(makeRequest({ token }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Confirmation link invalid");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    // 6. Valid token ───────────────────────────────────────

    it("valid token: returns 200 { success: true }", async () => {
        setSession();
        setUser();
        setTxSuccess();
        vi.mocked(sendEmail).mockResolvedValue(undefined as any);

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ success: true });
    });

    it("confirming again after the account is gone: returns 401, deletes nothing", async () => {
        setSession();
        vi.mocked(prisma.user.findUnique).mockResolvedValue(null);

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(401);
        expect(body.error).toBe("Unauthorized");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("exposes POST only — opening a link (GET) can never delete an account", () => {
        expect(Object.keys(route)).toEqual(["POST"]);
    });

    // 9. Transaction is used ───────────────────────────────────────────────────

    it("successful delete: wraps deletion in prisma.$transaction", async () => {
        setSession();
        setUser();
        setTxSuccess();
        vi.mocked(sendEmail).mockResolvedValue(undefined as any);

        await POST(makeRequest({ token: validToken() }));

        expect(vi.mocked(prisma.$transaction)).toHaveBeenCalledOnce();
    });

    it("successful delete: transaction callback deletes by session user id", async () => {
        setSession();
        setUser();
        const txDelete = setTxSuccess();
        vi.mocked(sendEmail).mockResolvedValue(undefined as any);

        await POST(makeRequest({ token: validToken() }));

        expect(txDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
    });

    // 10. Deletion failure — generic error only ───────────────────────────────

    it("transaction throws: returns 500 with generic error message only", async () => {
        setSession();
        setUser();
        setTxFailure();

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(500);
        expect(body.error).toBe("Deletion failed");
    });

    it("transaction throws: raw DB error details do not appear in response", async () => {
        setSession();
        setUser();
        setTxFailure();

        const res  = await POST(makeRequest({ token: validToken() }));
        const text = await res.text();

        expect(text).not.toContain("DB error");
        expect(text).not.toContain("Unique constraint");
        expect(text).not.toContain("internal details");
    });

    // 11. Email failure does NOT fail the deletion response ───────────────────

    it("email send fails: deletion still returns 200 { success: true }", async () => {
        setSession();
        setUser();
        setTxSuccess();
        vi.mocked(sendEmail).mockRejectedValue(new Error("SMTP connection refused"));

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ success: true });
    });

    it("the notice is refused by the mail server: the log gets the kind of the failure - never the error itself, which holds the address of the deleted account", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        setSession();
        setUser();
        setTxSuccess();
        const address = "deleted.person@example.com";
        vi.mocked(sendEmail).mockRejectedValue(Object.assign(
            new Error(`Can't send mail - all recipients were rejected: 550 5.1.1 <${address}>: Recipient address rejected`),
            { code: "EENVELOPE", responseCode: 550, command: "RCPT TO", response: `550 5.1.1 <${address}>`, rejected: [address], rejectedErrors: [new Error(address)] },
        ));

        const res = await POST(makeRequest({ token: validToken() }));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });
        // One string. No object is handed to the console.
        expect(log.mock.calls).toEqual([
            ["[account/delete] Failed to send deletion email: EENVELOPE 550 at RCPT TO (not accepted by the mail server)"],
        ]);
        log.mockRestore();
    });

    it("it is not known whether the notice left: the deletion stands, and nothing is sent a second time", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        setSession();
        setUser();
        setTxSuccess();
        vi.mocked(sendEmail).mockRejectedValue(Object.assign(new Error("Timeout"), { code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT", command: "CONN" }));

        const res = await POST(makeRequest({ token: validToken() }));

        expect(res.status).toBe(200);
        expect(vi.mocked(sendEmail)).toHaveBeenCalledTimes(1);
        expect(log.mock.calls).toEqual([
            ["[account/delete] Failed to send deletion email: ETIMEDOUT SOCKET_TIMEOUT at CONN (result unknown - the email may still arrive)"],
        ]);
        log.mockRestore();
    });

    // 12. Email not sent when session has no email ────────────────────────────

    it("session without email: sendEmail is never called", async () => {
        setSession({ email: null });
        setUser();
        setTxSuccess();

        await POST(makeRequest({ token: validToken() }));

        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    // 13. Email sent only after successful deletion ────────────────────────────

    it("deletion fails: sendEmail is never called", async () => {
        setSession();
        setUser();
        setTxFailure();

        await POST(makeRequest({ token: validToken() }));

        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });
});

// ── the session cookie: removed only after the account really is gone ────────

describe("POST /api/account/delete - the session cookie", () => {
    const PLAIN   = "next-auth.session-token=abc";
    const names   = (res: Response) => res.headers.getSetCookie().map((c) => c.split("=")[0]).sort();

    it("successful deletion: the answer removes the session cookie - the page needs no sign-out step", async () => {
        setSession();
        setUser();
        setTxSuccess();

        const res = await POST(makeRequest({ token: validToken() }, PLAIN));

        expect(res.status).toBe(200);
        const [instruction] = res.headers.getSetCookie();
        expect(res.headers.getSetCookie()).toHaveLength(1);
        expect(instruction).toMatch(/^next-auth\.session-token=;/);
        expect(instruction).toMatch(/Max-Age=0/i);
        expect(instruction).toMatch(/HttpOnly/i);
    });

    it("the cookie is removed AFTER the deletion, never before it", async () => {
        setSession();
        setUser();
        const order: string[] = [];
        vi.mocked(prisma.$transaction).mockImplementation(async (fn: any) => {
            await fn({ user: { delete: async () => { order.push("deleted"); } } });
        });

        const res = await POST(makeRequest({ token: validToken() }, PLAIN));
        order.push(res.headers.getSetCookie().length > 0 ? "cookie removed" : "cookie kept");

        expect(order).toEqual(["deleted", "cookie removed"]);
    });

    it("https: the __Secure- cookie is removed, by an instruction marked Secure", async () => {
        setSession();
        setUser();
        setTxSuccess();

        const res = await POST(makeRequest({ token: validToken() }, "__Secure-next-auth.session-token=abc"));

        const [instruction] = res.headers.getSetCookie();
        expect(instruction).toMatch(/^__Secure-next-auth\.session-token=;/);
        expect(instruction).toMatch(/;\s*Secure/i);
    });

    it("a token split into chunks: every chunk is removed, plain and https alike", async () => {
        setSession();
        setUser();
        setTxSuccess();

        const res = await POST(makeRequest(
            { token: validToken() },
            "next-auth.session-token.0=a; next-auth.session-token.1=b; __Secure-next-auth.session-token.0=c; __Secure-next-auth.session-token.1=d",
        ));

        expect(names(res)).toEqual([
            "__Secure-next-auth.session-token.0",
            "__Secure-next-auth.session-token.1",
            "next-auth.session-token.0",
            "next-auth.session-token.1",
        ]);
    });

    it("no other cookie is touched", async () => {
        setSession();
        setUser();
        setTxSuccess();

        const res = await POST(makeRequest({ token: validToken() }, `${PLAIN}; next-auth.csrf-token=t; next-auth.callback-url=u; theme=dark`));

        expect(names(res)).toEqual(["next-auth.session-token"]);
    });

    it("the deletion email failing does not stop the cookie from being removed", async () => {
        setSession();
        setUser();
        setTxSuccess();
        vi.mocked(sendEmail).mockRejectedValue(new Error("smtp down"));
        const error = vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await POST(makeRequest({ token: validToken() }, PLAIN));

        expect(res.status).toBe(200);
        expect(names(res)).toEqual(["next-auth.session-token"]);
        error.mockRestore();
    });

    // Everything that is not a completed deletion leaves the cookie alone:
    // the session has not ended, so nothing may look like a sign-out.
    it.each([
        ["the deletion itself fails (500)", 500, () => { setSession(); setUser(); setTxFailure(); return { token: validToken() }; }],
        ["no session (401)",                401, () => { vi.mocked(getServerSession).mockResolvedValue(null); return { token: validToken() }; }],
        ["the account row is already gone (401)", 401, () => { setSession(); vi.mocked(prisma.user.findUnique).mockResolvedValue(null); return { token: validToken() }; }],
        ["no token (400)",                  400, () => { setSession(); setUser(); return {}; }],
        ["a tampered token (400)",          400, () => { setSession(); setUser(); return { token: validToken() + "x" }; }],
        ["a token for another account (400)", 400, () => { setSession(); setUser(); return { token: buildDeleteToken("user_other", USER_EMAIL) }; }],
    ] as const)("%s: no cookie is removed", async (_name, status, arrange) => {
        const body = arrange();

        const res = await POST(makeRequest(body, PLAIN));

        expect(res.status).toBe(status);
        expect(res.headers.getSetCookie()).toEqual([]);
    });

    it("a request from another site (403): no cookie is removed", async () => {
        vi.mocked(isSameOrigin).mockReturnValue(false);

        const res = await POST(makeRequest({ token: validToken() }, PLAIN));

        expect(res.status).toBe(403);
        expect(res.headers.getSetCookie()).toEqual([]);
    });
});

// ── the database does not answer: nothing is deleted, nothing has ended ──────

describe("POST /api/account/delete - the session could not be checked", () => {
    beforeEach(() => {
        vi.mocked(getServerSession).mockResolvedValue(null);
        vi.mocked(readSessionState).mockResolvedValue({ status: "unavailable" });
    });

    it("answers 503 'temporarily unavailable' - not 401 'no session': the session has not ended", async () => {
        const res = await POST(makeRequest({ token: validToken() }, "next-auth.session-token=abc"));

        expect(res.status).toBe(503);
        expect(res.headers.get("retry-after")).toBe("30");
        expect(await res.json()).toEqual({ error: "Service temporarily unavailable" });
    });

    it("deletes nothing, sends no email, and leaves the cookie alone", async () => {
        const res = await POST(makeRequest({ token: validToken() }, "next-auth.session-token=abc"));

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
        expect(res.headers.getSetCookie()).toEqual([]);
    });

    it("a session that really has ended is still answered 401", async () => {
        vi.mocked(readSessionState).mockResolvedValue({ status: "invalid" });

        const res = await POST(makeRequest({ token: validToken() }, "next-auth.session-token=abc"));

        expect(res.status).toBe(401);
        expect(res.headers.getSetCookie()).toEqual([]);
    });
});
