import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Module mocks (hoisted) ────────────────────────────────────────────────────

vi.mock("next-auth",               () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth",              () => ({ authOptions: {} }));
vi.mock("@/lib/prisma",            () => ({
    prisma: {
        user:         { findUnique: vi.fn(), delete: vi.fn() },
        $transaction: vi.fn(),
    },
}));
vi.mock("@/lib/request-security",  () => ({
    isSameOrigin:      vi.fn(),
    forbiddenResponse: vi.fn(() => new Response('{"error":"Forbidden"}', {
        status: 403, headers: { "Content-Type": "application/json" },
    })),
}));
// What the limit answers is the test's to say: null (go on), the 429, or
// the 503 of a limit that could not be checked. How the real limiter gets
// to these three: __tests__/unit/rate-limit.test.ts.
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: vi.fn(), limitRefusalReturnable: vi.fn() }));
// Only the sending is replaced: what a failure is called, and what may be
// said about it in a log, is the real code of lib/mailer.ts.
vi.mock("@/lib/mailer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/mailer")>()),
    sendEmail: vi.fn(),
}));
vi.mock("fs", () => ({
    default: {
        readFileSync: vi.fn().mockReturnValue(
            '<html><a href="[confirm-link]">confirm</a> [confirm-link] [footer-year]</html>',
        ),
    },
}));

import * as route from "@/app/api/account/delete/request/route";
import { getServerSession } from "next-auth";
import { prisma } from "@/lib/prisma";
import { isSameOrigin } from "@/lib/request-security";
import { limitRefusal, limitRefusalReturnable } from "@/lib/rate-limit";
import { sendEmail, MailSendError } from "@/lib/mailer";
import { verifyDeleteToken } from "@/lib/auth/delete-token";

const { POST } = route;

// ── Constants ─────────────────────────────────────────────────────────────────

const BASE_URL   = "http://localhost:3000";
const USER_ID    = "user_test_123";
const USER_EMAIL = "user@example.com";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeRequest() {
    return new NextRequest(`${BASE_URL}/api/account/delete/request`, { method: "POST" });
}

function setSession() {
    vi.mocked(getServerSession).mockResolvedValue({
        user: { id: USER_ID, email: "stale-session-address@example.com" },
    } as any);
}

function setUser(user: { email: string } | null) {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(user as any);
}

function sentMail() {
    return vi.mocked(sendEmail).mock.calls[0][0];
}

function tokenFromLink(text: string): string {
    const match = text.match(/\/settings\/delete-account\?token=([^\s"<]+)/);
    if (!match) throw new Error("no confirmation link in: " + text);
    return decodeURIComponent(match[1]);
}

// ── Environment ───────────────────────────────────────────────────────────────

beforeAll(() => {
    process.env.NEXTAUTH_URL    = BASE_URL;
    process.env.NEXTAUTH_SECRET = "test-secret-32-chars-long-enough!";
});

afterAll(() => {
    delete process.env.NEXTAUTH_URL;
    delete process.env.NEXTAUTH_SECRET;
});

/** The right to give the mailbox's request back, as the limiter hands it out with a counted request. */
const giveBack = vi.fn(async (): Promise<"given_back" | "not_given_back"> => "given_back");

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isSameOrigin).mockReturnValue(true);
    vi.mocked(limitRefusal).mockResolvedValue(null);
    // The mailbox's limit is asked in its returnable form: the same question,
    // put to the same stand-in - with the right when the request was counted.
    vi.mocked(limitRefusalReturnable).mockImplementation(async (key, limit, windowMs) => {
        const refusal = await limitRefusal(key, limit, windowMs);
        return { refusal, giveBack: refusal ? null : giveBack };
    });
    vi.mocked(sendEmail).mockResolvedValue(undefined as any);
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /api/account/delete/request", () => {

    it("exposes POST only — the email cannot be triggered by a GET", () => {
        expect(Object.keys(route)).toEqual(["POST"]);
    });

    it("cross-origin request: returns 403 and sends nothing", async () => {
        vi.mocked(isSameOrigin).mockReturnValue(false);

        const res = await POST(makeRequest());

        expect(res.status).toBe(403);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("no session: returns 401 Unauthorized", async () => {
        vi.mocked(getServerSession).mockResolvedValue(null);

        const res  = await POST(makeRequest());
        const body = await res.json();

        expect(res.status).toBe(401);
        expect(body.error).toBe("Unauthorized");
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("session of an already deleted user: returns 401", async () => {
        setSession();
        setUser(null);

        const res = await POST(makeRequest());

        expect(res.status).toBe(401);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the password column is not read: every account gets the email", async () => {
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(sendEmail).mockResolvedValue(undefined as any);

        const res = await POST(makeRequest());

        expect(res.status).toBe(200);
        expect(vi.mocked(prisma.user.findUnique)).toHaveBeenCalledWith({
            where:  { id: USER_ID },
            select: { email: true },
        });
        expect(vi.mocked(sendEmail)).toHaveBeenCalledOnce();
    });

    it("rate limit exceeded: returns 429 and sends nothing", async () => {
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(limitRefusal).mockResolvedValue(new Response('{"error":"Too many requests. Please try again later."}', { status: 429, headers: { "Content-Type": "application/json" } }) as any);

        const res = await POST(makeRequest());

        expect(res.status).toBe(429);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the limit could not be checked: returns 503 with the neutral sentence and sends nothing", async () => {
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(limitRefusal).mockResolvedValue(new Response('{"error":"Temporarily unavailable. Please try again later."}', { status: 503, headers: { "Content-Type": "application/json" } }) as any);

        const res = await POST(makeRequest());

        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ error: "Temporarily unavailable. Please try again later." });
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("limits to 3 emails per hour, keyed by user id", async () => {
        setSession();
        setUser({ email: USER_EMAIL });

        await POST(makeRequest());

        expect(vi.mocked(limitRefusal)).toHaveBeenCalledWith(
            { scope: "delete-request:user", id: USER_ID }, 3, 60 * 60 * 1000,
        );
    });

    it("returns 200 and emails the address stored in the database", async () => {
        setSession();
        setUser({ email: USER_EMAIL });

        const res  = await POST(makeRequest());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ ok: true });
        expect(vi.mocked(sendEmail)).toHaveBeenCalledOnce();
        expect(sentMail().to).toBe(USER_EMAIL);
    });

    it("the emailed link carries a token that verifies for this user and email", async () => {
        setSession();
        setUser({ email: USER_EMAIL });

        await POST(makeRequest());

        const mail = sentMail();
        expect(mail.html).toContain(`${BASE_URL}/settings/delete-account?token=`);
        expect(mail.html).not.toContain("[confirm-link]");
        expect(mail.html).not.toContain("[footer-year]");

        const htmlToken = tokenFromLink(mail.html);
        const textToken = tokenFromLink(mail.text!);
        expect(textToken).toBe(htmlToken);
        expect(verifyDeleteToken(htmlToken, { userId: USER_ID, email: USER_EMAIL }))
            .toEqual({ valid: true });
    });

    it("email send fails: returns 502 and the account is untouched", async () => {
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(sendEmail).mockRejectedValue(new Error("SMTP connection refused"));

        const res  = await POST(makeRequest());
        const text = await res.text();

        expect(res.status).toBe(502);
        expect(JSON.parse(text)).toEqual({ error: "Email failed" });
        expect(text).not.toContain("SMTP");
        expect(vi.mocked(prisma.user.delete)).not.toHaveBeenCalled();
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });

    it("never deletes anything, even on success", async () => {
        setSession();
        setUser({ email: USER_EMAIL });

        await POST(makeRequest());

        expect(vi.mocked(prisma.user.delete)).not.toHaveBeenCalled();
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });
});

// ── One mailbox, whichever account asks ─────────────────────
//
// The limit of three confirmation emails an hour belonged to the ACCOUNT
// only. An account that is deleted and made again for the same address has
// a new id - and had a new three. Now the mailbox has a limit of its own.

describe("POST /api/account/delete/request - the limit per mailbox", () => {
    const HOUR = 60 * 60 * 1000;
    const keysAsked = () => vi.mocked(limitRefusal).mock.calls.map((call) => call[0]);
    const refusal = (status: number, error: string) =>
        new Response(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json" } });

    it("two limits are asked, in this order: the account, then the mailbox - three an hour each", async () => {
        setSession();
        setUser({ email: USER_EMAIL });

        await POST(makeRequest());

        expect(vi.mocked(limitRefusal).mock.calls).toEqual([
            [{ scope: "delete-request:user",  id: USER_ID },    3, HOUR],
            [{ scope: "delete-request:email", id: USER_EMAIL }, 3, HOUR],
        ]);
    });

    it("the mailbox is the account's own address from the database - not what the session says", async () => {
        setSession();                                       // the session carries a stale address
        setUser({ email: "Real.Address@Example.com" });

        await POST(makeRequest());

        expect(keysAsked()[1]).toEqual({ scope: "delete-request:email", id: "real.address@example.com" });
    });

    it.each([
        ["person+shop@proton.me",   "person@proton.me"],
        ["John.Doe+x@gmail.com",    "johndoe@gmail.com"],
        ["person+tag@outlook.com",  "person+tag@outlook.com"],
    ])("it is counted under the form of the address the limits use: %s -> %s", async (address, key) => {
        setSession();
        setUser({ email: address });

        await POST(makeRequest());

        expect(keysAsked()[1]).toEqual({ scope: "delete-request:email", id: key });
        // The email itself goes to the account's address as it is.
        expect(sentMail().to).toBe(address);
    });

    it("an account made again for the same address: a new id, the SAME mailbox key", async () => {
        setUser({ email: USER_EMAIL });
        const seen: unknown[] = [];
        for (const id of ["account_first", "account_made_again"]) {
            vi.mocked(getServerSession).mockResolvedValue({ user: { id, email: USER_EMAIL } } as any);
            vi.mocked(limitRefusal).mockClear();
            await POST(makeRequest());
            seen.push(keysAsked());
        }

        expect(seen).toEqual([
            [{ scope: "delete-request:user", id: "account_first" },      { scope: "delete-request:email", id: USER_EMAIL }],
            [{ scope: "delete-request:user", id: "account_made_again" }, { scope: "delete-request:email", id: USER_EMAIL }],
        ]);
    });

    it("the mailbox's limit refuses: 429, and no email is sent", async () => {
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(limitRefusal)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(refusal(429, "Too many requests. Please try again later.") as any);

        const res = await POST(makeRequest());

        expect(res.status).toBe(429);
        expect(await res.json()).toEqual({ error: "Too many requests. Please try again later." });
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the mailbox's limit cannot be checked: 503, and no email is sent", async () => {
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(limitRefusal)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(refusal(503, "Temporarily unavailable. Please try again later.") as any);

        const res = await POST(makeRequest());

        expect(res.status).toBe(503);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the account's limit refuses: the mailbox's is not even asked", async () => {
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(limitRefusal).mockResolvedValueOnce(refusal(429, "Too many requests. Please try again later.") as any);

        await POST(makeRequest());

        expect(vi.mocked(limitRefusal)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });
});

describe("POST /api/account/delete/request - what a failed send leaves in the log", () => {
    it("the kind of the failure - not the address, the link, the token or the mail server's words", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        setSession();
        setUser({ email: USER_EMAIL });
        // What the mail library throws for a refused recipient.
        vi.mocked(sendEmail).mockRejectedValue(Object.assign(
            new Error(`Can't send mail - all recipients were rejected: 550 5.1.1 <${USER_EMAIL}>: Recipient address rejected`),
            { code: "EENVELOPE", responseCode: 550, command: "RCPT TO", response: `550 5.1.1 <${USER_EMAIL}>`, rejected: [USER_EMAIL] },
        ));

        const res = await POST(makeRequest());

        expect(res.status).toBe(502);
        expect(log.mock.calls).toEqual([
            ["[account/delete/request] Failed to send confirmation email: EENVELOPE 550 at RCPT TO (not accepted by the mail server)"],
        ]);
        const token = tokenFromLink(sentMail().text!);
        const said = log.mock.calls.flat().map(String).join("\n");
        for (const secret of [USER_EMAIL, "example.com", token, "delete-account?token", "Recipient", USER_ID]) expect(said).not.toContain(secret);
        log.mockRestore();
    });
});

// ── a send that failed, and the two limits ──────────────────
//
// The mailbox's limit counts emails: it gets a request back when the mail
// server was certainly never told the address. The account's limit counts
// attempts and never gets anything back - this route has no limit per
// network address, so it is all that stands between one account and a
// mail server asked without end.

describe("POST /api/account/delete/request - a send that failed, and the two limits", () => {
    const scopesWithARight = () => vi.mocked(limitRefusalReturnable).mock.calls.map(([key]) => (key as { scope: string }).scope);

    it("the mail server was certainly never told the address: the MAILBOX gets its request back - once", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("not_accepted", "ESOCKET ECONNREFUSED at CONN", true));

        const res = await POST(makeRequest());

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({ error: "Email failed" });
        expect(giveBack).toHaveBeenCalledTimes(1);
        expect(log.mock.calls).toEqual([
            ["[account/delete/request] Failed to send confirmation email: ESOCKET ECONNREFUSED at CONN (not accepted by the mail server)"],
        ]);
        log.mockRestore();
    });

    it("the account's limit is asked the plain way: it has no right to hand out, whatever happens to the email", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("not_accepted", "ESOCKET ECONNREFUSED at CONN", true));

        await POST(makeRequest());

        expect(scopesWithARight()).toEqual(["delete-request:email"]);
        expect(vi.mocked(limitRefusal).mock.calls[0][0]).toEqual({ scope: "delete-request:user", id: USER_ID });
        log.mockRestore();
    });

    it.each([
        ["the recipient was refused",                    new MailSendError("not_accepted", "EENVELOPE 550 at RCPT TO")],
        ["the sender was refused",                       new MailSendError("not_accepted", "EENVELOPE 550 at MAIL FROM")],
        ["nobody knows whether the email left",          new MailSendError("uncertain", "ETIMEDOUT SOCKET_TIMEOUT at CONN")],
        ["'not known' never, whatever else is claimed",  new MailSendError("uncertain", "DEADLINE", true)],
        ["an error that is not the mail module's own",   Object.assign(new Error("connect ECONNREFUSED"), { code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN", recipientNeverSent: true })],
    ])("%s: nothing is given back - the same 502", async (_what, error) => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(sendEmail).mockRejectedValue(error);

        const res = await POST(makeRequest());

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({ error: "Email failed" });
        expect(giveBack).not.toHaveBeenCalled();
        log.mockRestore();
    });

    it("the give-back comes to nothing: the same 502, and it is asked once", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        setSession();
        setUser({ email: USER_EMAIL });
        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("not_accepted", "EAUTH 535 at AUTH PLAIN", true));
        giveBack.mockResolvedValueOnce("not_given_back");

        const res = await POST(makeRequest());

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({ error: "Email failed" });
        expect(giveBack).toHaveBeenCalledTimes(1);
        log.mockRestore();
    });

    it("the email was sent: nothing is given back", async () => {
        setSession();
        setUser({ email: USER_EMAIL });

        const res = await POST(makeRequest());

        expect(res.status).toBe(200);
        expect(giveBack).not.toHaveBeenCalled();
    });
});
