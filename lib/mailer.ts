import nodemailer from "nodemailer";
import type { Transport } from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { isKnownCode, isMailWord } from "@/lib/error-kind";

/**
 * Outgoing mail: the one place a message leaves the app (sign-in code and
 * link, account-deletion confirmation and the notice after it). Guarantees:
 *
 *  - A send cannot hold a request for long. Every stage has a limit of
 *    seconds (the library's defaults are minutes: 2 to connect, 10 of
 *    silence), and so does the whole send - when that runs out, the send is
 *    ended and its connection closed.
 *  - A failure is a `MailSendError` with one of two outcomes:
 *      "not_accepted"  certain: the server refused, or the send never got as
 *                      far as handing the message over;
 *      "uncertain"     the connection went silent or broke with no refusal
 *                      before it, or the send ran out of time, after the
 *                      hand-over. The message may still arrive. Anything
 *                      unrecognised is "uncertain".
 *  - The module drives the THREE STEPS itself, on one connection made for
 *    this message and closed after it: connect (name lookup, greeting, EHLO,
 *    TLS), sign in, hand over (sender, recipient, body). It records the
 *    hand-over (`handedOver`); before it, the recipient's address cannot
 *    have reached the server - a fact of our code, not read off an error.
 *    The library's errors cannot tell the step: with PIPELINING it writes
 *    sender, recipient and DATA in ONE packet, so even "sender refused" does
 *    not prove the recipient was not sent. A connection that breaks or goes
 *    silent is reported "at CONN" - or, when the server had refused the
 *    sender or the recipient before that, as the refusal.
 *  - `recipientNeverSent` (the attempt may be given back: `lib/rate-limit.ts`,
 *    "Giving a counted request back") is true only when the send failed
 *    before the hand-over AND the failure is on the agreed list
 *    (`isAgreedEarlyFailure`). False in every case of doubt.
 *  - Nothing personal reaches a log: the library's error carries the server's
 *    answer ("550 5.1.1 <person@example.com>: Recipient address rejected")
 *    and the refused addresses, so it never leaves this module. A
 *    `MailSendError` holds only fixed words and numbers: the library's error
 *    code, the SMTP answer code, the stage.
 *  - No message is sent twice: no retry, and no connection is reused.
 *  - Nothing leaves without TLS - not the SMTP password, a code or a link:
 *    TLS from the first byte on port 465, required STARTTLS on any other
 *    port, no fallback to plain text (the library's default), certificate
 *    and name always checked. Set in `encryptionFor`.
 */

export const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
export const SMTP_GREETING_TIMEOUT_MS   = 10_000;
/** Silence of the mail server in the middle of a conversation. */
export const SMTP_SOCKET_TIMEOUT_MS     = 20_000;
export const SMTP_DNS_TIMEOUT_MS        = 10_000;
/**
 * The whole send, whatever the stages add up to: a server that answers
 * every step just in time must not hold a request for minutes either.
 */
export const MAIL_SEND_DEADLINE_MS      = 30_000;

type Limits = { connection: number; greeting: number; socket: number; dns: number; deadline: number };
const DEFAULT_LIMITS: Limits = {
    connection: SMTP_CONNECTION_TIMEOUT_MS,
    greeting:   SMTP_GREETING_TIMEOUT_MS,
    socket:     SMTP_SOCKET_TIMEOUT_MS,
    dns:        SMTP_DNS_TIMEOUT_MS,
    deadline:   MAIL_SEND_DEADLINE_MS,
};
let limits: Limits = DEFAULT_LIMITS;

// ── failures ─────────────────────────────────────────────────────────────────

export type MailFailure = "not_accepted" | "uncertain";

/**
 * The only error `sendEmail` throws. `kind` is safe to log: fixed words and
 * numbers, never text that came from the mail server or from a request.
 * `recipientNeverSent`: it is CERTAIN that the recipient's address was not
 * passed to the mail server, and the failure is of a kind for which an
 * attempt is given back. False whenever that is not certain.
 * `recipientRefused`: the failure speaks of this one address, not of our mail.
 */
export class MailSendError extends Error {
    readonly outcome: MailFailure;
    readonly kind: string;
    readonly recipientNeverSent: boolean;
    readonly recipientRefused: boolean;

    constructor(outcome: MailFailure, kind: string, recipientNeverSent = false, recipientRefused = false) {
        super(
            outcome === "not_accepted"
                ? `The mail server did not take the message (${kind})`
                : `It is not known whether the mail server took the message (${kind})`,
        );
        this.name    = "MailSendError";
        this.outcome = outcome;
        this.kind    = kind;
        // Never for a result that is not known.
        this.recipientNeverSent = outcome === "not_accepted" && recipientNeverSent;
        this.recipientRefused = recipientRefused;
    }
}

type Fields = {
    code: string | null;
    originalCode: string | null;
    timeoutType: string | null;
    command: string | null;
    responseCode: number | null;
};

/** The fields of the mail library's error that are plain codes. Never its text. */
function readFields(err: Error): Fields {
    const raw = err as {
        code?: unknown; originalCode?: unknown; responseCode?: unknown; command?: unknown; timeoutType?: unknown;
    };
    return {
        code:         isKnownCode(raw.code) ? raw.code : null,
        originalCode: isKnownCode(raw.originalCode) ? raw.originalCode : null,
        timeoutType:  isMailWord(raw.timeoutType) ? raw.timeoutType : null,
        command:      isMailWord(raw.command) ? raw.command : null,
        responseCode:
            typeof raw.responseCode === "number" && Number.isInteger(raw.responseCode) &&
            raw.responseCode >= 200 && raw.responseCode <= 599
                ? raw.responseCode
                : null,
    };
}

/** Time-outs of the mail library that end a connection before any message was offered. */
const BEFORE_A_SESSION = new Set(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"]);
/** System errors of a connection that was never made. */
const NEVER_CONNECTED = new Set([
    "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENETDOWN",
]);
/**
 * Codes of the mail library that are raised only before a message is
 * handed over: name lookup, TLS set-up, signing in to the mail server, and
 * sender / recipient / message refused or unusable.
 */
const BEFORE_A_MESSAGE = new Set(["EDNS", "ETLS", "EAUTH", "EENVELOPE", "EMESSAGE"]);

/**
 * What a failed send was, read from the library error's codes (its code,
 * the SMTP answer code, the kind of time-out, the stage) - never its text.
 * "not_accepted" needs a positive reason; everything else is "uncertain".
 *
 * It cannot know whether the message had been handed over, so nobody is
 * given an attempt back on its word: `sendEmail` decides that (`failedSend`).
 */
export function describeMailError(err: unknown): { outcome: MailFailure; kind: string } {
    if (err instanceof MailSendError) return { outcome: err.outcome, kind: err.kind };
    if (!(err instanceof Error)) return { outcome: "uncertain", kind: "UNKNOWN" };

    const { code, originalCode, timeoutType, command, responseCode } = readFields(err);

    const kind = [
        code ?? "UNKNOWN",
        originalCode,
        timeoutType,
        responseCode === null ? null : String(responseCode),
        command === null ? null : `at ${command}`,
    ].filter((part): part is string => part !== null).join(" ");

    const notAccepted =
        // The mail server answered, and the answer was a refusal - at
        // whichever stage, the last one included.
        (responseCode !== null && responseCode >= 400) ||
        (code !== null && BEFORE_A_MESSAGE.has(code)) ||
        (timeoutType !== null && BEFORE_A_SESSION.has(timeoutType)) ||
        (originalCode !== null && NEVER_CONNECTED.has(originalCode)) ||
        (code !== null && NEVER_CONNECTED.has(code));

    return { outcome: notAccepted ? "not_accepted" : "uncertain", kind };
}

/** The mail server was never reached: no such name, or nothing accepted the connection. */
const NEVER_REACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
/** Commands that set a session up - before signing in, and long before a message. */
const SESSION_SETUP = new Set(["EHLO", "HELO", "LHLO", "STARTTLS"]);

/**
 * The agreed list of failure kinds an attempt is given back for. It only
 * NARROWS: it is asked only about a send that failed before the hand-over,
 * and that fact, not this list, makes it certain the recipient was not sent.
 *
 * In: the mail server's name not found; the connection refused; a time-out
 * while connecting, in the greeting or in the switch to TLS; the switch to
 * TLS refused or broken off (`ETLS`); OUR sign-in refused; EHLO / HELO /
 * STARTTLS refused.
 *
 * Deliberately NOT in, though also before the hand-over: a refusal in the
 * greeting itself, an unreachable network, a connection that breaks or goes
 * silent during set-up, a server certificate that does not check out
 * (reported as `ESOCKET` with the certificate's code, not as `ETLS`), and
 * anything this module does not know.
 */
function isAgreedEarlyFailure(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const { code, originalCode, timeoutType, command } = readFields(err);
    return (
        code === "EDNS" || code === "ETLS" || code === "EAUTH" ||
        (timeoutType !== null && BEFORE_A_SESSION.has(timeoutType)) ||
        (originalCode !== null && NEVER_REACHED.has(originalCode)) ||
        (code !== null && NEVER_REACHED.has(code)) ||
        (command !== null && SESSION_SETUP.has(command))
    );
}

/**
 * The mail server refused the address of the recipient, or the library did not
 * take it. Only then does the library list who was rejected: an address of the
 * sender that is wrong has the same code without such a list.
 */
function refusesRecipient(err: unknown): boolean {
    return err instanceof Error && readFields(err).code === "EENVELOPE" && Array.isArray((err as { rejected?: unknown }).rejected);
}

/**
 * For a log line, and for the caller's decision about the attempt. Safe for
 * any value a `catch` can receive: only an error of this module can say
 * that the recipient was never sent, or was refused.
 */
export function describeMailFailure(err: unknown): { outcome: MailFailure; text: string; recipientNeverSent: boolean; recipientRefused: boolean } {
    const { outcome, kind } = describeMailError(err);
    return {
        outcome,
        text: `${kind} (${outcome === "not_accepted" ? "not accepted by the mail server" : "result unknown - the email may still arrive"})`,
        recipientNeverSent: err instanceof MailSendError && err.recipientNeverSent,
        recipientRefused:   err instanceof MailSendError && err.recipientRefused,
    };
}

// ── sending ──────────────────────────────────────────────────────────────────

type Settings = { host: string; port: number; user: string; pass: string };

function smtpSettings(): Settings {
    const host  = process.env.SMTP_HOST;
    const port  = process.env.SMTP_PORT;
    const user  = process.env.SMTP_USER;
    const pass  = process.env.SMTP_PASS;

    if (!host || !port || !user || !pass) {
        // Nothing was tried at all.
        throw new MailSendError(
            "not_accepted",
            "SMTP is not configured: SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS are required",
            true,
        );
    }
    return { host, port: Number(port), user, pass };
}

/**
 * A literal address of THIS computer: 127.0.0.0/8 or ::1. Not a name - a
 * name ("localhost" included) is turned into an address by somebody else.
 */
function isLoopbackAddress(host: string): boolean {
    if (host === "::1") return true;
    const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    return octets !== null && octets.slice(1).every((octet) => Number(octet) <= 255);
}

/** Set by `allowPlaintextToLoopbackForTests()` only. Nothing in the environment can set it. */
let plaintextToLoopbackForTests = false;

/**
 * How the connection to the mail server is encrypted - two ways, no third:
 *
 *  - port 465: TLS from the first byte (`secure`); a server that does not
 *    speak TLS there is never sent an SMTP command;
 *  - any other port: plain text that MUST switch to TLS before anything else
 *    is said (`requireTLS`): the library asks for STARTTLS even when it was
 *    not offered and ends the send when the switch fails. Without it the
 *    library goes on in plain text - what an attacker between the app and
 *    the mail server gets by removing the offer from the server's answer.
 *
 * One exception, for a mail server made for a TEST, when all three hold: a
 * test called `allowPlaintextToLoopbackForTests()`; the host is a literal
 * address of this computer; the process is not production (`server.js`
 * makes every served app "production" unless started with `--dev`). No
 * environment setting switches it on, so no configuration mistake reaches
 * it - and never for a mail server on another machine.
 */
function encryptionFor(settings: Settings): { secure: boolean; requireTLS: boolean } {
    if (settings.port === 465) return { secure: true, requireTLS: false };
    const plaintextForATest =
        plaintextToLoopbackForTests &&
        process.env.NODE_ENV !== "production" &&
        isLoopbackAddress(settings.host);
    return { secure: false, requireTLS: !plaintextForATest };
}

/** What one send has done so far: written by its transport, read when it ends. */
type Progress = {
    /** The message - sender, recipient, body - has been handed to the connection. Set once, never taken back. */
    handedOver: boolean;
    /** The whole send ran out of time and was ended. */
    stopped: boolean;
    /** Ends the send: closes its connection, or keeps one from being made. */
    stop: () => void;
};

type Sent = { messageId: string };

/**
 * The transport of ONE send: one connection, three steps, and a note of
 * the moment the message is handed over.
 *
 * It speaks no SMTP itself: the wire is the library's documented low-level
 * client (nodemailer.com -> "SMTP connection"): `new SMTPConnection(options)`
 * (`secure`, `requireTLS`, `tls`, time limits), the `error` event,
 * `connect()`, `allowsAuth`, `login({ user, pass })`,
 * `send(envelope, message)`, `close()` - the calls the library's own SMTP
 * transport makes, in the same order, made here so the step is KNOWN. The
 * message is built by
 * `sendMail` and read through the documented transport members
 * `getEnvelope()`, `messageId()`, `createReadStream()`.
 *
 * Updating the library safely: `AUTH_AND_SECURITY.md` -> "Outgoing mail" ->
 * "Updating nodemailer".
 */
function oneConnectionTransport(settings: Settings, progress: Progress): Transport<Sent> {
    return {
        name:    "SMTP",
        version: "one-connection",
        send(mail, callback) {
            // The whole send ran out of time before a connection was made.
            if (progress.stopped) return callback(new Error("the send was stopped before it began"));

            let answered = false;

            // No `logger` and no `debug`: the library's own log is the SMTP
            // conversation itself - addresses, and the credentials in AUTH.
            const connection = new SMTPConnection({
                host: settings.host,
                port: settings.port,
                // TLS from the first byte, or a required switch to it.
                ...encryptionFor(settings),
                // The certificate and its name are checked - stated, not
                // left to a default: an environment that says
                // NODE_TLS_REJECT_UNAUTHORIZED=0 does not switch it off here.
                tls: { rejectUnauthorized: true },
                connectionTimeout: limits.connection,
                greetingTimeout:   limits.greeting,
                socketTimeout:     limits.socket,
                dnsTimeout:        limits.dns,
            });

            // Every way a send ends goes through here - taken, refused,
            // broken, out of time, stopped: it answers once and closes the
            // connection, which is never used again.
            const answer = (err: Error | null, sent?: Sent) => {
                if (answered) return;
                answered = true;
                connection.close();
                callback(err, sent);
            };
            // Stays attached after the answer: an error that arrives while
            // the connection closes has a listener and changes nothing.
            connection.on("error", (err: Error) => answer(err));
            progress.stop = () => {
                progress.stopped = true;
                answer(new Error("the send was stopped"));
            };
            // The library calls back from inside its handling of the
            // connection; nothing thrown here may escape into it.
            const failed = (err: unknown) => answer(err instanceof Error ? err : new Error("the send failed"));

            const handOver = () => {
                let message;
                try {
                    message = {
                        envelope:  mail.message.getEnvelope(),
                        messageId: mail.message.messageId(),
                        body:      mail.message.createReadStream(),
                    };
                } catch (err) {
                    return failed(err);
                }
                const { envelope, messageId, body } = message;
                // THE moment. Set before the call that writes the sender and
                // the recipient to the connection, and never taken back:
                // from here on the mail server may know who the message is for.
                progress.handedOver = true;
                connection.send(envelope, body, (err) => {
                    if (err) return answer(err);
                    answer(null, { messageId });
                });
            };

            try {
                // Step 1: connecting. Failures arrive as the 'error' event
                // above; the callback itself is handed an error only when
                // the server closes before its greeting.
                connection.connect((err) => {
                    if (answered) return;
                    if (err) return answer(err);
                    try {
                        // A server that offers no sign-in is sent the message
                        // without one, as the library's own transport does.
                        if (!connection.allowsAuth) return handOver();

                        // Step 2: signing in to the mail server.
                        connection.login({ user: settings.user, pass: settings.pass }, (loginErr) => {
                            if (answered) return;
                            if (loginErr) return answer(loginErr);
                            try {
                                // Step 3: the message.
                                handOver();
                            } catch (thrown) {
                                failed(thrown);
                            }
                        });
                    } catch (thrown) {
                        failed(thrown);
                    }
                });
            } catch (thrown) {
                failed(thrown);
            }
        },
    };
}

/** The error `sendEmail` throws for a send that failed, given how far it had got. */
function failedSend(err: unknown, progress: Progress): MailSendError {
    // The whole send ran out of time and was ended there, its connection
    // closed. If the message had been handed over by then, nobody knows
    // what became of it; if not, it certainly was not sent. Given back in
    // neither case: running out of time is not on the agreed list.
    if (progress.stopped) return new MailSendError(progress.handedOver ? "uncertain" : "not_accepted", "DEADLINE");
    if (err instanceof MailSendError) return err;

    const { outcome, kind } = describeMailError(err);
    const refused = refusesRecipient(err);
    if (progress.handedOver) return new MailSendError(outcome, kind, false, refused);

    // Never handed over: the mail server cannot have taken the message,
    // whatever the error looks like. Whether the attempt is given back is
    // narrowed further by the agreed list.
    return new MailSendError("not_accepted", kind, isAgreedEarlyFailure(err), refused);
}

export interface MailOptions {
    to: string;
    subject: string;
    html: string;
    text?: string;
}

/**
 * Sends one message, once. Resolves when the mail server has taken it;
 * otherwise throws a `MailSendError` - and nothing else.
 */
export async function sendEmail(options: MailOptions): Promise<void> {
    const from = process.env.FROM_EMAIL;
    // Nothing was tried at all.
    if (!from) throw new MailSendError("not_accepted", "FROM_EMAIL is not set", true);
    const settings = smtpSettings();

    const progress: Progress = { handedOver: false, stopped: false, stop: () => { progress.stopped = true; } };

    let sending: Promise<Sent>;
    try {
        sending = nodemailer.createTransport(oneConnectionTransport(settings, progress)).sendMail({
            from,
            // An address object, not a string: a string is read as a mail
            // header, which can hold a list or a display name. One address or
            // none - the library refuses the send before it connects.
            to: { name: "", address: options.to },
            subject: options.subject,
            text: options.text,
            html: options.html,
        });
    } catch (err) {
        throw failedSend(err, progress);
    }
    // A send that is ended by the deadline below fails as well; that must
    // not become an unhandled rejection.
    sending.catch(() => {});

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            // First the answer, then the end of the send: its connection is
            // closed now, so the send does not go on behind the answer.
            reject(new Error("the whole send ran out of time"));
            progress.stop();
        }, limits.deadline);
    });

    try {
        const sent = await Promise.race([sending, deadline]);
        // The id the message was given - made by the mail library from a
        // random value and the sender's domain. Not the recipient.
        console.log("Email sent:", sent.messageId);
    } catch (err) {
        throw failedSend(err, progress);
    } finally {
        clearTimeout(timer);
    }
}

// ── tests ────────────────────────────────────────────────────────────────────

/** For tests: shorter limits (milliseconds). */
export function configureMailerForTests(overrides: Partial<Limits>): void {
    limits = { ...DEFAULT_LIMITS, ...overrides };
}

/**
 * For tests: a mail server made for the test, on THIS computer, may be
 * spoken to without TLS (`encryptionFor`). It has no effect in a production
 * process and none for an address that is not a literal one of this
 * computer.
 */
export function allowPlaintextToLoopbackForTests(): void {
    plaintextToLoopbackForTests = true;
}

/** For tests: the real limits again, and TLS required everywhere again. */
export function resetMailerForTests(): void {
    limits = DEFAULT_LIMITS;
    plaintextToLoopbackForTests = false;
}
