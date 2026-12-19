import { describe, it, expect, vi } from "vitest";
import { sendEmail, MailSendError, configureMailerForTests, resetMailerForTests } from "@/lib/mailer";
import { startSmtp, type SmtpScript } from "../helpers/smtp-stub";
import { RECIPIENT, MESSAGE, failure, sawEnvelope, closedWithin, setUpMailStand } from "../helpers/mail-stand";

// lib/mailer.ts makes the three calls of a send itself instead of leaving
// them to the mail library's own transport. What has to stay true for that,
// against a mail server made for the test: every connection is closed and
// nothing is left behind - and a mail server without TLS is refused unless
// every condition of the exception for a test holds. Run the mail files of
// this folder after every update of `nodemailer`
// (`AUTH_AND_SECURITY.md` → "Outgoing mail" → "Updating nodemailer").

setUpMailStand();

describe("every way a send ends closes its connection", () => {
    it.each([
        ["the message is taken",                              {}],
        ["...by a server that offers no sign-in",             { offerAuth: false }],
        ["...with the envelope in one packet",                { pipelining: true }],
        ["the greeting is a refusal",                         { greet: "421 4.7.0 Try again later" }],
        ["the server never greets (time-out)",                { greet: false }],
        ["EHLO is refused",                                   { ehlo: "421 4.3.2 Service not available" }],
        ["the switch to TLS is refused",                      { startTls: "454 4.7.0 TLS not available" }],
        ["the switch to TLS never happens (time-out)",        { startTls: "220 2.0.0 Ready to start TLS" }],
        ["our sign-in is refused",                            { auth: "535 5.7.8 Username and Password not accepted" }],
        ["silence while we sign in (time-out)",               { auth: "silence" }],
        ["the sender is refused",                             { mailFrom: "550 5.4.5 Daily user sending limit exceeded" }],
        ["the recipient is refused",                          { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` }],
        ["the recipient is refused, envelope in one packet",  { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown`, pipelining: true }],
        ["DATA is refused",                                   { data: "554 5.7.1 Not now" }],
        ["the message is refused",                            { final: "554 5.7.1 Message refused as spam" }],
        ["silence after the message (time-out)",              { final: "silence" }],
    ] as Array<[string, SmtpScript]>)("%s", async (_what, script) => {
        const stub = await startSmtp(script);

        await failure(stub.port);

        expect(stub.connections).toBe(1);
        expect(await closedWithin(stub)).toBe(true);
    });
});

describe("nothing is left behind", () => {
    it("sixty sends - taken, refused, broken, timed out; one after another and at once: one connection each, none left open, no listener piling up", async () => {
        const warnings: string[] = [];
        const onWarning = (warning: Error) => warnings.push(`${warning.name}: ${warning.message}`);
        process.on("warning", onWarning);
        const listeners = () => JSON.stringify(process.eventNames().map(String).sort().map((name) => [name, process.listenerCount(name)]));
        const before = listeners();
        const stub = await startSmtp();
        const scripts: SmtpScript[] = [
            {},
            { auth: "535 5.7.8 Username and Password not accepted" },
            { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` },
            { greet: false },
            { final: "554 5.7.1 Message refused as spam" },
            { ehlo: "drop" },
        ];

        for (let i = 0; i < 30; i++) {
            stub.script(scripts[i % scripts.length]);
            await failure(stub.port);
        }
        for (const script of [scripts[0], scripts[3], scripts[2]]) {
            stub.script(script);
            await Promise.all(Array.from({ length: 10 }, () => failure(stub.port)));
        }
        const closed = await closedWithin(stub);
        await new Promise((resolve) => setTimeout(resolve, 50));     // a warning is emitted a tick later
        const after = listeners();
        process.off("warning", onWarning);

        expect(stub.connections).toBe(60);
        expect(closed).toBe(true);
        expect(warnings).toEqual([]);
        expect(after).toBe(before);
        // Transmitted once each: 15 that were taken, and the 5 the server refused after reading them.
        expect(stub.messages).toHaveLength(15 + 5);
    });
});

// Real TLS is in mailer-tls.test.ts. Here: that the exception the mail
// tests themselves use is as narrow as it is said to be. The rule in the
// source: `__tests__/unit/mailer.test.ts`.

describe("TLS is required - and the exception for a test's own mail server is narrow", () => {
    it("without the exception the mail server of this file is refused: it is asked for TLS, has none - and hears nothing more", async () => {
        resetMailerForTests();                                     // the exception is off again
        const stub = await startSmtp();
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 400, greeting: 400, socket: 500, dns: 400, deadline: 2500 });

        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);

        expect(err).toMatchObject({ outcome: "not_accepted", kind: "ETLS 454 at STARTTLS" });
        expect(stub.commands).toEqual(["EHLO", "STAR"]);            // no AUTH: the password was never sent
        expect(stub.messages).toEqual([]);
        expect(await closedWithin(stub)).toBe(true);
    });

    it("the exception does not reach a server that is NAMED: 'localhost' is not a literal address of this computer", async () => {
        const stub = await startSmtp();
        process.env.SMTP_HOST = "localhost";
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 400, greeting: 400, socket: 500, dns: 400, deadline: 2500 });

        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);

        expect(err).toMatchObject({ outcome: "not_accepted" });
        expect(err!.kind).toMatch(/^(ETLS 454 at STARTTLS|ESOCKET ECONNREFUSED at CONN)$/);    // refused for TLS - or not even reached over IPv6
        expect(stub.commands).not.toContain("AUTH");
        expect(stub.messages).toEqual([]);
    });

    it("the exception does not exist in production", async () => {
        const stub = await startSmtp();
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 400, greeting: 400, socket: 500, dns: 400, deadline: 2500 });
        vi.stubEnv("NODE_ENV", "production");

        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);
        vi.unstubAllEnvs();

        expect(err).toMatchObject({ outcome: "not_accepted", kind: "ETLS 454 at STARTTLS" });
        expect(stub.commands).toEqual(["EHLO", "STAR"]);
        expect(stub.messages).toEqual([]);
    });

    it("a refused switch to TLS is given back to the address: the mail server was never told it", async () => {
        resetMailerForTests();
        const stub = await startSmtp();
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 400, greeting: 400, socket: 500, dns: 400, deadline: 2500 });

        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);

        expect(err!.recipientNeverSent).toBe(true);
        expect(sawEnvelope(stub)).toBe(false);
    });
});
