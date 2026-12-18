import { beforeEach, afterEach, vi, type MockInstance } from "vitest";
import util from "util";
import {
    sendEmail,
    MailSendError,
    configureMailerForTests,
    allowPlaintextToLoopbackForTests,
    resetMailerForTests,
} from "@/lib/mailer";
import { stopAllSmtp, type SmtpStub } from "./smtp-stub";

// What the mail tests of `__tests__/infrastructure/` share: the made-up
// message, the send through lib/mailer.ts with limits short enough to wait
// out, and what is read off the mail server of a test (`smtp-stub.ts`).

export const RECIPIENT = "person.to.protect@mail-test.example";
export const SMTP_USER = "smtp-user-of-the-test";
export const SMTP_PASS = "smtp-password-of-the-test";

export const MESSAGE = {
    to:      RECIPIENT,
    subject: "Movie Nest: your sign-in code",
    text:    "Your Movie Nest sign-in code: 424242\nhttp://localhost:3000/login/link?token=secret-link-token-of-the-test",
    html:    "<p>424242</p>",
};

/** Sends through the stub on `port` and returns what `sendEmail` threw (null when it did not). */
export async function failure(port: number): Promise<{ err: MailSendError | null; ms: number }> {
    process.env.SMTP_PORT = String(port);
    configureMailerForTests({ connection: 400, greeting: 400, socket: 500, dns: 400, deadline: 2500 });
    const t0 = Date.now();
    try {
        await sendEmail(MESSAGE);
        return { err: null, ms: Date.now() - t0 };
    } catch (err) {
        return { err: err as MailSendError, ms: Date.now() - t0 };
    }
}

/** Everything that could be read off an error by somebody who logs it. */
export const everything = (err: unknown) =>
    `${String(err)}\n${(err as Error)?.stack}\n${util.inspect(err, { depth: 6, showHidden: true })}\n${JSON.stringify(err, Object.getOwnPropertyNames(err ?? {}))}`;

export const PRIVATE = [RECIPIENT, "mail-test.example", "person.to.protect", SMTP_USER, SMTP_PASS, "424242", "secret-link-token", "Recipient address rejected", "stub ESMTP"];

/** Did the mail server receive anything of an envelope - a sender or a recipient? */
export const sawEnvelope = (stub: SmtpStub) => stub.commands.includes("MAIL") || stub.commands.includes("RCPT");

/** Has the client closed every connection to this mail server? Waits a moment for it. */
export async function closedWithin(stub: SmtpStub, ms = 1500): Promise<boolean> {
    const until = Date.now() + ms;
    while (stub.open() > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
    return stub.open() === 0;
}

/** What the mail module wrote to the log in the test that runs now. */
export let logged: MockInstance<typeof console.log>;

/**
 * Call once at the top of a test file: every test gets the mail settings of
 * a stub on this computer and the exception that lets such a stub be spoken
 * to without TLS, and leaves none of it behind.
 */
export function setUpMailStand(): void {
    beforeEach(() => {
        process.env.SMTP_HOST  = "127.0.0.1";
        process.env.SMTP_USER  = SMTP_USER;
        process.env.SMTP_PASS  = SMTP_PASS;
        process.env.FROM_EMAIL = "noreply@sender-test.example";
        allowPlaintextToLoopbackForTests();
        logged = vi.spyOn(console, "log").mockImplementation(() => {});
    });

    afterEach(async () => {
        logged.mockRestore();
        resetMailerForTests();
        await stopAllSmtp();
        for (const name of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "FROM_EMAIL"]) delete process.env[name];
    });
}
