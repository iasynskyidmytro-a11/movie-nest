import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

// The concurrency guarantees (single use, try limit under parallel requests)
// depend on Postgres and are verified against a real database in
// `__tests__/postgres/email-signin-postgres.test.ts`. These tests pin the
// logic around them: which conditions the writes carry, and what each outcome
// is reported as.

// What the tests read of a write to the pending row, and of a search for an account.
type RowWrite = { where: { windowStartedAt?: { lt: Date }; expiresAt?: { gt: Date } }; data: { windowAttempts?: unknown } };
type UserQuery = { where: { email?: { mode?: string } }; select?: object };

const { db, tx } = vi.hoisted(() => ({
    db: {
        emailSignIn: {
            findUnique: vi.fn<(args: Prisma.EmailSignInFindUniqueArgs) => Promise<unknown>>(),
            updateMany: vi.fn<(args: RowWrite) => Promise<{ count: number }>>(),
            deleteMany: vi.fn(),
            upsert:     vi.fn<(args: Prisma.EmailSignInUpsertArgs) => Promise<unknown>>(),
        },
        user: {
            findUnique: vi.fn<(query: UserQuery) => Promise<unknown>>(),
            findFirst:  vi.fn(),
            findMany:   vi.fn<(query: UserQuery) => Promise<unknown>>(),
        },
        $transaction: vi.fn(),
    },
    // The client a transaction hands to its body.
    tx: {
        emailSignIn: { deleteMany: vi.fn<(args: Prisma.EmailSignInDeleteManyArgs) => Promise<{ count: number }>>() },
        user:        {
            findUnique: vi.fn(),
            findFirst:  vi.fn(),
            create:     vi.fn<(args: Prisma.UserCreateArgs) => Promise<unknown>>(),
            update:     vi.fn<(args: Prisma.UserUpdateArgs) => Promise<unknown>>(),
        },
    },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
// Only the sending is replaced: what a failure is called, and what may be
// said about it in a log, is the real code of lib/mailer.ts.
vi.mock("@/lib/mailer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/mailer")>()),
    sendEmail: vi.fn(),
}));
// The limit on emails is the real one, counted in memory; how high it is, is the test's to say.
const site = vi.hoisted(() => ({ limit: 1000 }));
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    mailDailyLimit:  () => site.limit,
}));
vi.mock("fs", () => ({
    default: {
        readFileSync: vi.fn().mockReturnValue("<html>[sign-in-code] <a href=\"[sign-in-link]\">go</a> [footer-year]</html>"),
    },
}));

import {
    issueEmailSignIn,
    redeemEmailSignInByCode,
    redeemEmailSignInByToken,
    requestEmailSignIn,
    sendSignInEmail,
    EMAIL_SIGNIN_TTL_MS,
    MAX_ATTEMPTS_PER_CODE,
    MAX_ATTEMPTS_PER_WINDOW,
    ATTEMPT_WINDOW_MS,
} from "@/lib/auth/email-signin";
import { reserveEmail } from "@/lib/mail-budget";
import { sendEmail, MailSendError } from "@/lib/mailer";
import { resetRateLimitForTests } from "@/lib/rate-limit";

const EMAIL = "user@example.com";

beforeAll(() => {
    process.env.NEXTAUTH_SECRET = "test-secret-32-chars-long-enough!";
});
afterAll(() => {
    delete process.env.NEXTAUTH_SECRET;
});

beforeEach(() => {
    vi.clearAllMocks();
    resetRateLimitForTests();
    site.limit = 1000;
    db.$transaction.mockImplementation(async (body: (client: typeof tx) => Promise<unknown>) => body(tx));
    db.user.findUnique.mockResolvedValue(null);
    db.user.findFirst.mockResolvedValue(null);
    db.user.findMany.mockResolvedValue([]);
    db.emailSignIn.findUnique.mockResolvedValue(null);
    vi.mocked(sendEmail).mockReset();
    db.emailSignIn.updateMany.mockResolvedValue({ count: 0 });
    db.emailSignIn.deleteMany.mockResolvedValue({ count: 0 });
    db.emailSignIn.upsert.mockResolvedValue({});
    tx.emailSignIn.deleteMany.mockResolvedValue({ count: 1 });
    tx.user.findUnique.mockResolvedValue(null);
    tx.user.findFirst.mockResolvedValue(null);
    tx.user.create.mockResolvedValue({ id: "user_new", email: EMAIL });
    tx.user.update.mockResolvedValue({});
});

/** Issues a code and returns it together with the row exactly as stored. */
async function issueAndCapture(email = EMAIL) {
    const issued = await issueEmailSignIn(email);
    if (!issued.ok) throw new Error("issue refused");
    const args = db.emailSignIn.upsert.mock.calls.at(-1)![0];
    const row = {
        id: "row_1",
        windowAttempts: 0,
        windowStartedAt: new Date(),
        ...args.create,
    };
    return { issued, row, upsertArgs: args };
}

describe("issueEmailSignIn", () => {
    it("returns a 6-digit code and a long token, valid for 10 minutes", async () => {
        const before = Date.now();
        const { issued } = await issueAndCapture();

        expect(issued.code).toMatch(/^\d{6}$/);
        expect(issued.token.length).toBeGreaterThanOrEqual(43);          // 32 random bytes, base64url
        expect(issued.expiresAt.getTime() - before).toBeGreaterThanOrEqual(EMAIL_SIGNIN_TTL_MS - 5);
        expect(issued.expiresAt.getTime() - before).toBeLessThanOrEqual(EMAIL_SIGNIN_TTL_MS + 1000);
    });

    it("stores only hashes — neither the code nor the token", async () => {
        const { issued, upsertArgs } = await issueAndCapture();
        const stored = JSON.stringify(upsertArgs);

        expect(stored).not.toContain(issued.token);
        expect(stored).not.toContain(`"${issued.code}"`);
        expect(upsertArgs.create.codeHash).toMatch(/^[0-9a-f]{64}$/);
        expect(upsertArgs.create.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("keys the pending row by the normalized mailbox", async () => {
        const { upsertArgs } = await issueAndCapture("J.Doe+tag@Gmail.com");

        expect(upsertArgs.where).toEqual({ emailNormalized: "jdoe@gmail.com" });
        expect(upsertArgs.create.email).toBe("j.doe+tag@gmail.com");
    });

    it("sends to the address the existing account has, not the spelling typed", async () => {
        db.user.findUnique.mockResolvedValue({ email: "jdoe@gmail.com" });

        const { issued } = await issueAndCapture("J.Doe+tag@Gmail.com");

        expect(issued.email).toBe("jdoe@gmail.com");
    });

    it("re-issuing resets the tries of the code but NOT the window counters", async () => {
        const { upsertArgs } = await issueAndCapture();

        expect(upsertArgs.update.attempts).toBe(0);
        expect(upsertArgs.update).not.toHaveProperty("windowAttempts");
        expect(upsertArgs.update).not.toHaveProperty("windowStartedAt");
    });

    it("refuses a new code while the address is locked, and says until when", async () => {
        // The window began 20 minutes ago: 40 minutes of it are left.
        const windowStartedAt = new Date(Date.now() - 20 * 60 * 1000);
        db.emailSignIn.findUnique.mockResolvedValue({ windowAttempts: MAX_ATTEMPTS_PER_WINDOW, windowStartedAt });

        const result = await issueEmailSignIn(EMAIL);

        // One millisecond after the window ends: it is restarted only once
        // it is OLDER than the window (`lt` in the reset above the check).
        expect(result).toEqual({
            ok:      false,
            reason:  "locked",
            retryAt: new Date(windowStartedAt.getTime() + ATTEMPT_WINDOW_MS + 1),
        });
        expect(db.emailSignIn.upsert).not.toHaveBeenCalled();
    });

    it("the time of a lock comes from the row that is read anyway - no extra query", async () => {
        db.emailSignIn.findUnique.mockResolvedValue({ windowAttempts: MAX_ATTEMPTS_PER_WINDOW, windowStartedAt: new Date() });

        await issueEmailSignIn(EMAIL);

        expect(db.emailSignIn.findUnique).toHaveBeenCalledTimes(1);
        expect(db.emailSignIn.findUnique.mock.calls[0][0].select).toEqual({ windowAttempts: true, windowStartedAt: true });
    });

    it("the lock ends exactly when the window is restarted: the reset uses the same hour", async () => {
        db.emailSignIn.findUnique.mockResolvedValue(null);
        const before = Date.now();

        await issueEmailSignIn(EMAIL);

        // The reset that precedes the check: rows whose window began more
        // than ATTEMPT_WINDOW_MS ago start a new one.
        const reset = db.emailSignIn.updateMany.mock.calls[0][0];
        const edge  = reset.where.windowStartedAt?.lt.getTime();
        expect(edge).toBeGreaterThanOrEqual(before - ATTEMPT_WINDOW_MS);
        expect(edge).toBeLessThanOrEqual(Date.now() - ATTEMPT_WINDOW_MS);
        expect(reset.data.windowAttempts).toBe(0);
    });

    it("a failed stale-row sweep does not stop a code from being issued", async () => {
        db.emailSignIn.deleteMany.mockRejectedValue(new Error("sweep failed"));

        const result = await issueEmailSignIn(EMAIL);

        expect(result.ok).toBe(true);
    });
});

describe("redeemEmailSignInByCode", () => {
    it.each(["", "12345", "1234567", "12a456", "abcdef"])("rejects a malformed code %j without touching the database", async (bad) => {
        const result = await redeemEmailSignInByCode(EMAIL, bad);

        expect(result).toEqual({ ok: false, reason: "invalid" });
        expect(db.emailSignIn.findUnique).not.toHaveBeenCalled();
    });

    it.each(["", "alice+,bob@gmail.com", "alice+<bob@gmail.com", "alice@gmail.com(1)", "not-an-email"])("what is not one plain address (%j) finds nobody's code: the database is not touched", async (address) => {
        expect(await redeemEmailSignInByCode(address, "123456")).toEqual({ ok: false, reason: "invalid" });

        expect(db.emailSignIn.findUnique).not.toHaveBeenCalled();
    });

    it.each([
        ["user@тест.example",        "user@xn--e1aybc.example"],
        ["User@XN--E1AYBC.example",  "user@xn--e1aybc.example"],
        [" A.lice+x@Gmail.com ",     "alice@gmail.com"],
    ])("the code is looked for under the identity the email was issued for: %s", async (typed, identity) => {
        await redeemEmailSignInByCode(typed, "123456");

        expect(db.emailSignIn.findUnique).toHaveBeenCalledWith({ where: { emailNormalized: identity } });
    });

    it("no pending sign-in for the address looks exactly like a wrong code", async () => {
        const result = await redeemEmailSignInByCode(EMAIL, "123456");

        expect(result).toEqual({ ok: false, reason: "invalid" });
        expect(db.emailSignIn.updateMany).not.toHaveBeenCalled();
    });

    // That the try is taken BEFORE the code is looked at: the wrong-code test below.
    it("reserves a try in one statement that names the limits: this code, tries left for it and for the hour, not expired", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });

        await redeemEmailSignInByCode(EMAIL, issued.code);

        const reserve = db.emailSignIn.updateMany.mock.calls.at(-1)![0];
        expect(reserve.where).toMatchObject({
            id:             row.id,
            codeHash:       row.codeHash,
            attempts:       { lt: MAX_ATTEMPTS_PER_CODE },
            windowAttempts: { lt: MAX_ATTEMPTS_PER_WINDOW },
        });
        expect(reserve.where.expiresAt?.gt).toBeInstanceOf(Date);
        expect(reserve.data).toEqual({ attempts: { increment: 1 }, windowAttempts: { increment: 1 } });
    });

    it("right code: deletes the row and signs in the (new) user", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });

        const result = await redeemEmailSignInByCode(EMAIL, issued.code);

        expect(result).toEqual({ ok: true, user: { id: "user_new", email: EMAIL } });
        const consumed = tx.emailSignIn.deleteMany.mock.calls[0][0];
        expect(consumed.where).toMatchObject({ id: row.id, codeHash: row.codeHash });
        expect(tx.user.create.mock.calls[0][0].data).toMatchObject({
            email: EMAIL, emailNormalized: EMAIL,
        });
        expect(tx.user.create.mock.calls[0][0].data.emailVerified).toBeInstanceOf(Date);
    });

    it("accepts the code typed with spaces", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });

        const spaced = `${issued.code.slice(0, 3)} ${issued.code.slice(3)}`;

        expect((await redeemEmailSignInByCode(EMAIL, spaced)).ok).toBe(true);
    });

    it("wrong code: charged a try, nothing deleted, nobody signed in", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });
        const wrong = issued.code === "000000" ? "111111" : "000000";

        const result = await redeemEmailSignInByCode(EMAIL, wrong);

        expect(result).toEqual({ ok: false, reason: "invalid" });
        // Charged although the code is wrong: the try is taken before the code is compared.
        expect(db.emailSignIn.updateMany.mock.calls.at(-1)![0].data).toEqual({ attempts: { increment: 1 }, windowAttempts: { increment: 1 } });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it("wrong code on the last try is reported as locked", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue({ ...row, attempts: MAX_ATTEMPTS_PER_CODE - 1 });
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });
        const wrong = issued.code === "000000" ? "111111" : "000000";

        expect(await redeemEmailSignInByCode(EMAIL, wrong)).toEqual({ ok: false, reason: "locked" });
    });

    it("tries used up: even the right code is refused as locked", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue({ ...row, attempts: MAX_ATTEMPTS_PER_CODE });
        db.emailSignIn.updateMany.mockResolvedValue({ count: 0 });

        const result = await redeemEmailSignInByCode(EMAIL, issued.code);

        expect(result).toEqual({ ok: false, reason: "locked" });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it("window used up across re-sent codes: refused as locked", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue({ ...row, windowAttempts: MAX_ATTEMPTS_PER_WINDOW });
        db.emailSignIn.updateMany.mockResolvedValue({ count: 0 });

        expect(await redeemEmailSignInByCode(EMAIL, issued.code)).toEqual({ ok: false, reason: "locked" });
    });

    it("expired code: refused as expired", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue({ ...row, expiresAt: new Date(Date.now() - 1) });
        db.emailSignIn.updateMany.mockResolvedValue({ count: 0 });

        expect(await redeemEmailSignInByCode(EMAIL, issued.code)).toEqual({ ok: false, reason: "expired" });
    });

    it("another request redeemed it first: refused, nobody signed in twice", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });
        tx.emailSignIn.deleteMany.mockResolvedValue({ count: 0 });

        const result = await redeemEmailSignInByCode(EMAIL, issued.code);

        expect(result).toEqual({ ok: false, reason: "invalid" });
        expect(tx.user.create).not.toHaveBeenCalled();
    });

    // The refusal is scripted here. Two first sign-ins really at the same moment, against
    // the real unique constraint: the postgres group (`__tests__/postgres/`).
    it("a unique violation while the account is created: the redemption runs once more and takes the account that is there", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });
        tx.user.create.mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" }),
        );
        tx.user.findUnique
            .mockResolvedValueOnce(null)                                   // first pass: not there yet
            .mockResolvedValueOnce({ id: "user_parallel", email: EMAIL, emailNormalized: EMAIL, emailVerified: new Date() });

        const result = await redeemEmailSignInByCode(EMAIL, issued.code);

        expect(result).toEqual({ ok: true, user: { id: "user_parallel", email: EMAIL } });
        expect(db.$transaction).toHaveBeenCalledTimes(2);
    });

    it("a database failure while resolving the user is not swallowed", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });
        tx.user.create.mockRejectedValue(new Error("connection reset"));

        await expect(redeemEmailSignInByCode(EMAIL, issued.code)).rejects.toThrow("connection reset");
    });
});

describe("redeemEmailSignInByToken", () => {
    it("looks the row up by the token's hash, never by the token", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);

        await redeemEmailSignInByToken(issued.token);

        expect(db.emailSignIn.findUnique).toHaveBeenLastCalledWith({ where: { tokenHash: row.tokenHash } });
    });

    it("valid token: deletes the row and signs in — without charging a try", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);

        const result = await redeemEmailSignInByToken(issued.token);

        expect(result).toEqual({ ok: true, user: { id: "user_new", email: EMAIL } });
        expect(tx.emailSignIn.deleteMany.mock.calls[0][0].where).toMatchObject({ id: row.id, tokenHash: row.tokenHash });
        expect(db.emailSignIn.updateMany).not.toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ attempts: expect.anything() }) }),
        );
    });

    it("still works when the code's tries were burnt by someone else", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue({
            ...row, attempts: MAX_ATTEMPTS_PER_CODE, windowAttempts: MAX_ATTEMPTS_PER_WINDOW,
        });

        expect((await redeemEmailSignInByToken(issued.token)).ok).toBe(true);
    });

    it("unknown token: invalid", async () => {
        expect(await redeemEmailSignInByToken("no-such-token")).toEqual({ ok: false, reason: "invalid" });
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it("empty or absurdly long token: invalid, no lookup", async () => {
        expect(await redeemEmailSignInByToken("")).toEqual({ ok: false, reason: "invalid" });
        expect(await redeemEmailSignInByToken("x".repeat(600))).toEqual({ ok: false, reason: "invalid" });
        expect(db.emailSignIn.findUnique).not.toHaveBeenCalled();
    });

    it("expired token: expired", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue({ ...row, expiresAt: new Date(Date.now() - 1) });

        expect(await redeemEmailSignInByToken(issued.token)).toEqual({ ok: false, reason: "expired" });
    });

    it("already redeemed (by the code, or twice): invalid", async () => {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        tx.emailSignIn.deleteMany.mockResolvedValue({ count: 0 });

        expect(await redeemEmailSignInByToken(issued.token)).toEqual({ ok: false, reason: "invalid" });
    });
});

describe("account resolution on sign-in", () => {
    async function signInWith(existing: Record<string, unknown> | null, viaRaw = false) {
        const { issued, row } = await issueAndCapture();
        db.emailSignIn.findUnique.mockResolvedValue(row);
        if (viaRaw) tx.user.findFirst.mockResolvedValue(existing);
        else tx.user.findUnique.mockResolvedValue(existing);
        return redeemEmailSignInByToken(issued.token);
    }

    it("existing confirmed account: same user, nothing rewritten", async () => {
        const result = await signInWith({
            id: "user_old", email: EMAIL, emailNormalized: EMAIL, emailVerified: new Date(),
        });

        expect(result).toEqual({ ok: true, user: { id: "user_old", email: EMAIL } });
        expect(tx.user.create).not.toHaveBeenCalled();
        expect(tx.user.update).not.toHaveBeenCalled();
    });

    it("account whose address was never confirmed: only marked proven, nothing else is written", async () => {
        await signInWith({
            id: "user_unproven", email: EMAIL, emailNormalized: EMAIL, emailVerified: null,
        });

        const update = tx.user.update.mock.calls[0][0];
        expect(update.where).toEqual({ id: "user_unproven" });
        expect(Object.keys(update.data)).toEqual(["emailVerified"]);
        expect(update.data.emailVerified).toBeInstanceOf(Date);
    });

    it("account found by raw address only: emailNormalized is filled in", async () => {
        const result = await signInWith(
            { id: "user_legacy", email: EMAIL, emailNormalized: null, emailVerified: new Date() },
            true,
        );

        expect(result.ok).toBe(true);
        expect(tx.user.update.mock.calls[0][0].data).toEqual({ emailNormalized: EMAIL });
        expect(tx.user.create).not.toHaveBeenCalled();
    });
});

describe("sign-in email", () => {
    it("carries the code and a /login/link URL with the token, in html and text", async () => {
        vi.mocked(sendEmail).mockResolvedValue(undefined);

        await sendSignInEmail((await reserveEmail())!, { email: EMAIL, code: "424242", token: "tok_en-1" }, "https://nest.example", null);

        const mail = vi.mocked(sendEmail).mock.calls[0][0];
        expect(mail.to).toBe(EMAIL);
        expect(mail.html).toContain("424242");
        expect(mail.html).toContain("https://nest.example/login/link?token=tok_en-1");
        expect(mail.html).not.toMatch(/\[sign-in-(code|link)\]|\[footer-year\]/);
        expect(mail.text).toContain("424242");
        expect(mail.text).toContain("https://nest.example/login/link?token=tok_en-1");
        expect(mail.subject).not.toContain("424242");
    });

    it("carries the return address in the link when one was given", async () => {
        vi.mocked(sendEmail).mockResolvedValue(undefined);

        await sendSignInEmail((await reserveEmail())!, { email: EMAIL, code: "424242", token: "tok" }, "https://nest.example", "/settings?x=1");

        const mail = vi.mocked(sendEmail).mock.calls[0][0];
        expect(mail.html).toContain("callbackUrl=%2Fsettings%3Fx%3D1");
    });

    it("requestEmailSignIn: reports a mail failure instead of pretending it was sent", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("not_accepted", "EENVELOPE 550 at RCPT TO"));

        const result = await requestEmailSignIn(EMAIL, "https://nest.example", null);

        expect(result).toEqual({ ok: false, reason: "mail_failed", outcome: "not_accepted", recipientNeverSent: false });
        log.mockRestore();
    });

    it("requestEmailSignIn: passes on - and only passes on - that the mail server was certainly never told the address", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("not_accepted", "ESOCKET ECONNREFUSED at CONN", true));
        expect(await requestEmailSignIn(EMAIL, "https://nest.example", null))
            .toEqual({ ok: false, reason: "mail_failed", outcome: "not_accepted", recipientNeverSent: true });

        // Only the mail module's own error can say so: an error that merely
        // looks like a refused connection - or claims it itself - cannot.
        vi.mocked(sendEmail).mockRejectedValue(Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN", recipientNeverSent: true,
        }));
        expect(await requestEmailSignIn(EMAIL, "https://nest.example", null))
            .toEqual({ ok: false, reason: "mail_failed", outcome: "not_accepted", recipientNeverSent: false });
        log.mockRestore();
    });

    it("requestEmailSignIn: says when it is NOT known whether the email left - the two are never mixed up", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("uncertain", "ETIMEDOUT SOCKET_TIMEOUT at CONN"));

        expect(await requestEmailSignIn(EMAIL, "https://nest.example", null))
            .toEqual({ ok: false, reason: "mail_failed", outcome: "uncertain", recipientNeverSent: false });

        // Anything that is not the mailer's own error: nothing is known about it.
        vi.mocked(sendEmail).mockRejectedValue(new Error("something else"));
        expect(await requestEmailSignIn(EMAIL, "https://nest.example", null))
            .toEqual({ ok: false, reason: "mail_failed", outcome: "uncertain", recipientNeverSent: false });
        log.mockRestore();
    });

    it("requestEmailSignIn: a failed send is tried once - no second message", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(sendEmail).mockRejectedValue(new MailSendError("uncertain", "DEADLINE"));

        await requestEmailSignIn(EMAIL, "https://nest.example", null);

        expect(sendEmail).toHaveBeenCalledTimes(1);
        log.mockRestore();
    });

    it("requestEmailSignIn: the log of a failed send names the kind of the failure - not the address, the code, the link or the mail server's words", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        // What the mail library really throws for a refused recipient: the
        // server's answer, with the address in it, is part of the message,
        // and the object lists the refused addresses.
        const raw = Object.assign(
            new Error(`Can't send mail - all recipients were rejected: 550 5.1.1 <${EMAIL}>: Recipient address rejected`),
            { code: "EENVELOPE", responseCode: 550, command: "RCPT TO", response: `550 5.1.1 <${EMAIL}>: Recipient address rejected`, rejected: [EMAIL] },
        );
        vi.mocked(sendEmail).mockRejectedValue(raw);

        await requestEmailSignIn(EMAIL, "https://nest.example", "/settings");

        const said = log.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
        expect(log).toHaveBeenCalledTimes(1);
        expect(log.mock.calls[0]).toHaveLength(1);                              // one string - no object is handed to the console
        expect(said).toBe("[email-signin] Failed to send the sign-in email: EENVELOPE 550 at RCPT TO (not accepted by the mail server)");
        const mail = vi.mocked(sendEmail).mock.calls[0][0];
        const code = /\b(\d{6})\b/.exec(mail.text!)![1];
        const token = /token=([A-Za-z0-9_-]+)/.exec(mail.text!)![1];
        for (const secret of [EMAIL, "example.com", code, token, "Recipient", "rejected:", "5.1.1"]) expect(said).not.toContain(secret);
        log.mockRestore();
    });

    it("requestEmailSignIn: a locked address gets no email, and the caller is told until when", async () => {
        const windowStartedAt = new Date(Date.now() - 5 * 60 * 1000);
        db.emailSignIn.findUnique.mockResolvedValue({ windowAttempts: MAX_ATTEMPTS_PER_WINDOW, windowStartedAt });

        const result = await requestEmailSignIn(EMAIL, "https://nest.example", null);

        expect(result).toEqual({
            ok:      false,
            reason:  "locked",
            retryAt: new Date(windowStartedAt.getTime() + ATTEMPT_WINDOW_MS + 1),
        });
        expect(sendEmail).not.toHaveBeenCalled();
    });

    it("requestEmailSignIn: the site sends no more emails - nothing is asked of the database or written, whoever the address belongs to: the pending code stays as it was", async () => {
        site.limit = 0;

        const result = await requestEmailSignIn(EMAIL, "https://nest.example", null);

        expect(result).toEqual({ ok: false, reason: "mail_closed" });
        for (const table of [db.emailSignIn, db.user]) for (const call of Object.values(table)) expect(call).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
    });

    it("requestEmailSignIn: an address that is locked and a code that cannot be stored take no place of the site's limit", async () => {
        site.limit = 1;
        db.emailSignIn.findUnique.mockResolvedValueOnce({ windowAttempts: MAX_ATTEMPTS_PER_WINDOW, windowStartedAt: new Date() });
        db.emailSignIn.upsert.mockRejectedValueOnce(new Error("the database of the codes is down"));

        expect(await requestEmailSignIn(EMAIL, "https://nest.example", null)).toMatchObject({ ok: false, reason: "locked" });
        await expect(requestEmailSignIn(EMAIL, "https://nest.example", null)).rejects.toThrow("the database of the codes is down");

        expect(await requestEmailSignIn(EMAIL, "https://nest.example", null)).toEqual({ ok: true });
        expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it("requestEmailSignIn: in development a code is issued and printed also when the site sends no emails", async () => {
        site.limit = 0;
        vi.stubEnv("NODE_ENV", "development");
        const log = vi.spyOn(console, "log").mockImplementation(() => {});

        expect(await requestEmailSignIn(EMAIL, "https://nest.example", null)).toEqual({ ok: true });

        expect(log.mock.calls.flat().join()).toMatch(/DEV ONLY - code for user@example\.com: \d{6}/);
        expect(sendEmail).not.toHaveBeenCalled();
        log.mockRestore();
        vi.unstubAllEnvs();
    });

    it("requestEmailSignIn: never prints the code outside development", async () => {
        vi.mocked(sendEmail).mockResolvedValue(undefined);
        const log = vi.spyOn(console, "log").mockImplementation(() => {});

        await requestEmailSignIn(EMAIL, "https://nest.example", null);

        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });
});

// The time of an answer must not tell whether an address has an account. The
// second lookup is a search without an index: run only when the first finds
// nothing, or stopped at its first match, it makes the difference measurable.
// So both lookups run for every address, and the second reads all its matches.

describe("issueEmailSignIn - the same work for an address with an account and one without", () => {
    /** What the database was asked, in order, without the values that differ by design. */
    const asked = () => ({
        byNormalized: db.user.findUnique.mock.calls.map(([query]) => Object.keys(query.where)),
        byAddress:    db.user.findMany.mock.calls.map(([query]) => ({ where: Object.keys(query.where), mode: query.where.email?.mode, limited: "take" in query })),
        firstMatch:   db.user.findFirst.mock.calls.length,
    });

    it("both lookups run when the address has an account", async () => {
        db.user.findUnique.mockResolvedValue({ email: EMAIL });

        await issueEmailSignIn(EMAIL);

        expect(asked()).toEqual({
            byNormalized: [["emailNormalized"]],
            byAddress:    [{ where: ["email"], mode: "insensitive", limited: false }],
            firstMatch:   0,
        });
    });

    it("...and exactly the same two when it has none", async () => {
        await issueEmailSignIn("nobody@example.com");

        expect(asked()).toEqual({
            byNormalized: [["emailNormalized"]],
            byAddress:    [{ where: ["email"], mode: "insensitive", limited: false }],
            firstMatch:   0,
        });
    });

    it("the second lookup does not wait for the first: the two are started together", async () => {
        let release!: (value: unknown) => void;
        db.user.findUnique.mockReturnValue(new Promise((resolve) => { release = resolve; }));

        const pending = issueEmailSignIn(EMAIL);
        await Promise.resolve();

        expect(db.user.findMany).toHaveBeenCalledTimes(1);      // already asked, while the first is still open
        release(null);
        await pending;
    });

    it("the search by the address as typed reads all its matches - it has no 'first one is enough'", async () => {
        await issueEmailSignIn(EMAIL);

        const query = db.user.findMany.mock.calls[0][0];
        expect(Object.keys(query).sort()).toEqual(["select", "where"]);
        expect(query.select).toEqual({ email: true });
    });

    it("`_` and `%` of an address are themselves in both searches by address, not 'any character' - else it would find somebody else's account", async () => {
        const { issued, row } = await issueAndCapture("a_l%ce@example.com");
        expect(db.user.findMany.mock.calls[0][0].where.email).toEqual({ equals: "a\\_l\\%ce@example.com", mode: "insensitive" });

        db.emailSignIn.findUnique.mockResolvedValue(row);
        db.emailSignIn.updateMany.mockResolvedValue({ count: 1 });
        await redeemEmailSignInByCode("a_l%ce@example.com", issued.code);
        expect(tx.user.findFirst.mock.calls[0][0].where.email).toEqual({ equals: "a\\_l\\%ce@example.com", mode: "insensitive" });
        // Stored and mailed as it is.
        expect(tx.user.create.mock.calls[0][0].data).toMatchObject({ email: "a_l%ce@example.com", emailNormalized: "a_l%ce@example.com" });
    });

    it("an account found only by the address as typed (an old row) still gets the email at its own address", async () => {
        db.user.findMany.mockResolvedValue([{ email: "User@Example.com" }]);

        const issued = await issueEmailSignIn(EMAIL);

        expect(issued).toMatchObject({ ok: true, email: "User@Example.com" });
    });

    it("the account found by its normalized form wins over one found by the typed address", async () => {
        db.user.findUnique.mockResolvedValue({ email: "account@example.com" });
        db.user.findMany.mockResolvedValue([{ email: "other@example.com" }]);

        expect(await issueEmailSignIn(EMAIL)).toMatchObject({ ok: true, email: "account@example.com" });
    });

    it("no account at all: the email goes to the address as typed, in lower case", async () => {
        expect(await issueEmailSignIn("  New.Person@Example.com ")).toMatchObject({ ok: true, email: "new.person@example.com" });
    });

    it("the source keeps it that way: no lookup that runs only for some addresses", () => {
        const fsReal = require("node:fs") as typeof import("fs");
        const code = fsReal.readFileSync("lib/auth/email-signin.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
        const issue = code.slice(code.indexOf("export async function issueEmailSignIn"), code.indexOf("export type RedeemFailure"));

        expect(issue).toMatch(/Promise\.all\(\[\s*prisma\.user\.findUnique\(/);
        expect(issue).toMatch(/prisma\.user\.findMany\(/);
        expect(issue).not.toMatch(/findFirst|\btake\b/);
    });

    it("a failed housekeeping sweep is logged by its kind - not by its message, which can hold the query", async () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        db.emailSignIn.deleteMany.mockRejectedValue(Object.assign(new Error(`Invalid \`prisma.emailSignIn.deleteMany()\` invocation: { where: { emailNormalized: "${EMAIL}" } }`), { name: "PrismaClientValidationError" }));

        await issueEmailSignIn(EMAIL);

        expect(log.mock.calls).toEqual([["[email-signin] stale-row sweep failed: PrismaClientValidationError - Prisma refuses the arguments of a query; query emailSignIn.deleteMany"]]);
        log.mockRestore();
    });
});
