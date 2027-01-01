import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from "vitest";
import { rememberEvents } from "../helpers/counted-events";
import { codeOf, sourceFiles } from "../helpers/source-code";
import type { MailOptions } from "@/lib/mailer";

// The limit on emails for the whole site with the real limiter (its memory
// store, under a clock the test moves) and a sending that is replaced. The
// same on a real PostgreSQL, with requests at the same moment and a real mail
// conversation: `__tests__/postgres/rate-limit-postgres.test.ts`.

const HOUR  = 60 * 60 * 1000;
const DAY   = 24 * HOUR;
const START = Date.UTC(2026, 11, 27, 10, 0, 0);
const at    = (ms: number) => vi.setSystemTime(START + ms);

const MAIL: MailOptions = { to: "person@example.com", subject: "s", html: "h" };

type Budget = typeof import("@/lib/mail-budget");

let reserveEmail: Budget["reserveEmail"];
let mailer: typeof import("@/lib/mailer");
let sendEmail: Mock<(mail: MailOptions) => Promise<void>>;
let warns: MockInstance<typeof console.warn>;
let errors: MockInstance<typeof console.error>;

/** A server that has just started, with this limit. */
async function start(limit: number, store: "memory" | "postgres" = "memory") {
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({
        rateLimitConfig: () => ({ store, keySecret: "a-secret-for-this-test-only-0123456789abcdef" }),
        mailDailyLimit:  () => limit,
    }));
    sendEmail = vi.fn(async () => {});
    vi.doMock("@/lib/mailer", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/mailer")>()), sendEmail }));
    (await import("@/lib/rate-limit")).resetRateLimitForTests();
    mailer = await import("@/lib/mailer");
    ({ reserveEmail } = await import("@/lib/mail-budget"));
}

/** Asks for a place `n` times; how many were given. */
async function take(n: number): Promise<number> {
    let taken = 0;
    for (let i = 0; i < n; i++) if (await reserveEmail()) taken++;
    return taken;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
    warns  = vi.spyOn(console, "warn").mockImplementation(() => {});
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("@/lib/env");
    vi.doUnmock("@/lib/mailer");
    vi.doUnmock("@/lib/rate-limit-postgres");
    vi.restoreAllMocks();
});

describe("a place for every email", () => {
    it("the only code that sends an email is the one that takes a place for it first", () => {
        const senders = ["app", "components", "hooks", "lib", "scripts"].flatMap(sourceFiles).filter((file) => /\bsendEmail\b/.test(codeOf(file)));

        expect(senders.sort()).toEqual(["lib/mail-budget.ts", "lib/mailer.ts"]);
    });

    it("the window is 24 hours from the first email: at its edge up to twice the limit is let through within 24 hours, never more", async () => {
        await start(5);

        expect(await take(1)).toBe(1);
        at(DAY - 1);
        expect(await take(10)).toBe(4);
        at(DAY);
        expect(await take(10)).toBe(5);
        at(2 * DAY - 1);
        expect(await take(10)).toBe(0);
    });

    it("0: no place is given, and the store of the limits is not asked", async () => {
        await start(0, "postgres");
        const asked = vi.fn();
        vi.doMock("@/lib/rate-limit-postgres", () => ({ PostgresStore: class { consumeCounted = asked; } }));

        expect(await take(3)).toBe(0);
        expect(asked).not.toHaveBeenCalled();
    });

    it("the store cannot be asked: no place, an error the callers know", async () => {
        await start(5, "postgres");
        const { RateLimitUnavailableError } = await import("@/lib/rate-limit");
        vi.doMock("@/lib/rate-limit-postgres", () => ({
            PostgresStore: class { consumeCounted = async () => { throw new RateLimitUnavailableError("consume", new Error("down")); }; },
        }));

        await expect(reserveEmail()).rejects.toThrow(RateLimitUnavailableError);
    });
});

describe("what is counted", () => {
    const monitoring = rememberEvents();

    it("an email that left, one that did not, and one there was no place for", async () => {
        await start(3);
        await (await reserveEmail())!.send(MAIL);
        sendEmail.mockRejectedValue(new mailer.MailSendError("not_accepted", "EENVELOPE 550 at MAIL FROM"));
        for (let i = 0; i < 2; i++) await (await reserveEmail())!.send(MAIL).catch(() => {});

        expect(await take(4)).toBe(0);

        expect(monitoring.counted("mail.")).toEqual({ "mail.sent": 1, "mail.failed": 2, "mail.over_limit": 4 });
    });

    it("the owner is told of a failure of our mail and of a place that was refused, not of an address that the mail server refuses, nor of the last place taken", async () => {
        await start(2);
        sendEmail.mockRejectedValueOnce(new mailer.MailSendError("not_accepted", "EENVELOPE 550 at RCPT TO", false, true));
        await (await reserveEmail())!.send(MAIL).catch(() => {});
        expect(monitoring.mailProblems).toEqual([]);

        sendEmail.mockRejectedValueOnce(new mailer.MailSendError("not_accepted", "EAUTH 535 at AUTH PLAIN"));
        await (await reserveEmail())!.send(MAIL).catch(() => {});
        expect(monitoring.mailProblems).toEqual(["EAUTH 535 at AUTH PLAIN (not accepted by the mail server)"]);

        await take(1);
        expect(monitoring.mailProblems.slice(1)).toEqual(["all emails of the day are used (MAIL_DAILY_LIMIT)"]);
    });

    it("all mail stopped by the setting: what was asked for is counted as over the limit", async () => {
        await start(0);

        await take(2);

        expect(monitoring.counted("mail.")).toEqual({ "mail.over_limit": 2 });
        expect(monitoring.mailProblems).toEqual([]);
    });

    it("a monitoring that throws changes nothing: an email that left is no failure, the places are counted, a failure stays the mail server's", async () => {
        await start(3);
        monitoring.answer.fails = true;

        await expect((await reserveEmail())!.send(MAIL)).resolves.toBeUndefined();
        sendEmail.mockRejectedValue(new mailer.MailSendError("not_accepted", "EENVELOPE 550 at MAIL FROM"));
        await expect((await reserveEmail())!.send(MAIL)).rejects.toBeInstanceOf(mailer.MailSendError);

        expect(sendEmail).toHaveBeenCalledTimes(2);
        expect(await take(4)).toBe(1);
    });
});

describe("one place, one email", () => {
    it("a second send - in a row or at the same moment - throws and sends nothing", async () => {
        await start(5);
        const place = (await reserveEmail())!;

        const both = await Promise.allSettled([place.send(MAIL), place.send(MAIL)]);

        expect(both.map((one) => one.status)).toEqual(["fulfilled", "rejected"]);
        await expect(place.send(MAIL)).rejects.toThrow("good for one email");
        expect(sendEmail).toHaveBeenCalledTimes(1);
        expect(sendEmail).toHaveBeenCalledWith(MAIL);
    });

    it("released: the place is free again, once, and nothing can be sent with it any more", async () => {
        await start(2);
        await take(1);
        const place = (await reserveEmail())!;

        await Promise.all([place.release(), place.release()]);
        await place.release();

        await expect(place.send(MAIL)).rejects.toThrow("good for one email");
        expect(sendEmail).not.toHaveBeenCalled();
        expect(await take(3)).toBe(1);
    });

    it("released after a send: the email has left, the place stays taken", async () => {
        await start(1);
        const place = (await reserveEmail())!;
        await place.send(MAIL);

        await place.release();

        expect(await take(1)).toBe(0);
    });
});

describe("a send that failed", () => {
    it.each([
        ["the mail server was never told the recipient", () => new mailer.MailSendError("not_accepted", "ESOCKET ECONNREFUSED at CONN", true), 1],
        ["the mail server refused",                      () => new mailer.MailSendError("not_accepted", "EENVELOPE 550 at MAIL FROM"),         0],
        ["nobody knows whether the email left",          () => new mailer.MailSendError("uncertain", "DEADLINE"),                              0],
        ["an error that only claims it",                 () => Object.assign(new Error("ECONNREFUSED"), { recipientNeverSent: true }),         0],
    ])("%s", async (_what, failure, free) => {
        await start(1);
        const place = (await reserveEmail())!;
        const error = failure();
        sendEmail.mockRejectedValue(error);

        await expect(place.send(MAIL)).rejects.toBe(error);
        await place.release();

        expect(await take(2)).toBe(free);
    });

    it("the window of the place has ended and another began: a late failure and a late release free nothing in it", async () => {
        await start(2);
        const failing  = (await reserveEmail())!;
        const released = (await reserveEmail())!;
        sendEmail.mockRejectedValue(new mailer.MailSendError("not_accepted", "ESOCKET ECONNREFUSED at CONN", true));
        at(DAY);
        expect(await take(2)).toBe(2);

        await failing.send(MAIL).catch(() => {});
        await released.release();

        expect(await take(1)).toBe(0);
    });
});

describe("the log", () => {
    const lines = () => [...warns.mock.calls, ...errors.mock.calls].map((call) => call.join(" "));

    it("one line at 80 % and one at the limit - refusals, and places that come back and are taken again, add none; the next window says it again", async () => {
        await start(10);

        await take(7);
        expect(lines()).toEqual([]);
        const last = [await reserveEmail(), await reserveEmail(), await reserveEmail()];
        await last[2]!.release();
        await last[1]!.release();
        await take(50);

        expect(lines()).toEqual([
            "[mail-budget] 8 of 10 emails are used; the window ends at 2026-12-28T10:00:00.000Z",
            "[mail-budget] all 10 emails are used; the window ends at 2026-12-28T10:00:00.000Z",
        ]);

        at(DAY);
        await take(50);
        expect(lines()).toHaveLength(4);
    });

    it("a server that starts with the limit already used up says so once", async () => {
        await start(1);
        await take(1);
        const fresh = async () => {
            vi.resetModules();
            ({ reserveEmail } = await import("@/lib/mail-budget"));
        };
        await fresh();
        errors.mockClear();
        at(HOUR);

        await take(20);

        expect(lines()).toEqual(["[mail-budget] all 1 emails are used; the window ends at 2026-12-28T10:00:00.000Z"]);
    });
});
