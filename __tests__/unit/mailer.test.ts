import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import util from "util";
import nodemailer from "nodemailer";
import {
    sendEmail,
    describeMailError,
    describeMailFailure,
    MailSendError,
    configureMailerForTests,
    allowPlaintextToLoopbackForTests,
    resetMailerForTests,
    SMTP_CONNECTION_TIMEOUT_MS,
    SMTP_GREETING_TIMEOUT_MS,
    SMTP_SOCKET_TIMEOUT_MS,
    SMTP_DNS_TIMEOUT_MS,
    MAIL_SEND_DEADLINE_MS,
} from "@/lib/mailer";
import { startSmtp, closedPort, stopAllSmtp, type SmtpScript, type SmtpStub } from "../helpers/smtp-stub";

// lib/mailer.ts with the REAL mail library, talking to a mail server made
// for the test (a few lines of SMTP on a local port - nothing is sent
// anywhere). What is checked: a send cannot hang; a failure is told apart
// into "the server did not take the message" and "nobody knows"; nothing of
// the conversation - the address, the server's words, the credentials -
// comes out through the error; and an attempt is given back only when the
// mail server was certainly never told the recipient - read off what the
// SERVER received, not off what the module says about itself.
//
// The mail server of this file speaks no TLS. lib/mailer.ts refuses such a
// server, so every test here asks for the one exception -
// `allowPlaintextToLoopbackForTests()`: a test, a literal address of this
// computer, not production. What the module does about TLS itself, with
// real TLS: mailer-tls.test.ts.

const RECIPIENT = "person.to.protect@mail-test.example";
const SMTP_USER = "smtp-user-of-the-test";
const SMTP_PASS = "smtp-password-of-the-test";

const MESSAGE = {
    to:      RECIPIENT,
    subject: "Movie Nest: your sign-in code",
    text:    "Your Movie Nest sign-in code: 424242\nhttp://localhost:3000/login/link?token=secret-link-token-of-the-test",
    html:    "<p>424242</p>",
};

/** Sends through the stub on `port` and returns what `sendEmail` threw (null when it did not). */
async function failure(port: number): Promise<{ err: MailSendError | null; ms: number }> {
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
const everything = (err: unknown) =>
    `${String(err)}\n${(err as Error)?.stack}\n${util.inspect(err, { depth: 6, showHidden: true })}\n${JSON.stringify(err, Object.getOwnPropertyNames(err ?? {}))}`;

const PRIVATE = [RECIPIENT, "mail-test.example", "person.to.protect", SMTP_USER, SMTP_PASS, "424242", "secret-link-token", "Recipient address rejected", "stub ESMTP"];

/** Did the mail server receive anything of an envelope - a sender or a recipient? */
const sawEnvelope = (stub: SmtpStub) => stub.commands.includes("MAIL") || stub.commands.includes("RCPT");

/** Has the client closed every connection to this mail server? Waits a moment for it. */
async function closedWithin(stub: SmtpStub, ms = 1500): Promise<boolean> {
    const until = Date.now() + ms;
    while (stub.open() > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
    return stub.open() === 0;
}

/** lib/mailer.ts without comments: they explain what is not done. */
const mailerCode = () => fs.readFileSync(path.join(process.cwd(), "lib/mailer.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

let logged: ReturnType<typeof vi.spyOn>;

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

describe("a message the mail server takes", () => {
    it("is sent once, and the log gets the id of the message - not the recipient", async () => {
        const stub = await startSmtp();

        const { err } = await failure(stub.port);

        expect(err).toBeNull();
        expect(stub.messages).toHaveLength(1);
        expect(stub.messages[0]).toContain(`To: ${RECIPIENT}`);
        expect(stub.connections).toBe(1);
        const said = logged.mock.calls.map((call: unknown[]) => call.map(String).join(" ")).join("\n");
        expect(said).toMatch(/^Email sent: <[^@>]+@sender-test\.example>$/);
        for (const secret of PRIVATE) expect(said).not.toContain(secret);
    });

    it("the three steps, in their order: the session, our sign-in, then the message - and nothing after it", async () => {
        const stub = await startSmtp();

        await failure(stub.port);

        expect(stub.sessions).toEqual([["EHLO", "AUTH", "MAIL", "RCPT", "DATA"]]);
    });

    it("a server that offers no sign-in is sent the message without one, as the library's own transport does", async () => {
        const stub = await startSmtp({ offerAuth: false });

        const { err } = await failure(stub.port);

        expect(err).toBeNull();
        expect(stub.messages).toHaveLength(1);
        expect(stub.commands).not.toContain("AUTH");
    });

    it("...and the same when the server takes sender, recipient and DATA in one packet (PIPELINING)", async () => {
        const stub = await startSmtp({ pipelining: true });

        const { err } = await failure(stub.port);

        expect(err).toBeNull();
        expect(stub.messages).toHaveLength(1);
        expect(stub.messages[0]).toContain(`To: ${RECIPIENT}`);
    });
});

describe("the mail server did not take the message - for sure", () => {
    it.each([
        ["the recipient is refused (the server's answer names the address)", { rcpt: `550 5.1.1 <${RECIPIENT}>: Recipient address rejected: User unknown` }, "EENVELOPE 550 at RCPT TO"],
        ["the recipient is refused for now (4xx)",                           { rcpt: "451 4.3.0 Try again later" },                                         "EENVELOPE 451 at RCPT TO"],
        ["the sender is refused - a quota used up looks like this",          { mailFrom: "550 5.4.5 Daily user sending limit exceeded" },                    "EENVELOPE 550 at MAIL FROM"],
        ["the mail server does not accept our credentials",                  { auth: "535 5.7.8 Username and Password not accepted" },                        "EAUTH 535 at AUTH PLAIN"],
        ["the DATA command is refused - the message is never transmitted",   { data: "554 5.7.1 Not now" },                                                  "EENVELOPE 554 at DATA"],
        ["the message is transmitted and the server answers no",             { final: "554 5.7.1 Message refused as spam" },                                 "EMESSAGE 554 at DATA"],
        ["...or 'not now'",                                                  { final: "451 4.7.1 Try again later" },                                         "EMESSAGE 451 at DATA"],
    ] as Array<[string, SmtpScript, string]>)("%s", async (_what, script, kind) => {
        const stub = await startSmtp(script);

        const { err } = await failure(stub.port);

        expect(err).toBeInstanceOf(MailSendError);
        expect(err!.outcome).toBe("not_accepted");
        expect(err!.kind).toBe(kind);
        expect(stub.connections).toBe(1);                     // no second try
    });

    it("the server accepts the connection and never greets: given up after the greeting limit, not after the library's 30 s", async () => {
        const stub = await startSmtp({ greet: false });

        const { err, ms } = await failure(stub.port);

        expect(err!.outcome).toBe("not_accepted");
        expect(err!.kind).toBe("ETIMEDOUT GREETING_TIMEOUT at CONN");
        expect(ms).toBeLessThan(1500);
        expect(stub.messages).toEqual([]);
    });

    it("nothing listens on the port", async () => {
        const { err } = await failure(await closedPort());

        expect(err!.outcome).toBe("not_accepted");
        expect(err!.kind).toBe("ESOCKET ECONNREFUSED at CONN");
    });

    it("the mail settings are missing: said in words, and nothing is tried", async () => {
        delete process.env.SMTP_PASS;
        const stub = await startSmtp();

        const { err } = await failure(stub.port);

        expect(err!.outcome).toBe("not_accepted");
        expect(err!.kind).toBe("SMTP is not configured: SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS are required");
        expect(stub.connections).toBe(0);
    });

    it("no sender address is configured", async () => {
        delete process.env.FROM_EMAIL;
        const stub = await startSmtp();

        const { err } = await failure(stub.port);

        expect(err).toMatchObject({ outcome: "not_accepted", kind: "FROM_EMAIL is not set" });
        expect(stub.connections).toBe(0);
    });

    // The message was never handed over, so it cannot have been taken -
    // whatever the error looks like. Read off the error alone
    // (`describeMailError`) both of these are "not known".
    it.each([
        ["the connection breaks while the session is set up",   { ehlo: "drop" },      /^ECONNECTION\b/],
        ["the server goes silent while we sign in to it",        { auth: "silence" },   /^ETIMEDOUT SOCKET_TIMEOUT at CONN$/],
    ] as Array<[string, SmtpScript, RegExp]>)("%s: certain, because nothing of the message had left yet", async (_what, script, kind) => {
        const stub = await startSmtp(script);

        const { err } = await failure(stub.port);

        expect(err!.kind).toMatch(kind);
        expect(err!.outcome).toBe("not_accepted");
        expect(describeMailError(Object.assign(new Error("x"), { code: err!.kind.split(" ")[0], command: "CONN" })).outcome).toBe("uncertain");
        expect(sawEnvelope(stub)).toBe(false);
        expect(stub.messages).toEqual([]);
    });
});

describe("nobody knows whether the mail server took the message", () => {
    it("the message is transmitted and the server says nothing more", async () => {
        const stub = await startSmtp({ final: "silence" });

        const { err, ms } = await failure(stub.port);

        expect(stub.messages).toHaveLength(1);                // it HAS the message
        expect(err!.outcome).toBe("uncertain");
        expect(err!.kind).toBe("ETIMEDOUT SOCKET_TIMEOUT at CONN");
        expect(ms).toBeLessThan(2000);
    });

    it("the message is transmitted and the connection breaks before the answer", async () => {
        const stub = await startSmtp({ final: "drop" });

        const { err } = await failure(stub.port);

        expect(stub.messages).toHaveLength(1);
        expect(err!.outcome).toBe("uncertain");
        expect(err!.kind).toMatch(/^ECONNECTION\b/);
    });

    it("the whole send runs out of time after the message was handed over: the server HAS it, and the connection is closed there", async () => {
        const stub = await startSmtp({ final: "silence" });
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 5000, greeting: 5000, socket: 5000, dns: 5000, deadline: 500 });

        const t0 = Date.now();
        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);
        const ms = Date.now() - t0;

        expect(err).toMatchObject({ outcome: "uncertain", kind: "DEADLINE", recipientNeverSent: false });
        expect(stub.messages).toHaveLength(1);
        expect(ms).toBeGreaterThanOrEqual(450);
        expect(ms).toBeLessThan(1500);
        expect(await closedWithin(stub)).toBe(true);
    });
});

describe("the whole send has a limit of its own", () => {
    it("the server answers every step just in time: the send is ENDED at the limit - its connection closed, nothing more said to the server, nothing sent", async () => {
        const stub = await startSmtp({ delayMs: 350 });         // greets at 350 ms, answers EHLO at 700, the sign-in at 1050
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 5000, greeting: 5000, socket: 5000, dns: 5000, deadline: 900 });
        const unhandled = vi.fn();
        process.on("unhandledRejection", unhandled);

        const t0 = Date.now();
        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);
        const ms = Date.now() - t0;
        const closed = await closedWithin(stub);
        const heard = stub.commands.length;
        // Long enough for the sign-in to be answered and an envelope to follow - if the send were still going on.
        await new Promise((resolve) => setTimeout(resolve, 900));
        process.off("unhandledRejection", unhandled);

        // Certain: the message had not been handed over when the send was ended.
        expect(err).toMatchObject({ outcome: "not_accepted", kind: "DEADLINE", recipientNeverSent: false });
        expect(ms).toBeGreaterThanOrEqual(850);
        expect(ms).toBeLessThan(1600);
        expect(closed).toBe(true);
        expect(stub.commands.length).toBe(heard);
        expect(sawEnvelope(stub)).toBe(false);
        expect(stub.messages).toEqual([]);
        expect(unhandled).not.toHaveBeenCalled();
    });

    it("a limit so short that nothing can have happened: no envelope, nothing left open, the same error", async () => {
        const stub = await startSmtp();
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 5000, greeting: 5000, socket: 5000, dns: 5000, deadline: 0 });

        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(err).toMatchObject({ kind: "DEADLINE", recipientNeverSent: false });
        expect(await closedWithin(stub)).toBe(true);
        expect(stub.messages.length).toBe(sawEnvelope(stub) ? stub.messages.length : 0);
        if (err!.outcome === "not_accepted") expect(sawEnvelope(stub)).toBe(false);
    });
});

// ── when an attempt may be given back ───────────────────────
//
// `recipientNeverSent` is the one thing a caller gives an attempt back for.
// Every case is checked from both ends: what the module says, and what the
// mail server RECEIVED. Where the module says "never sent", the server has
// seen neither a sender nor a recipient - that is the proof, and it does not
// come from the module.

describe("recipientNeverSent - the mail server was certainly never told the recipient", () => {
    it.each([
        ["nothing listens on the port",                                    null,                                                      "ESOCKET ECONNREFUSED at CONN"],
        ["the server accepts the connection and never greets",             { greet: false },                                          "ETIMEDOUT GREETING_TIMEOUT at CONN"],
        ["the server refuses EHLO and ends the session",                   { ehlo: "421 4.3.2 Service not available" },               "ECONNECTION 421 at EHLO"],
        ["the switch to TLS is refused",                                   { startTls: "454 4.7.0 TLS not available" },               "ETLS 454 at STARTTLS"],
        ["the switch to TLS is agreed and then never happens",             { startTls: "220 2.0.0 Ready to start TLS" },              "ETIMEDOUT UPGRADE_TIMEOUT at CONN"],
        ["the mail server does not accept OUR sign-in",                    { auth: "535 5.7.8 Username and Password not accepted" },  "EAUTH 535 at AUTH PLAIN"],
        ["...or cannot check it at the moment",                            { auth: "454 4.7.0 Temporary authentication failure" },    "EAUTH 454 at AUTH PLAIN"],
    ] as Array<[string, SmtpScript | null, string]>)("given back: %s", async (_what, script, kind) => {
        const stub = script === null ? null : await startSmtp(script);

        const { err } = await failure(stub ? stub.port : await closedPort());

        expect(err!.kind).toBe(kind);
        expect(err!.outcome).toBe("not_accepted");
        expect(err!.recipientNeverSent).toBe(true);
        expect(describeMailFailure(err).recipientNeverSent).toBe(true);
        if (stub) {
            expect(sawEnvelope(stub)).toBe(false);            // the server's side of the wire
            expect(stub.messages).toEqual([]);
            expect(stub.connections).toBe(1);                 // and no second try
        }
    });

    it.each([
        ["the mail settings are missing", () => { delete process.env.SMTP_PASS; }],
        ["no sender address is configured", () => { delete process.env.FROM_EMAIL; }],
    ] as Array<[string, () => void]>)("given back: %s - nothing was tried at all", async (_what, unset) => {
        unset();
        const stub = await startSmtp();

        const { err } = await failure(stub.port);

        expect(err!.recipientNeverSent).toBe(true);
        expect(stub.connections).toBe(0);
    });

    it.each([
        // Before the envelope, and yet not given back: not in the agreed list.
        ["the server refuses in its greeting - the owner's decision",       { greet: "421 4.7.0 Try again later" },                    "not_accepted", /^EPROTOCOL 421 at CONN$/,              false],
        ["...also with a permanent refusal",                                 { greet: "554 5.7.1 No service for you" },                 "not_accepted", /^EPROTOCOL 554 at CONN$/,              false],
        ["the connection breaks while the session is set up",                { ehlo: "drop" },                                          "not_accepted", /^ECONNECTION\b/,                       false],
        ["the server goes silent while we sign in to it",                    { auth: "silence" },                                       "not_accepted", /^ETIMEDOUT SOCKET_TIMEOUT at CONN$/,   false],
        // The envelope was written: never given back, whatever came of it.
        ["the sender is refused",                                            { mailFrom: "550 5.4.5 Daily user sending limit exceeded" }, "not_accepted", /^EENVELOPE 550 at MAIL FROM$/,       true],
        ["the recipient is refused",                                         { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` },        "not_accepted", /^EENVELOPE 550 at RCPT TO$/,           true],
        ["the recipient is refused for now",                                 { rcpt: "451 4.3.0 Try again later" },                     "not_accepted", /^EENVELOPE 451 at RCPT TO$/,           true],
        ["the DATA command is refused",                                      { data: "554 5.7.1 Not now" },                             "not_accepted", /^EENVELOPE 554 at DATA$/,              true],
        ["the message is transmitted and refused",                           { final: "554 5.7.1 Message refused as spam" },            "not_accepted", /^EMESSAGE 554 at DATA$/,               true],
        ["the message is transmitted and the server says nothing more",      { final: "silence" },                                      "uncertain",    /^ETIMEDOUT SOCKET_TIMEOUT at CONN$/,   true],
        ["the message is transmitted and the connection breaks",             { final: "drop" },                                         "uncertain",    /^ECONNECTION\b/,                       true],
    ] as Array<[string, SmtpScript, string, RegExp, boolean]>)("NOT given back: %s", async (_what, script, outcome, kind, envelopeOnTheWire) => {
        const stub = await startSmtp(script);

        const { err } = await failure(stub.port);

        expect(err!.kind).toMatch(kind);
        expect(err!.outcome).toBe(outcome);
        expect(err!.recipientNeverSent).toBe(false);
        expect(describeMailFailure(err).recipientNeverSent).toBe(false);
        expect(sawEnvelope(stub)).toBe(envelopeOnTheWire);
    });

    it("the whole send runs out of time: NOT given back, however little had happened - running out of time is not on the agreed list", async () => {
        const stub = await startSmtp({ greet: false });
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 2000, greeting: 2000, socket: 2000, dns: 2000, deadline: 300 });

        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);

        expect(err).toMatchObject({ outcome: "not_accepted", kind: "DEADLINE", recipientNeverSent: false });
        expect(sawEnvelope(stub)).toBe(false);
        expect(await closedWithin(stub)).toBe(true);
    });
});

describe("PIPELINING - sender, recipient and DATA leave in one packet", () => {
    it("a refused sender: the server HAS been sent the recipient by then - which is why 'refused at MAIL FROM' is never given back", async () => {
        const stub = await startSmtp({ pipelining: true, mailFrom: "550 5.4.5 Daily user sending limit exceeded" });

        const { err } = await failure(stub.port);

        expect(err!.kind).toBe("EENVELOPE 550 at MAIL FROM");
        expect(err!.outcome).toBe("not_accepted");
        // The error names the sender's stage; the wire says more.
        expect(stub.commands).toContain("RCPT");
        expect(err!.recipientNeverSent).toBe(false);
        expect(stub.messages).toEqual([]);
    });

    it("without PIPELINING the same refusal does stop before the recipient - and is not given back either: the rule does not depend on what a server offers", async () => {
        const stub = await startSmtp({ mailFrom: "550 5.4.5 Daily user sending limit exceeded" });

        const { err } = await failure(stub.port);

        expect(err!.kind).toBe("EENVELOPE 550 at MAIL FROM");
        expect(stub.commands).not.toContain("RCPT");
        expect(err!.recipientNeverSent).toBe(false);
    });

    it.each([
        ["the recipient is refused",                 { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` }],
        ["the DATA command is refused",              { data: "554 5.7.1 Not now" }],
        ["the message is transmitted and refused",   { final: "554 5.7.1 Message refused as spam" }],
        ["silence after the message",                { final: "silence" }],
    ] as Array<[string, SmtpScript]>)("%s: not given back with it either", async (_what, script) => {
        const stub = await startSmtp({ ...script, pipelining: true });

        const { err } = await failure(stub.port);

        expect(err).toBeInstanceOf(MailSendError);
        expect(err!.recipientNeverSent).toBe(false);
        expect(stub.commands).toContain("RCPT");
    });

    it.each([
        ["the server never greets",                   { greet: false },                                          "ETIMEDOUT GREETING_TIMEOUT at CONN"],
        ["the mail server does not accept OUR sign-in", { auth: "535 5.7.8 Username and Password not accepted" }, "EAUTH 535 at AUTH PLAIN"],
    ] as Array<[string, SmtpScript, string]>)("%s: what fails before the message is given back with it as without", async (_what, script, kind) => {
        const stub = await startSmtp({ ...script, pipelining: true });

        const { err } = await failure(stub.port);

        expect(err!.kind).toBe(kind);
        expect(err!.recipientNeverSent).toBe(true);
        expect(sawEnvelope(stub)).toBe(false);
    });
});

describe("one connection for one message - none is used a second time", () => {
    it("two messages: two connections, each a whole session of its own", async () => {
        const stub = await startSmtp();

        await failure(stub.port);
        await failure(stub.port);

        expect(stub.connections).toBe(2);
        expect(stub.sessions).toEqual([
            ["EHLO", "AUTH", "MAIL", "RCPT", "DATA"],
            ["EHLO", "AUTH", "MAIL", "RCPT", "DATA"],
        ]);
        expect(stub.messages).toHaveLength(2);
    });

    it("a send that failed AFTER its envelope leaves nothing behind: the next one has a connection of its own and speaks for itself", async () => {
        const stub = await startSmtp({ rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` });
        const first = await failure(stub.port);
        stub.script({ auth: "535 5.7.8 Username and Password not accepted" });

        const second = await failure(stub.port);

        expect(first.err!.recipientNeverSent).toBe(false);
        expect(second.err!.recipientNeverSent).toBe(true);
        expect(stub.connections).toBe(2);
        // Nothing of an envelope on the second connection: "never sent" is true of it.
        expect(stub.sessions[1]).toEqual(["EHLO", "AUTH"]);
    });

    it("...and the other way round: a send that failed BEFORE its envelope does not make the next one look early", async () => {
        const stub = await startSmtp({ auth: "535 5.7.8 Username and Password not accepted" });
        const first = await failure(stub.port);
        stub.script({ rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` });

        const second = await failure(stub.port);

        expect(first.err!.recipientNeverSent).toBe(true);
        expect(second.err!.recipientNeverSent).toBe(false);
        expect(stub.sessions).toEqual([["EHLO", "AUTH"], ["EHLO", "AUTH", "MAIL", "RCPT"]]);
    });

    it("two sends at the same moment keep apart what each of them knows", async () => {
        const early = await startSmtp({ auth: "535 5.7.8 Username and Password not accepted", delayMs: 120 });
        const late  = await startSmtp({ rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown`, delayMs: 30 });
        configureMailerForTests({ connection: 2000, greeting: 2000, socket: 2000, dns: 2000, deadline: 5000 });
        const send = (port: number) => {
            // The settings are read when the send starts.
            process.env.SMTP_PORT = String(port);
            return sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);
        };

        const [a, b, c] = await Promise.all([send(early.port), send(late.port), send(early.port)]);

        expect([a!.recipientNeverSent, b!.recipientNeverSent, c!.recipientNeverSent]).toEqual([true, false, true]);
        expect(sawEnvelope(early)).toBe(false);
        expect(late.commands).toContain("RCPT");
        expect(early.connections).toBe(2);
        expect(late.connections).toBe(1);
    });
});

describe("who may say that the recipient was never sent", () => {
    it("never together with 'not known'", () => {
        expect(new MailSendError("uncertain", "DEADLINE", true).recipientNeverSent).toBe(false);
        expect(new MailSendError("not_accepted", "EAUTH 535 at AUTH PLAIN", true).recipientNeverSent).toBe(true);
    });

    it("an error says it only when it was told to", () => {
        expect(new MailSendError("not_accepted", "ESOCKET ECONNREFUSED at CONN").recipientNeverSent).toBe(false);
    });

    it("only an error of this module: the library's own error, something that looks like one, a word - none of them", () => {
        const lookAlikes = [
            new Error("connect ECONNREFUSED"),
            Object.assign(new Error("connect ECONNREFUSED"), { code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN" }),
            Object.assign(new Error("x"), { code: "EAUTH", responseCode: 535, command: "AUTH PLAIN", recipientNeverSent: true }),
            { name: "MailSendError", outcome: "not_accepted", kind: "EAUTH", recipientNeverSent: true },
            "ECONNREFUSED", 42, null, undefined,
        ];

        for (const value of lookAlikes) expect(describeMailFailure(value).recipientNeverSent).toBe(false);
    });

    it("the moment the message is handed over is noted BEFORE the call that writes the envelope, once, and is never taken back", () => {
        const code = mailerCode();
        const noted  = code.indexOf("progress.handedOver = true;");
        const handed = code.indexOf("connection.send(");

        expect(noted).toBeGreaterThan(0);
        expect(handed).toBeGreaterThan(noted);
        // Nothing stands between the note and the call.
        expect(code.slice(noted + "progress.handedOver = true;".length, handed).trim()).toBe("");
        expect(code.match(/handedOver\s*=(?!=)/g)).toHaveLength(1);
        expect(code.match(/connection\.send\(/g)).toHaveLength(1);
    });
});

describe("what an error of a failed send carries", () => {
    it.each([
        ["a refused recipient", { rcpt: `550 5.1.1 <${RECIPIENT}>: Recipient address rejected: User unknown` }],
        ["refused credentials", { auth: "535 5.7.8 Username and Password not accepted" }],
        ["a refused message",   { final: `554 5.7.1 Message to <${RECIPIENT}> refused` }],
        ["silence",             { final: "silence" }],
        ["a server that never greets", { greet: false }],
    ] as Array<[string, SmtpScript]>)("%s: no address, no credentials, nothing of the message, not the server's words - however the error is printed", async (_what, script) => {
        const stub = await startSmtp(script);

        const { err } = await failure(stub.port);

        const printed = everything(err);
        for (const secret of PRIVATE) expect(printed).not.toContain(secret);
        // Nothing on it but its own four words.
        expect(Object.keys(err!).sort()).toEqual(["kind", "name", "outcome", "recipientNeverSent"]);
        expect((err as { cause?: unknown }).cause).toBeUndefined();
        expect(describeMailFailure(err).text).toBe(
            `${err!.kind} (${err!.outcome === "not_accepted" ? "not accepted by the mail server" : "result unknown - the email may still arrive"})`,
        );
    });
});

describe("describeMailError - what counts as 'not accepted'", () => {
    const from = (fields: Record<string, unknown>, message = `secret words <${RECIPIENT}>`) => Object.assign(new Error(message), fields);

    it.each([
        [{ code: "EENVELOPE", responseCode: 550, command: "RCPT TO" },                       "not_accepted", "EENVELOPE 550 at RCPT TO"],
        [{ code: "EMESSAGE", responseCode: 451, command: "DATA" },                           "not_accepted", "EMESSAGE 451 at DATA"],
        [{ code: "ECONNECTION", responseCode: 421, command: "CONN" },                        "not_accepted", "ECONNECTION 421 at CONN"],
        [{ code: "EAUTH", command: "API" },                                                   "not_accepted", "EAUTH at API"],
        [{ code: "EDNS", command: "CONN" },                                                   "not_accepted", "EDNS at CONN"],
        [{ code: "ETLS", command: "STARTTLS" },                                               "not_accepted", "ETLS at STARTTLS"],
        [{ code: "ETIMEDOUT", timeoutType: "CONNECT_TIMEOUT", command: "CONN" },              "not_accepted", "ETIMEDOUT CONNECT_TIMEOUT at CONN"],
        [{ code: "ETIMEDOUT", timeoutType: "GREETING_TIMEOUT", command: "CONN" },             "not_accepted", "ETIMEDOUT GREETING_TIMEOUT at CONN"],
        [{ code: "ETIMEDOUT", timeoutType: "UPGRADE_TIMEOUT", command: "CONN" },              "not_accepted", "ETIMEDOUT UPGRADE_TIMEOUT at CONN"],
        [{ code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN" },                  "not_accepted", "ESOCKET ECONNREFUSED at CONN"],
        [{ code: "ESOCKET", originalCode: "ENOTFOUND", command: "CONN" },                     "not_accepted", "ESOCKET ENOTFOUND at CONN"],
        [{ code: "ECONNREFUSED" },                                                            "not_accepted", "ECONNREFUSED"],
        // Not known:
        [{ code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT", command: "CONN" },               "uncertain",    "ETIMEDOUT SOCKET_TIMEOUT at CONN"],
        [{ code: "ETIMEDOUT", command: "CONN" },                                              "uncertain",    "ETIMEDOUT at CONN"],
        [{ code: "ECONNECTION", command: "CONN" },                                            "uncertain",    "ECONNECTION at CONN"],
        [{ code: "ESOCKET", originalCode: "ECONNRESET", command: "CONN" },                    "uncertain",    "ESOCKET ECONNRESET at CONN"],
        [{ code: "ESTREAM", command: "API" },                                                 "uncertain",    "ESTREAM at API"],
        [{ code: "EPROTOCOL", command: "CONN" },                                              "uncertain",    "EPROTOCOL at CONN"],
        [{ code: "ESOMETHINGNEW" },                                                           "uncertain",    "ESOMETHINGNEW"],
        [{},                                                                                  "uncertain",    "UNKNOWN"],
        // A 2xx or 3xx answer code is not a refusal.
        [{ code: "EPROTOCOL", responseCode: 250, command: "CONN" },                           "uncertain",    "EPROTOCOL 250 at CONN"],
    ] as Array<[Record<string, unknown>, string, string]>)("%j -> %s", (fields, outcome, kind) => {
        expect(describeMailError(from(fields))).toEqual({ outcome, kind });
    });

    it("what is not an error at all is 'uncertain'", () => {
        for (const value of [undefined, null, "a string", 42, { code: "EENVELOPE", responseCode: 550 }]) {
            expect(describeMailError(value)).toEqual({ outcome: "uncertain", kind: "UNKNOWN" });
        }
    });

    it("fields that are not plain codes are not repeated - they could carry anything", () => {
        const sly = from({
            code:         `EENVELOPE <${RECIPIENT}>`,
            originalCode: "lower case words",
            timeoutType:  `GREETING_TIMEOUT ${RECIPIENT}`,
            command:      `RCPT TO:<${RECIPIENT}>`,
            responseCode: "550",
            response:     `550 5.1.1 <${RECIPIENT}>`,
            rejected:     [RECIPIENT],
        });

        const described = describeMailError(sly);

        expect(described).toEqual({ outcome: "uncertain", kind: "UNKNOWN" });
        expect(JSON.stringify(described)).not.toContain("mail-test.example");
    });

    it("an error of this module is passed on as it is", () => {
        expect(describeMailError(new MailSendError("not_accepted", "EAUTH 535 at AUTH PLAIN")))
            .toEqual({ outcome: "not_accepted", kind: "EAUTH 535 at AUTH PLAIN" });
    });
});

describe("the limits of a send", () => {
    it("seconds, not the library's minutes", () => {
        expect(SMTP_CONNECTION_TIMEOUT_MS).toBe(10_000);
        expect(SMTP_GREETING_TIMEOUT_MS).toBe(10_000);
        expect(SMTP_SOCKET_TIMEOUT_MS).toBe(20_000);
        expect(SMTP_DNS_TIMEOUT_MS).toBe(10_000);
        expect(MAIL_SEND_DEADLINE_MS).toBe(30_000);
    });

    it("are handed to the mail library, and its own log of the conversation stays off", () => {
        const code = mailerCode();
        const options = /new SMTPConnection\(\{([\s\S]*?)\}\);/.exec(code)![1];

        for (const name of ["connectionTimeout", "greetingTimeout", "socketTimeout", "dnsTimeout"]) expect(options).toContain(name);
        expect(options).not.toMatch(/\b(logger|debug|pool)\b/);
        expect(code).not.toMatch(/\b(logger|debug|pool)\s*:/);
        // How the connection is encrypted comes from one place, and the
        // certificate check is stated - not left to a default.
        expect(options).toContain("...encryptionFor(settings)");
        expect(options).toContain("tls: { rejectUnauthorized: true }");
        // One connection per send, one message per connection, and no
        // retry loop anywhere in the module.
        expect(code.match(/sendMail\(/g)).toHaveLength(1);
        expect(code.match(/new SMTPConnection\(/g)).toHaveLength(1);
        expect(code).not.toMatch(/\bfor\s*\(|\bwhile\s*\(|retry/i);
    });
});

// ── the connection is ours to drive - and ours to close ─────
//
// lib/mailer.ts makes the three calls of a send itself instead of leaving
// them to the mail library's own transport. What follows is what has to stay
// true for that: every connection is closed, nothing is left behind, the
// conversation is the one the library's own transport has, and only the
// part of the library its documentation describes is used. Run this file
// after every update of `nodemailer`
// (`AUTH_AND_SECURITY.md` → "Outgoing mail" → "Updating nodemailer").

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

describe("the same conversation as the mail library's own transport", () => {
    type LibraryError = Error & Record<string, unknown>;

    /** MESSAGE through the library's OWN SMTP transport - what lib/mailer.ts used before it drove the connection itself. */
    async function libraryOwn(port: number): Promise<LibraryError | null> {
        const transporter = nodemailer.createTransport({
            host: "127.0.0.1", port, secure: false,
            auth: { user: SMTP_USER, pass: SMTP_PASS },
            connectionTimeout: 400, greetingTimeout: 400, socketTimeout: 500, dnsTimeout: 400,
        });
        try {
            await transporter.sendMail({ from: process.env.FROM_EMAIL, ...MESSAGE });
            return null;
        } catch (err) {
            return err as LibraryError;
        }
    }

    /** A transmitted message without what is new in every one: its id, its date, the mark between its parts. */
    const comparable = (message: string) => message
        .replace(/^Message-ID: .*$/im, "Message-ID: <id>")
        .replace(/^Date: .*$/im, "Date: <date>")
        .replace(/_NmP-[0-9a-f]+-Part_/g, "_NmP-x-Part_");

    it.each([
        ["a message that is taken",                         {}],
        ["...with the envelope in one packet",              { pipelining: true }],
        ["...by a server that offers no sign-in",           { offerAuth: false }],
        ["a refusal in the greeting",                       { greet: "421 4.7.0 Try again later" }],
        ["no greeting at all",                              { greet: false }],
        ["EHLO refused",                                    { ehlo: "421 4.3.2 Service not available" }],
        ["the connection broken while the session is set up", { ehlo: "drop" }],
        ["the switch to TLS refused",                       { startTls: "454 4.7.0 TLS not available" }],
        ["our sign-in refused",                             { auth: "535 5.7.8 Username and Password not accepted" }],
        ["silence while we sign in",                        { auth: "silence" }],
        ["the sender refused",                              { mailFrom: "550 5.4.5 Daily user sending limit exceeded" }],
        ["the sender refused, envelope in one packet",      { mailFrom: "550 5.4.5 Daily user sending limit exceeded", pipelining: true }],
        ["the recipient refused",                           { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` }],
        ["the recipient refused, envelope in one packet",   { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown`, pipelining: true }],
        ["DATA refused",                                    { data: "554 5.7.1 Not now" }],
        ["the message refused",                             { final: "554 5.7.1 Message refused as spam" }],
        ["silence after the message",                       { final: "silence" }],
        ["the connection broken after the message",         { final: "drop" }],
    ] as Array<[string, SmtpScript]>)("%s: command for command the same, the same message, the same kind of failure", async (_what, script) => {
        const theirs = await startSmtp(script);
        const ours   = await startSmtp(script);

        const libraryError = await libraryOwn(theirs.port);
        const { err } = await failure(ours.port);

        // What each server received - the one thing that matters to a mail server.
        expect(ours.sessions).toEqual(theirs.sessions);
        expect(ours.messages.map(comparable)).toEqual(theirs.messages.map(comparable));
        expect(ours.connections).toBe(theirs.connections);
        // And what the app is told.
        expect(err === null).toBe(libraryError === null);
        if (libraryError) expect(err!.kind).toBe(describeMailError(libraryError).kind);
        expect(await closedWithin(ours)).toBe(true);
    });
});

describe("only the part of the mail library that its documentation describes", () => {
    const code = mailerCode();
    const membersOf = (object: string) =>
        [...new Set([...code.matchAll(new RegExp(`\\b${object}\\.([A-Za-z_$][\\w$]*)`, "g"))].map((match) => match[1]))].sort();

    it("the connection is made with the documented client, and touched through six documented members - nothing else", () => {
        expect(code.match(/new SMTPConnection\(/g)).toHaveLength(1);
        expect(membersOf("connection")).toEqual(["allowsAuth", "close", "connect", "login", "on", "send"]);
        expect([...code.matchAll(/connection\.on\(\s*"([^"]+)"/g)].map((match) => match[1])).toEqual(["error"]);
    });

    it("nothing of the library is reached past its documented entry points, and no member that begins with an underscore", () => {
        const imports = [...code.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]).sort();

        expect(imports).toEqual(["nodemailer", "nodemailer", "nodemailer/lib/smtp-connection"]);
        expect(code).not.toMatch(/\.\s*_[A-Za-z]/);
        expect(code).not.toMatch(/\brequire\(/);
    });

    it("signing in hands over the user and the password, as documented - no field borrowed from the library's own transport", () => {
        expect(code).toMatch(/connection\.login\(\{ user: settings\.user, pass: settings\.pass \},/);
        expect(code).not.toMatch(/\bcredentials\b|\boauth2\b|\bmethod\s*:|\btype\s*:\s*"/);
    });

    it("the message is read through the three members the documentation shows for a transport", () => {
        expect(membersOf("mail")).toEqual(["message"]);
        expect(membersOf("mail\\.message")).toEqual(["createReadStream", "getEnvelope", "messageId"]);
    });

    it("no SMTP of our own: no socket is opened, nothing is written to one, no command and no line ending of the protocol", () => {
        expect(code).not.toMatch(/from\s+"(node:)?(net|tls|dns|dgram)"/);
        expect(code).not.toMatch(/\.write\(|\.end\(|createConnection|\\r\\n/);
        expect(code).not.toMatch(/MAIL FROM|RCPT TO|\bDATA\b|\bQUIT\b|\bRSET\b|\bNOOP\b|\bAUTH (PLAIN|LOGIN)\b/);
    });

    it("the installed library has that part", async () => {
        const SMTPConnection = (await import("nodemailer/lib/smtp-connection")).default;

        expect(typeof SMTPConnection).toBe("function");
        for (const method of ["connect", "login", "send", "close"]) {
            expect(typeof (SMTPConnection.prototype as unknown as Record<string, unknown>)[method]).toBe("function");
        }
    });

    it("a new MAJOR version of the mail library is a reason to stop: read 'Updating nodemailer' in AUTH_AND_SECURITY.md, then change the number here", () => {
        const { version } = JSON.parse(fs.readFileSync(path.join(process.cwd(), "node_modules/nodemailer/package.json"), "utf8")) as { version: string };

        expect(Number(version.split(".")[0])).toBe(10);
    });
});

// ── nothing without TLS ─────────────────────────────────────
//
// Real TLS is in mailer-tls.test.ts. Here: what the rule is made of, and
// that the exception this file itself uses is as narrow as it is said to be.

describe("TLS is required - and the exception for a test's own mail server is narrow", () => {
    it("without the exception the mail server of this file is refused: it is asked for TLS, has none - and hears nothing more", async () => {
        resetMailerForTests();                                     // the exception is off again
        const stub = await startSmtp();
        process.env.SMTP_PORT = String(stub.port);
        configureMailerForTests({ connection: 400, greeting: 400, socket: 500, dns: 400, deadline: 2500 });

        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);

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

        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);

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

        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);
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

        const err = await sendEmail(MESSAGE).then(() => null, (e) => e as MailSendError);

        expect(err!.recipientNeverSent).toBe(true);
        expect(sawEnvelope(stub)).toBe(false);
    });

    it("the rule in the source: port 465 is TLS from the first byte, every other port requires the switch - and nothing in the environment can ask for plain text", () => {
        const code = mailerCode();
        const rule = /function encryptionFor\(settings: Settings\)[^{]*\{([\s\S]*?)\n\}/.exec(code)![1];

        expect(rule).toContain('if (settings.port === 465) return { secure: true, requireTLS: false };');
        expect(rule).toContain("return { secure: false, requireTLS: !plaintextForATest };");
        // The exception: all three, joined by "and".
        expect(rule.replace(/\s+/g, " ")).toContain('plaintextToLoopbackForTests && process.env.NODE_ENV !== "production" && isLoopbackAddress(settings.host)');
        // The only thing of the environment the rule reads is whether this is production.
        expect(rule.match(/process\.env\.\w+/g)).toEqual(["process.env.NODE_ENV"]);
        // One place sets the flag to true, and it is the function a test calls.
        expect(code.match(/plaintextToLoopbackForTests = true/g)).toHaveLength(1);
        expect(code).toMatch(/export function allowPlaintextToLoopbackForTests\(\): void \{\s*plaintextToLoopbackForTests = true;\s*\}/);
        // Nothing that weakens TLS is said anywhere in the module.
        expect(code).not.toMatch(/rejectUnauthorized:\s*false|ignoreTLS|opportunisticTLS|NODE_TLS_REJECT_UNAUTHORIZED|checkServerIdentity|secure:\s*false,\s*requireTLS:\s*false/);
        expect(code.match(/rejectUnauthorized/g)).toHaveLength(1);
    });

    it("no code of the app calls the exception - only tests do", () => {
        const offenders: string[] = [];
        const walk = (dir: string) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "__tests__" || entry.name.startsWith(".")) continue;
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) { walk(full); continue; }
                if (!/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) continue;
                const text = fs.readFileSync(full, "utf8");
                if (text.includes("allowPlaintextToLoopbackForTests") && path.relative(process.cwd(), full) !== path.join("lib", "mailer.ts")) offenders.push(path.relative(process.cwd(), full));
            }
        };
        walk(process.cwd());

        expect(offenders).toEqual([]);
    });
});

describe("the same conversation as the mail library's own transport - when TLS is required", () => {
    type LibraryError = Error & Record<string, unknown>;

    /** MESSAGE through the library's OWN transport, told to require TLS the way lib/mailer.ts tells its connection. */
    async function libraryOwn(port: number): Promise<LibraryError | null> {
        const transporter = nodemailer.createTransport({
            host: "127.0.0.1", port, secure: false, requireTLS: true, tls: { rejectUnauthorized: true },
            auth: { user: SMTP_USER, pass: SMTP_PASS },
            connectionTimeout: 400, greetingTimeout: 400, socketTimeout: 500, dnsTimeout: 400,
        });
        try {
            await transporter.sendMail({ from: process.env.FROM_EMAIL, ...MESSAGE });
            return null;
        } catch (err) {
            return err as LibraryError;
        }
    }

    it.each([
        ["a server that offers no TLS",                          {}],
        ["a server that offers TLS and refuses it",              { startTls: "454 4.7.0 TLS not available" }],
        ["a server that agrees to TLS and never starts it",      { startTls: "220 2.0.0 Ready to start TLS" }],
        ["a server that refuses EHLO outright",                  { ehlo: "502 5.5.1 Command not recognized" }],
        ["a server that never greets",                           { greet: false }],
    ] as Array<[string, SmtpScript]>)("%s: command for command the same, nothing sent by either, the same kind of failure", async (_what, script) => {
        resetMailerForTests();                                     // no exception: TLS is required, as in production
        const theirs = await startSmtp(script);
        const ours   = await startSmtp(script);

        const libraryError = await libraryOwn(theirs.port);
        const { err } = await failure(ours.port);

        expect(libraryError).not.toBeNull();
        expect(err).not.toBeNull();
        expect(ours.sessions).toEqual(theirs.sessions);
        expect(ours.messages).toEqual([]);
        expect(theirs.messages).toEqual([]);
        expect(ours.commands).not.toContain("AUTH");
        expect(err!.kind).toBe(describeMailError(libraryError).kind);
        expect(await closedWithin(ours)).toBe(true);
    });
});
