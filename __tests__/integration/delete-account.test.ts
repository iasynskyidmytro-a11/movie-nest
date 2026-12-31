import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { ORIGIN, signedInAs, notSignedIn, jsonRequest } from "../helpers/route-call";

vi.mock("next-auth",               () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth",              () => ({ authOptions: {} }));
vi.mock("@/lib/prisma",            () => ({
    prisma: {
        user:         { findUnique: vi.fn() },
        $transaction: vi.fn(),
        $queryRaw:    vi.fn(),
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
// The limit on emails is the real one, counted in memory; a test can answer in its place.
const site = vi.hoisted(() => ({ limit: 1000 }));
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    mailDailyLimit:  () => site.limit,
}));
vi.mock("@/lib/mail-budget", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/mail-budget")>();
    return { ...actual, reserveEmail: vi.fn(actual.reserveEmail) };
});
vi.mock("@/lib/auth/session-state", () => ({ readSessionState: vi.fn() }));
vi.mock("fs", () => ({
    default: { readFileSync: vi.fn().mockReturnValue("<html>deleted [footer-year]</html>") },
}));

import * as route from "@/app/api/account/delete/route";
import { prisma } from "@/lib/prisma";
import { isSameOrigin } from "@/lib/request-security";
import { reserveEmail } from "@/lib/mail-budget";
import { sendEmail } from "@/lib/mailer";
import { RateLimitUnavailableError } from "@/lib/rate-limit";
import { buildDeleteToken, DELETE_TOKEN_TTL_MS } from "@/lib/auth/delete-token";
import { readSessionState } from "@/lib/auth/session-state";

const { POST } = route;

const USER_ID    = "user_test_123";
const USER_EMAIL = "user@example.com";

const makeRequest = (body: object | null, cookie?: string) =>
    jsonRequest("POST", "/api/account/delete", body, cookie ? { cookie } : {});

// Deletion is confirmed with the signed token from the confirmation email.
// The route reads only the account's email: what the database has for it,
// or no row when the account is gone.
function setUser(email: string | null) {
    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue(email === null ? null : { email });
}

function validToken() {
    return buildDeleteToken(USER_ID, USER_EMAIL);
}

const TRANSACTION_ID = "7421";

/**
 * A transaction whose client can delete a user and tell its own id, and
 * nothing else: hence the cast. With `lost`, its statements run and the app
 * then gets that error in place of the answer to COMMIT.
 */
function transactionDeletes(deleteUser: () => Promise<unknown>, lost?: Error) {
    vi.mocked(prisma.$transaction).mockImplementation(async (body) => {
        const result = await body({
            user:      { delete: deleteUser },
            $queryRaw: () => Promise.resolve([{ id: TRANSACTION_ID }]),
        } as unknown as Prisma.TransactionClient);
        if (lost) throw lost;
        return result;
    });
}

/**
 * What the database answers after a transaction that ended in an error: is the
 * row of the account there, and what became of a transaction. An Error is a
 * question that got no answer. The list returned holds the questions as they
 * came, with the values that were sent beside the statement.
 */
function databaseSays(account: "there" | "gone" | Error, transaction?: string | null | Error) {
    const asked: Array<[string, ...unknown[]]> = [];
    const reply = (rows: unknown[] | Error) => (rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows));
    vi.mocked(prisma.$queryRaw).mockImplementation(((statement: TemplateStringsArray, ...values: unknown[]) => {
        const sql = statement.join("?");
        if (sql.includes('FROM "User"')) {
            asked.push(["account", ...values]);
            return reply(account instanceof Error ? account : account === "there" ? [{ id: USER_ID }] : []);
        }
        if (sql.includes("pg_xact_status(")) {
            asked.push(["transaction", ...values]);
            return reply(transaction instanceof Error ? transaction : [{ status: transaction }]);
        }
        throw new Error(`a statement this file does not know: ${sql}`);
    }) as unknown as typeof prisma.$queryRaw);
    return asked;
}

function setTxSuccess() {
    const txUserDelete = vi.fn().mockResolvedValue(undefined);
    transactionDeletes(txUserDelete);
    return txUserDelete;
}

function setTxFailure() {
    vi.mocked(prisma.$transaction).mockRejectedValue(
        new Error("DB error: Unique constraint failed — internal details")
    );
}

beforeAll(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-32-chars-long-enough!");
});

afterAll(() => {
    vi.unstubAllEnvs();
});

// Unless a test says otherwise: a signed-in user asks from the app's own
// pages, the account exists under the address of the session - also after a
// transaction that failed - and the email after the deletion is sent.
beforeEach(() => {
    vi.clearAllMocks();
    site.limit = 1000;
    signedInAs(USER_ID, { email: USER_EMAIL });
    setUser(USER_EMAIL);
    databaseSays("there");
    vi.mocked(isSameOrigin).mockReturnValue(true);
    vi.mocked(readSessionState).mockResolvedValue({ status: "none" });
    vi.mocked(sendEmail).mockResolvedValue(undefined);
});

describe("POST /api/account/delete", () => {
    it("cross-origin request: returns 403 Forbidden", async () => {
        vi.mocked(isSameOrigin).mockReturnValue(false);

        const res = await POST(makeRequest({ token: "any" }));

        expect(res.status).toBe(403);
    });

    it("no session: returns 401 Unauthorized", async () => {
        notSignedIn();

        const res  = await POST(makeRequest({ token: "any" }));
        const body = await res.json();

        expect(res.status).toBe(401);
        expect(body.error).toBe("Unauthorized");
    });

    it("malformed JSON body: returns 400 Invalid request body", async () => {
        const res  = await POST(new NextRequest(`${ORIGIN}/api/account/delete`, {
            method:  "POST",
            headers: { "Content-Type": "application/json" },
            body:    "not{{json",
        }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Invalid request body");
    });

    it("a typed password instead of the emailed token: returns 400 and deletes nothing", async () => {
        const res  = await POST(makeRequest({ password: "whatever-it-was" }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it.each([["no token", {}], ["a body that is null", null]])("%s: returns 400 and deletes nothing", async (_name, sent) => {
        const res  = await POST(makeRequest(sent));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("legacy typed DELETE confirmation: no longer accepted", async () => {
        const res  = await POST(makeRequest({ confirmation: "DELETE" }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("non-string token: returns 400", async () => {
        const res  = await POST(makeRequest({ token: { $ne: null } }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Email confirmation required");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("tampered token: returns 400 and deletes nothing", async () => {
        const [tokenBody, sig] = validToken().split(".");
        const tampered = `${tokenBody}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;

        const res  = await POST(makeRequest({ token: tampered }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Confirmation link invalid");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("expired token: returns 400 and deletes nothing", async () => {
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
        const foreignToken = buildDeleteToken("another_user", USER_EMAIL);

        const res  = await POST(makeRequest({ token: foreignToken }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Confirmation link is for another account");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("account email changed after the link was sent: old token is rejected", async () => {
        const token = validToken();
        setUser("changed@example.com");

        const res  = await POST(makeRequest({ token }));
        const body = await res.json();

        expect(res.status).toBe(400);
        expect(body.error).toBe("Confirmation link invalid");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("valid token: returns 200 { success: true }", async () => {
        setTxSuccess();

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ success: true });
    });

    it("confirming again after the account is gone: returns 401, deletes nothing", async () => {
        setUser(null);

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(401);
        expect(body.error).toBe("Unauthorized");
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("exposes POST only — opening a link (GET) can never delete an account", () => {
        expect(Object.keys(route)).toEqual(["POST"]);
    });

    it("successful delete: wraps deletion in prisma.$transaction", async () => {
        setTxSuccess();

        await POST(makeRequest({ token: validToken() }));

        expect(vi.mocked(prisma.$transaction)).toHaveBeenCalledOnce();
    });

    it("successful delete: transaction callback deletes by session user id", async () => {
        const txDelete = setTxSuccess();

        await POST(makeRequest({ token: validToken() }));

        expect(txDelete).toHaveBeenCalledWith({ where: { id: USER_ID } });
    });

    it("transaction throws: returns 500 with generic error message only", async () => {
        setTxFailure();

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(500);
        expect(body.error).toBe("Deletion failed");
    });

    it("transaction throws: raw DB error details do not appear in response", async () => {
        setTxFailure();

        const res  = await POST(makeRequest({ token: validToken() }));
        const text = await res.text();

        expect(text).not.toContain("DB error");
        expect(text).not.toContain("Unique constraint");
        expect(text).not.toContain("internal details");
    });

    it("email send fails: deletion still returns 200 { success: true }", async () => {
        setTxSuccess();
        vi.mocked(sendEmail).mockRejectedValue(new Error("SMTP connection refused"));

        const res  = await POST(makeRequest({ token: validToken() }));
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ success: true });
    });

    it("the notice is refused by the mail server: the log gets the kind of the failure - never the error itself, which holds the address of the deleted account", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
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

    it.each([
        ["another address", { email: "from-the-sign-in@example.com" }],
        ["no address",      { email: null }],
    ])("the session holds %s: the notice goes to the address the account has in the database", async (_name, inSession) => {
        signedInAs(USER_ID, inSession);
        setTxSuccess();

        await POST(makeRequest({ token: validToken() }));

        expect(vi.mocked(sendEmail).mock.calls.map(([mail]) => mail.to)).toEqual([USER_EMAIL]);
    });

    it.each([
        ["the site sends no emails",        () => { site.limit = 0; },                                                                                              "the site sends no more emails for now"],
        ["the limit cannot be checked",     () => { vi.mocked(reserveEmail).mockRejectedValueOnce(new RateLimitUnavailableError("consume", new Error("down"))); }, "the limit on emails could not be checked"],
    ])("%s: the account is deleted and the cookie removed all the same - no notice, one line in the log", async (_what, close, reason) => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        const deleted = setTxSuccess();
        close();

        const res = await POST(makeRequest({ token: validToken() }, "next-auth.session-token=abc"));

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });
        expect(res.headers.getSetCookie()).toHaveLength(1);
        expect(deleted).toHaveBeenCalledTimes(1);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
        expect(log.mock.calls).toEqual([[`[account/delete] Deletion email not sent: ${reason}`]]);
        log.mockRestore();
    });

    it("deletion fails: no place is taken for a notice, and none is sent", async () => {
        setTxFailure();

        await POST(makeRequest({ token: validToken() }));

        expect(vi.mocked(reserveEmail)).not.toHaveBeenCalled();
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });
});

// ── the session cookie: removed only after the account really is gone ────────

describe("POST /api/account/delete - the session cookie", () => {
    const PLAIN   = "next-auth.session-token=abc";
    const names   = (res: Response) => res.headers.getSetCookie().map((c) => c.split("=")[0]).sort();

    it("successful deletion: the answer removes the session cookie - the page needs no sign-out step", async () => {
        setTxSuccess();

        const res = await POST(makeRequest({ token: validToken() }, PLAIN));

        expect(res.status).toBe(200);
        const [instruction] = res.headers.getSetCookie();
        expect(res.headers.getSetCookie()).toHaveLength(1);
        expect(instruction).toMatch(/^next-auth\.session-token=;/);
        expect(instruction).toMatch(/Max-Age=0/i);
        expect(instruction).toMatch(/HttpOnly/i);
    });

    // That the cookie is never removed WITHOUT a deletion is shown by the failures below
    // (a deletion that fails leaves the cookie); here: a deletion that succeeds removes it.
    it("a deletion that succeeds: the row is deleted, and the answer removes the cookie", async () => {
        const order: string[] = [];
        transactionDeletes(async () => { order.push("deleted"); });

        const res = await POST(makeRequest({ token: validToken() }, PLAIN));
        order.push(res.headers.getSetCookie().length > 0 ? "cookie removed" : "cookie kept");

        expect(order).toEqual(["deleted", "cookie removed"]);
    });

    it("https: the __Secure- cookie is removed, by an instruction marked Secure", async () => {
        setTxSuccess();

        const res = await POST(makeRequest({ token: validToken() }, "__Secure-next-auth.session-token=abc"));

        const [instruction] = res.headers.getSetCookie();
        expect(instruction).toMatch(/^__Secure-next-auth\.session-token=;/);
        expect(instruction).toMatch(/;\s*Secure/i);
    });

    it("a token split into chunks: every chunk is removed, plain and https alike", async () => {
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
        setTxSuccess();

        const res = await POST(makeRequest({ token: validToken() }, `${PLAIN}; next-auth.csrf-token=t; next-auth.callback-url=u; theme=dark`));

        expect(names(res)).toEqual(["next-auth.session-token"]);
    });

    it("the deletion email failing does not stop the cookie from being removed", async () => {
        setTxSuccess();
        vi.mocked(sendEmail).mockRejectedValue(new Error("smtp down"));
        const error = vi.spyOn(console, "error").mockImplementation(() => {});

        const res = await POST(makeRequest({ token: validToken() }, PLAIN));

        expect(res.status).toBe(200);
        expect(names(res)).toEqual(["next-auth.session-token"]);
        error.mockRestore();
    });

    // Every answer but the success leaves the cookie alone: only a deletion
    // that this answer confirms may look like a sign-out.
    it.each([
        ["the deletion itself fails (500)", 500, () => { setTxFailure(); return { token: validToken() }; }],
        ["no session (401)",                401, () => { notSignedIn(); return { token: validToken() }; }],
        ["the account row is already gone (401)", 401, () => { setUser(null); return { token: validToken() }; }],
        ["no token (400)",                  400, () => ({})],
        ["a tampered token (400)",          400, () => ({ token: validToken() + "x" })],
        ["a token for another account (400)", 400, () => ({ token: buildDeleteToken("user_other", USER_EMAIL) })],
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

// ── the transaction ends in an error: the answer follows the database ────────

describe("POST /api/account/delete - the transaction ends in an error", () => {
    const COOKIE   = "next-auth.session-token=abc";
    const LOST     = Object.assign(new Error(`Server has closed the connection. ${USER_EMAIL}`), { name: "PrismaClientUnknownRequestError" });
    const NO_ROW   = new Error("No record was found for a delete.");
    const SILENT   = Object.assign(new Error("Can't reach database server at db.internal.example"), { name: "PrismaClientInitializationError" });
    const FAILED   = { status: 500, body: { error: "Deletion failed" } };
    const NO_ONE   = { status: 401, body: { error: "Unauthorized" } };
    const there     = (kind: string) => [`[account/delete] a deletion is not confirmed: the account is still there: ${kind}`];
    const noEnd     = ["[account/delete] a deletion is not confirmed: its transaction has no known end: PrismaClientUnknownRequestError"];
    const notAsked  = ["[account/delete] a deletion is not confirmed: the database could not be asked: PrismaClientUnknownRequestError"];

    // How far the app's own transaction came before the error.
    const deletedAndLost = () => transactionDeletes(() => Promise.resolve({ id: USER_ID }), LOST);
    const foundNoRow     = () => transactionDeletes(() => Promise.reject(NO_ROW));
    const neverStarted   = () => vi.mocked(prisma.$transaction).mockRejectedValue(SILENT);

    // What may be asked, and with which value.
    const ACCOUNT     = ["account", USER_ID];
    const TRANSACTION = ["transaction", TRANSACTION_ID];

    async function confirm() {
        const res = await POST(makeRequest({ token: validToken() }, COOKIE));
        return { status: res.status, body: await res.json(), cookies: res.headers.getSetCookie().map((instruction) => instruction.split("=")[0]) };
    }

    it("the answer to COMMIT is lost, and the database has carried the deletion out: 200, the cookie is removed, one notice", async () => {
        deletedAndLost();
        const asked = databaseSays("gone", "committed");

        const answer = await confirm();

        expect(answer).toEqual({ status: 200, body: { success: true }, cookies: ["next-auth.session-token"] });
        expect(vi.mocked(sendEmail).mock.calls.map(([mail]) => mail.to)).toEqual([USER_EMAIL]);
        expect(asked).toEqual([ACCOUNT, TRANSACTION]);
    });

    it.each([
        // The account is gone, but not by this request: like a confirmation after the deletion.
        ["another request was first, the delete found no row",             foundNoRow,     "gone",  undefined,     NO_ONE, [ACCOUNT], []],
        ["the transaction never started, another request deleted",         neverStarted,   "gone",  undefined,     NO_ONE, [ACCOUNT], []],
        ["the delete was rolled back, another request deleted",            deletedAndLost, "gone",  "aborted",     NO_ONE, [ACCOUNT, TRANSACTION], []],
        // The account is there: nothing was deleted, whoever asks.
        ["the delete was rolled back, the account is there",               deletedAndLost, "there", undefined,     FAILED, [ACCOUNT], there("PrismaClientUnknownRequestError")],
        ["the transaction never started, the account is there",            neverStarted,   "there", undefined,     FAILED, [ACCOUNT], there("PrismaClientInitializationError P1001 - the database server cannot be reached")],
        // Nobody can say who deleted, or whether anything was: never a success.
        ["the account is gone, the transaction is too old to be known",    deletedAndLost, "gone",  null,          FAILED, [ACCOUNT, TRANSACTION], noEnd],
        ["the account is gone, the transaction is said to be in progress", deletedAndLost, "gone",  "in progress", FAILED, [ACCOUNT, TRANSACTION], noEnd],
        ["the account is gone, the question about the transaction fails",  deletedAndLost, "gone",  SILENT,        FAILED, [ACCOUNT, TRANSACTION], notAsked],
        ["the question about the account fails",                           deletedAndLost, SILENT,  undefined,     FAILED, [ACCOUNT], notAsked],
    ] as const)("%s: no success, no cookie is removed, no notice; the log says what is not known, and nothing about whom", async (_what, transactionEnds, account, transaction, expected, questions, lines) => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        transactionEnds();
        const asked = databaseSays(account, transaction);

        const answer = await confirm();

        const logged = log.mock.calls.map((call) => call.map(String));
        log.mockRestore();
        expect(answer).toEqual({ ...expected, cookies: [] });
        expect(logged).toEqual(lines.map((line) => [line]));
        expect(asked).toEqual(questions);
        expect(vi.mocked(reserveEmail)).not.toHaveBeenCalled();
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });
});

// ── the session could not be checked: nothing is deleted, no end is claimed ──

describe("POST /api/account/delete - the session could not be checked", () => {
    beforeEach(() => {
        notSignedIn();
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
