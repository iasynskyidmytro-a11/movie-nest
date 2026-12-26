import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { ORIGIN, signedInAs, notSignedIn, jsonRequest } from "../helpers/route-call";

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
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
    limitRefusal: vi.fn(),
    limitRefusalReturnable: vi.fn(),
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
import { prisma } from "@/lib/prisma";
import { isSameOrigin } from "@/lib/request-security";
import { limitRefusal, limitRefusalReturnable, RateLimitUnavailableError } from "@/lib/rate-limit";
import { reserveEmail } from "@/lib/mail-budget";
import { sendEmail, MailSendError } from "@/lib/mailer";
import { verifyDeleteToken } from "@/lib/auth/delete-token";

const { POST } = route;

const USER_ID    = "user_test_123";
const USER_EMAIL = "user@example.com";

const makeRequest = () => jsonRequest("POST", "/api/account/delete/request");

/** What the database has for the signed-in user's account: its address, or no row. */
function setUser(user: { email: string } | null) {
    vi.mocked(prisma.user.findUnique, { partial: true }).mockResolvedValue(user);
}

/** A refusal of the limiter, as the route hands it on. */
const refusal = (status: number, error: string) =>
    new NextResponse(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json" } });

function sentMail() {
    return vi.mocked(sendEmail).mock.calls[0][0];
}

function tokenFromLink(text: string): string {
    const match = text.match(/\/settings\/delete-account\?token=([^\s"<]+)/);
    if (!match) throw new Error("no confirmation link in: " + text);
    return decodeURIComponent(match[1]);
}

beforeAll(() => {
    vi.stubEnv("NEXTAUTH_URL", ORIGIN);
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-32-chars-long-enough!");
});

afterAll(() => {
    vi.unstubAllEnvs();
});

/** The right to give the mailbox's request back, as the limiter hands it out with a counted request. */
const giveBack = vi.fn(async (): Promise<"given_back" | "not_given_back"> => "given_back");

// Unless a test says otherwise: a signed-in user asks from the app's own
// pages, the account exists, both limits are open and the email is sent.
// The session carries another address than the account: only the account's
// own, from the database, may be used.
beforeEach(() => {
    vi.clearAllMocks();
    site.limit = 1000;
    signedInAs(USER_ID, { email: "stale-session-address@example.com" });
    setUser({ email: USER_EMAIL });
    vi.mocked(isSameOrigin).mockReturnValue(true);
    vi.mocked(limitRefusal).mockResolvedValue(null);
    // The mailbox's limit is asked in its returnable form: the same question,
    // put to the same stand-in - with the right when the request was counted.
    vi.mocked(limitRefusalReturnable).mockImplementation(async (key, limit, windowMs) => {
        const refusal = await limitRefusal(key, limit, windowMs);
        return { refusal, giveBack: refusal ? null : giveBack };
    });
    vi.mocked(sendEmail).mockResolvedValue(undefined);
});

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
        notSignedIn();

        const res  = await POST(makeRequest());
        const body = await res.json();

        expect(res.status).toBe(401);
        expect(body.error).toBe("Unauthorized");
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("session of an already deleted user: returns 401", async () => {
        setUser(null);

        const res = await POST(makeRequest());

        expect(res.status).toBe(401);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the password column is not read: every account gets the email", async () => {
        const res = await POST(makeRequest());

        expect(res.status).toBe(200);
        expect(vi.mocked(prisma.user.findUnique)).toHaveBeenCalledWith({
            where:  { id: USER_ID },
            select: { email: true },
        });
        expect(vi.mocked(sendEmail)).toHaveBeenCalledOnce();
    });

    it("rate limit exceeded: returns 429 and sends nothing", async () => {
        vi.mocked(limitRefusal).mockResolvedValue(refusal(429, "Too many requests. Please try again later."));

        const res = await POST(makeRequest());

        expect(res.status).toBe(429);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the limit could not be checked: returns 503 with the neutral sentence and sends nothing", async () => {
        vi.mocked(limitRefusal).mockResolvedValue(refusal(503, "Temporarily unavailable. Please try again later."));

        const res = await POST(makeRequest());

        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ error: "Temporarily unavailable. Please try again later." });
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("limits to 3 emails per hour, keyed by user id", async () => {
        await POST(makeRequest());

        expect(vi.mocked(limitRefusal)).toHaveBeenCalledWith(
            { scope: "delete-request:user", id: USER_ID }, 3, 60 * 60 * 1000,
        );
    });

    it("returns 200 and emails the address stored in the database", async () => {
        const res  = await POST(makeRequest());
        const body = await res.json();

        expect(res.status).toBe(200);
        expect(body).toEqual({ ok: true });
        expect(vi.mocked(sendEmail)).toHaveBeenCalledOnce();
        expect(sentMail().to).toBe(USER_EMAIL);
    });

    it("the emailed link carries a token that verifies for this user and email", async () => {
        await POST(makeRequest());

        const mail = sentMail();
        expect(mail.html).toContain(`${ORIGIN}/settings/delete-account?token=`);
        expect(mail.html).not.toContain("[confirm-link]");
        expect(mail.html).not.toContain("[footer-year]");

        const htmlToken = tokenFromLink(mail.html);
        const textToken = tokenFromLink(mail.text!);
        expect(textToken).toBe(htmlToken);
        expect(verifyDeleteToken(htmlToken, { userId: USER_ID, email: USER_EMAIL }))
            .toEqual({ valid: true });
    });

    it("email send fails: returns 502 and the account is untouched", async () => {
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
        await POST(makeRequest());

        expect(vi.mocked(prisma.user.delete)).not.toHaveBeenCalled();
        expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled();
    });
});

// An account that is deleted and made again for the same address has a new
// id, and with it a new limit of its own: so the mailbox has a limit as well.

describe("POST /api/account/delete/request - the limit per mailbox", () => {
    const HOUR = 60 * 60 * 1000;
    const keysAsked = () => vi.mocked(limitRefusal).mock.calls.map((call) => call[0]);

    it("two limits are asked, in this order: the account, then the mailbox - three an hour each", async () => {
        await POST(makeRequest());

        expect(vi.mocked(limitRefusal).mock.calls).toEqual([
            [{ scope: "delete-request:user",  id: USER_ID },    3, HOUR],
            [{ scope: "delete-request:email", id: USER_EMAIL }, 3, HOUR],
        ]);
    });

    it("the mailbox is the account's own address from the database - not what the session says", async () => {
        setUser({ email: "Real.Address@Example.com" });    // the session carries a stale address

        await POST(makeRequest());

        expect(keysAsked()[1]).toEqual({ scope: "delete-request:email", id: "real.address@example.com" });
    });

    it.each([
        ["person+shop@proton.me",   "person@proton.me"],
        ["John.Doe+x@gmail.com",    "johndoe@gmail.com"],
        ["person+tag@outlook.com",  "person+tag@outlook.com"],
    ])("it is counted under the form of the address the limits use: %s -> %s", async (address, key) => {
        setUser({ email: address });

        await POST(makeRequest());

        expect(keysAsked()[1]).toEqual({ scope: "delete-request:email", id: key });
        // The email itself goes to the account's address as it is.
        expect(sentMail().to).toBe(address);
    });

    it("an account made again for the same address: a new id, the SAME mailbox key", async () => {
        const seen: unknown[] = [];
        for (const id of ["account_first", "account_made_again"]) {
            signedInAs(id, { email: USER_EMAIL });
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
        vi.mocked(limitRefusal)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(refusal(429, "Too many requests. Please try again later."));

        const res = await POST(makeRequest());

        expect(res.status).toBe(429);
        expect(await res.json()).toEqual({ error: "Too many requests. Please try again later." });
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the mailbox's limit cannot be checked: 503, and no email is sent", async () => {
        vi.mocked(limitRefusal)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(refusal(503, "Temporarily unavailable. Please try again later."));

        const res = await POST(makeRequest());

        expect(res.status).toBe(503);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });

    it("the account's limit refuses: the mailbox's is not even asked", async () => {
        vi.mocked(limitRefusal).mockResolvedValueOnce(refusal(429, "Too many requests. Please try again later."));

        await POST(makeRequest());

        expect(vi.mocked(limitRefusal)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
    });
});

describe("POST /api/account/delete/request - what a failed send leaves in the log", () => {
    it("the kind of the failure - not the address, the link, the token or the mail server's words", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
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

// The mailbox's limit counts emails: it gets a request back when the mail
// server was certainly never told the address. The account's limit counts
// attempts and never gets anything back - this route has no limit per
// network address, so it is all that stands between one account and a
// mail server asked without end.

describe("POST /api/account/delete/request - a send that failed, and the two limits", () => {
    const scopesWithARight = () => vi.mocked(limitRefusalReturnable).mock.calls.map(([key]) => (key as { scope: string }).scope);

    it("the mail server was certainly never told the address: the MAILBOX gets its request back - once", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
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
        vi.mocked(sendEmail).mockRejectedValue(error);

        const res = await POST(makeRequest());

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({ error: "Email failed" });
        expect(giveBack).not.toHaveBeenCalled();
        log.mockRestore();
    });

    it("the give-back comes to nothing: the same 502, and it is asked once", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("not_accepted", "EAUTH 535 at AUTH PLAIN", true));
        giveBack.mockResolvedValueOnce("not_given_back");

        const res = await POST(makeRequest());

        expect(res.status).toBe(502);
        expect(await res.json()).toEqual({ error: "Email failed" });
        expect(giveBack).toHaveBeenCalledTimes(1);
        log.mockRestore();
    });

    it.each([
        ["the site sends no emails: the mailbox gets its request back", () => { site.limit = 0; }, 1],
        ["the site's limit cannot be checked: what was counted stays counted", () => {
            vi.mocked(reserveEmail).mockRejectedValueOnce(new RateLimitUnavailableError("consume", new Error("down")));
        }, 0],
    ])("%s - 503, no email, no link", async (_what, close, givenBack) => {
        close();

        const res = await POST(makeRequest());

        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ error: "Temporarily unavailable. Please try again later." });
        expect(vi.mocked(sendEmail)).not.toHaveBeenCalled();
        expect(giveBack).toHaveBeenCalledTimes(givenBack);
    });

    it("the email was sent: nothing is given back", async () => {
        const res = await POST(makeRequest());

        expect(res.status).toBe(200);
        expect(giveBack).not.toHaveBeenCalled();
    });
});
