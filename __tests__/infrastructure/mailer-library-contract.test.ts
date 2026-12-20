import { describe, it, expect } from "vitest";
import nodemailer from "nodemailer";
import { describeMailError, resetMailerForTests } from "@/lib/mailer";
import { startSmtp, type SmtpScript } from "../helpers/smtp-stub";
import { RECIPIENT, SMTP_USER, SMTP_PASS, MESSAGE, failure, closedWithin, setUpMailStand } from "../helpers/mail-stand";

// The contract with the mail library. lib/mailer.ts drives the connection
// itself, and what a mail server RECEIVES from it has to be what it receives
// from the library's own transport: command for command, the same message,
// the same kind of failure. This is what makes an update of `nodemailer`
// checkable - run the mail files of this folder after every one
// (`AUTH_AND_SECURITY.md` → "Outgoing mail" → "Updating nodemailer").

setUpMailStand();

describe("the same conversation as the mail library's own transport", () => {
    type LibraryError = Error & Record<string, unknown>;

    /** MESSAGE through the library's OWN SMTP transport. */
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
        ["the recipient refused and the connection closed, envelope in one packet", { rcpt: `550 5.1.1 <${RECIPIENT}>: User unknown`, data: "drop", pipelining: true }],
        ["DATA refused",                                    { data: "554 5.7.1 Not now" }],
        ["the message refused",                             { final: "554 5.7.1 Message refused as spam" }],
        ["silence after the message",                       { final: "silence" }],
        ["the connection broken after the message",         { final: "drop" }],
    ] as Array<[string, SmtpScript]>)("%s: command for command the same, the same message, the same kind of failure", async (_what, script) => {
        const theirs = await startSmtp(script);
        const ours   = await startSmtp(script);

        // At the same moment: each has a mail server of its own, and a silent one is waited for once.
        const [libraryError, { err }] = await Promise.all([libraryOwn(theirs.port), failure(ours.port)]);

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

        const [libraryError, { err }] = await Promise.all([libraryOwn(theirs.port), failure(ours.port)]);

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
