import { describe, it, expect, vi } from "vitest";
import {
    sendEmail,
    describeMailError,
    describeMailFailure,
    MailSendError,
    configureMailerForTests,
} from "@/lib/mailer";
import { startSmtp, closedPort, type SmtpScript } from "../helpers/smtp-stub";
import { RECIPIENT, MESSAGE, PRIVATE, failure, everything, sawEnvelope, closedWithin, logged, setUpMailStand } from "../helpers/mail-stand";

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
// computer, not production (`helpers/mail-stand.ts`). What the module does
// about TLS itself, with real TLS: mailer-tls.test.ts. How its connections
// end: mailer-connections.test.ts. Its conversation next to the mail
// library's own: mailer-library-contract.test.ts. What needs no mail server
// at all: `__tests__/unit/mailer.test.ts`.

setUpMailStand();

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

describe("a recipient that is not one plain address", () => {
    it.each([
        ["a list",                       "alice+,bob@mail-test.example"],
        ["a list of two addresses",      "alice@mail-test.example, bob@mail-test.example"],
        ["a display name, not closed",   "alice+<bob@mail-test.example"],
        ["a display name",               "Alice <bob@mail-test.example>"],
        ["a group",                      "alice+:bob@mail-test.example"],
    ])("%s: nobody gets the message - the mail server is not even connected to", async (_what, to) => {
        const stub = await startSmtp();
        process.env.SMTP_PORT = String(stub.port);

        const err = await sendEmail({ ...MESSAGE, to }).then(() => null, (e: unknown) => e as MailSendError);

        expect(err).toBeInstanceOf(MailSendError);
        expect(err).toMatchObject({ outcome: "not_accepted", kind: "EENVELOPE at API", recipientNeverSent: false, recipientRefused: true });
        expect(everything(err)).not.toContain("mail-test.example");
        expect(stub.connections).toBe(0);
    });

    it("an international address is one: the domain goes out in its ASCII form", async () => {
        const stub = await startSmtp();
        process.env.SMTP_PORT = String(stub.port);

        await sendEmail({ ...MESSAGE, to: "person@тест.example" });

        expect(stub.messages).toHaveLength(1);
        expect(stub.messages[0]).toContain("To: person@xn--e1aybc.example");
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
        expect(err!.recipientRefused).toBe(kind.endsWith("RCPT TO"));
        expect(stub.connections).toBe(1);                     // no second try
    });

    it("the address of the sender is none: a failure of our mail, with the same code as a wrong recipient", async () => {
        const stub = await startSmtp();
        process.env.FROM_EMAIL = "no address";

        const { err } = await failure(stub.port);

        expect(err).toMatchObject({ outcome: "not_accepted", recipientRefused: false });
        expect(err!.kind).toMatch(/^EENVELOPE/);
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
        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);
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
        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);
        const ms = Date.now() - t0;
        const closed = await closedWithin(stub);
        const heard = stub.commands.length;
        // The sign-in is answered 150 ms after the limit, and an envelope would follow at once - if the send were still going on.
        await new Promise((resolve) => setTimeout(resolve, 450));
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

        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);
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

        const err = await sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);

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
        expect(err!.recipientRefused).toBe("rcpt" in script);
        expect(stub.commands).toContain("RCPT");
    });

    it.each([
        ["it had refused the recipient: that refusal is the result",     { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown` }, "not_accepted", /^EENVELOPE 550 at RCPT TO$/],
        ["it had refused nothing: the result is not known",              {},                                                  "uncertain",    /^ECONNECTION\b/],
    ] as Array<[string, SmtpScript, string, RegExp]>)("the server closes the connection instead of answering DATA - %s", async (_what, script, outcome, kind) => {
        const stub = await startSmtp({ ...script, data: "drop", pipelining: true });

        const { err } = await failure(stub.port);

        expect(err!.kind).toMatch(kind);
        expect(err!.outcome).toBe(outcome);
        expect(err!.recipientNeverSent).toBe(false);
        expect(stub.messages).toEqual([]);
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
            return sendEmail(MESSAGE).then(() => null, (e: unknown) => e as MailSendError);
        };

        const [a, b, c] = await Promise.all([send(early.port), send(late.port), send(early.port)]);

        expect([a!.recipientNeverSent, b!.recipientNeverSent, c!.recipientNeverSent]).toEqual([true, false, true]);
        expect(sawEnvelope(early)).toBe(false);
        expect(late.commands).toContain("RCPT");
        expect(early.connections).toBe(2);
        expect(late.connections).toBe(1);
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
        // Nothing on it but its own five words.
        expect(Object.keys(err!).sort()).toEqual(["kind", "name", "outcome", "recipientNeverSent", "recipientRefused"]);
        expect((err as { cause?: unknown }).cause).toBeUndefined();
        expect(describeMailFailure(err).text).toBe(
            `${err!.kind} (${err!.outcome === "not_accepted" ? "not accepted by the mail server" : "result unknown - the email may still arrive"})`,
        );
    });
});
