import { describe, it, expect, afterAll, afterEach, vi } from "vitest";
import { X509Certificate } from "crypto";
import fs from "fs";
import net from "net";
import path from "path";
import { spawn } from "child_process";
import { startTlsSmtp, stopAllTlsSmtp, testCertificate, removeTestCertificate, type TlsConnection, type TlsMode } from "../helpers/smtp-tls-stub";

// lib/mailer.ts and encryption: nothing leaves for the mail
// server without TLS - not the SMTP password, not a sign-in code, not a link.
//
// Real TLS, against a mail server on this computer that writes down for every
// command whether it arrived encrypted, and keeps every byte that arrived in
// plain text. Each message is sent by a process of its own
// (`__tests__/helpers/send-one-email.ts`), because two things are decided
// when a process starts: whether it trusts the server's test certificate
// (`NODE_EXTRA_CA_CERTS`), and whether it is a production one (`NODE_ENV`).
// No certificate check is switched off anywhere: a send that is meant to
// succeed has a certificate that really checks out - chain and name. That
// certificate is made when these tests run and removed after them; nothing
// key-like is kept in the repository.
//
// Run this file after every update of `nodemailer`.

vi.setConfig({ testTimeout: 60_000 });

const SMTP_USER = "smtp-user-of-the-test";
const SMTP_PASS = "smtp-password-of-the-test";

/** What must never cross a connection unprotected - in every form it could take on the wire. */
const SECRETS = [
    SMTP_PASS,
    Buffer.from(`\0${SMTP_USER}\0${SMTP_PASS}`).toString("base64"),     // AUTH PLAIN
    Buffer.from(SMTP_PASS).toString("base64"),                          // AUTH LOGIN
    "424242",
    "secret-link-token",
    "person.to.protect",
];

type Result = { sent: boolean; isMailSendError?: boolean; outcome?: string; kind?: string; recipientNeverSent?: boolean };
type Send = {
    host: string;
    port: number;
    /** The process is told to trust the test certificate as an authority. */
    trust?: boolean;
    nodeEnv?: "production" | "development" | "test";
    /** The process calls `allowPlaintextToLoopbackForTests()` before it sends. */
    askForPlaintext?: boolean;
    limits?: Record<string, number>;
    stayMs?: number;
    env?: Record<string, string>;
};

/** One message through lib/mailer.ts, in a process of its own. */
function send(options: Send): Promise<Result> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of Object.keys(env)) {
        if (/^(SMTP_|MAIL_TEST_|VITEST|FROM_EMAIL$|NODE_ENV$|NODE_OPTIONS$|NODE_EXTRA_CA_CERTS$|NODE_TLS_REJECT_UNAUTHORIZED$)/.test(name)) delete env[name];
    }
    Object.assign(env, {
        NODE_ENV:   options.nodeEnv ?? "production",
        SMTP_HOST:  options.host,
        SMTP_PORT:  String(options.port),
        SMTP_USER,
        SMTP_PASS,
        FROM_EMAIL: "noreply@sender-test.example",
        ...(options.trust ? { NODE_EXTRA_CA_CERTS: testCertificate().file } : {}),
        ...(options.askForPlaintext ? { MAIL_TEST_ASK_FOR_PLAINTEXT: "yes" } : {}),
        ...(options.limits ? { MAIL_TEST_LIMITS: JSON.stringify(options.limits) } : {}),
        ...(options.stayMs ? { MAIL_TEST_STAY_MS: String(options.stayMs) } : {}),
        ...options.env,
    });
    return new Promise((resolve, reject) => {
        const child = spawn(
            process.execPath,
            [path.join("node_modules", "tsx", "dist", "cli.mjs"), "--tsconfig", "tsconfig.json", path.join("__tests__", "helpers", "send-one-email.ts")],
            { cwd: process.cwd(), env },
        );
        let out = "", err = "";
        child.stdout.on("data", (chunk) => { out += chunk; });
        child.stderr.on("data", (chunk) => { err += chunk; });
        child.on("error", reject);
        child.on("close", () => {
            const line = out.trim().split("\n").reverse().find((candidate) => candidate.startsWith("{"));
            if (!line) return reject(new Error(`the sending process gave no answer: ${err.split(SMTP_PASS).join("***").slice(0, 400)}`));
            resolve(JSON.parse(line) as Result);
        });
    });
}

const plain     = (connection: TlsConnection) => connection.commands.filter((command) => command.endsWith("[plain]")).map((command) => command.replace("[plain]", ""));
const encrypted = (connection: TlsConnection) => connection.commands.filter((command) => command.endsWith("[tls]")).map((command) => command.replace("[tls]", ""));
/** Nothing that must stay secret arrived in plain text. */
const noSecretInTheClear = (connection: TlsConnection) => SECRETS.every((secret) => !connection.plainText.includes(secret));
const first = (stub: { connections: TlsConnection[] }) => stub.connections[0];
/** Is the connection closed on the server's side? The server learns of it a moment after the client - waits that moment. */
async function closed(connection: TlsConnection): Promise<boolean> {
    for (let i = 0; i < 200 && connection.open; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    return !connection.open;
}

/** Can this computer listen on port 465? (Not without special rights on some systems, and not when something uses it.) */
const port465 = await new Promise<boolean>((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(465, "127.0.0.1", () => probe.close(() => resolve(true)));
});

afterEach(async () => {
    await stopAllTlsSmtp();
});

afterAll(() => {
    removeTestCertificate();
});

describe("the certificate of the test mail servers", () => {
    it("is a real one, as Node reads it: for the name 'localhost', signed by its own key, valid now - and only for a day", () => {
        const made = testCertificate();
        const read = new X509Certificate(made.certificate);

        expect(read.subject).toBe("CN=localhost");
        expect(read.issuer).toBe("CN=localhost");
        expect(read.subjectAltName).toBe("DNS:localhost");
        expect(read.checkHost("localhost")).toBe("localhost");
        expect(read.checkHost("mail.example.com")).toBeUndefined();
        expect(read.ca).toBe(true);
        expect(read.verify(made.publicKey)).toBe(true);
        expect(new Date(read.validFrom).getTime()).toBeLessThan(Date.now());
        expect(new Date(read.validTo).getTime()).toBeGreaterThan(Date.now());
        expect(new Date(read.validTo).getTime() - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    });

    it("only the certificate is written to a file, outside the project; the key stays in memory", () => {
        const made = testCertificate();
        const written = fs.readFileSync(made.file, "utf8");

        expect(written).toBe(made.certificate);
        expect(written).not.toContain("PRIVATE KEY");
        expect(fs.readdirSync(path.dirname(made.file))).toEqual(["localhost-cert.pem"]);
        expect(path.resolve(made.file).startsWith(path.resolve(process.cwd()) + path.sep)).toBe(false);
    });
});

describe("any port but 465: the switch to TLS is required before anything else is said", () => {
    it("a server that offers TLS, with a certificate that checks out: the message is sent - and only EHLO and the request for TLS cross in plain text", async () => {
        const stub = await startTlsSmtp("starttls");

        const result = await send({ host: "localhost", port: stub.port, trust: true, stayMs: 1500 });

        const connection = first(stub);
        expect(result).toEqual({ sent: true });
        expect(plain(connection)).toEqual(["EHLO", "STARTTLS"]);
        expect(encrypted(connection)).toEqual(["EHLO", "AUTH", "MAIL", "RCPT", "DATA"]);
        expect(connection.message?.encrypted).toBe(true);
        expect(connection.message?.text).toContain("424242");
        expect(connection.handshake).toBe("completed");
        expect(noSecretInTheClear(connection)).toBe(true);
        // One connection, closed by the mail code right after the answer -
        // while the sending process was still alive for another second and a half.
        expect(stub.connections).toHaveLength(1);
        expect(connection.open).toBe(false);
        expect(connection.closedAt - connection.answeredAt).toBeLessThan(500);
    });

    it("a server that does NOT offer TLS: it is asked for it all the same, says no - and hears nothing more. No sign-in, no password, no envelope, no message", async () => {
        const stub = await startTlsSmtp("no-starttls");                       // it would take a sign-in in plain text

        const result = await send({ host: "localhost", port: stub.port, trust: true });

        const connection = first(stub);
        expect(result).toMatchObject({ sent: false, isMailSendError: true, outcome: "not_accepted", kind: "ETLS 502 at STARTTLS" });
        expect(connection.commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(connection.message).toBeNull();
        expect(noSecretInTheClear(connection)).toBe(true);
        expect(stub.connections).toHaveLength(1);                               // no second try, with or without TLS
        expect(await closed(connection)).toBe(true);
    });

    it("a server that offers TLS and then refuses it: the same - nothing follows", async () => {
        const stub = await startTlsSmtp("starttls-refused");

        const result = await send({ host: "localhost", port: stub.port, trust: true });

        expect(result).toMatchObject({ sent: false, outcome: "not_accepted", kind: "ETLS 454 at STARTTLS" });
        expect(first(stub).commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(noSecretInTheClear(first(stub))).toBe(true);
    });

    it("a server that agrees to TLS and never starts it: given up after the limit, nothing sent meanwhile", async () => {
        const stub = await startTlsSmtp("starttls-silent");

        const result = await send({ host: "localhost", port: stub.port, trust: true, limits: { connection: 900, greeting: 900, socket: 3000, dns: 900, deadline: 8000 } });

        expect(result).toMatchObject({ sent: false, outcome: "not_accepted", kind: "ETIMEDOUT UPGRADE_TIMEOUT at CONN" });
        expect(first(stub).commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(first(stub).message).toBeNull();
        expect(await closed(first(stub))).toBe(true);
    });

    it("a certificate the process does not trust: the send ends at the handshake - before the sign-in", async () => {
        const stub = await startTlsSmtp("starttls");

        const result = await send({ host: "localhost", port: stub.port, trust: false });

        const connection = first(stub);
        expect(result.sent).toBe(false);
        expect(result.outcome).toBe("not_accepted");
        expect(result.kind).toMatch(/^ESOCKET (DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE) at CONN$/);
        expect(connection.commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(connection.message).toBeNull();
        expect(noSecretInTheClear(connection)).toBe(true);
    });

    it("a trusted certificate - for another name than the one the app connects to: the name is checked too", async () => {
        const stub = await startTlsSmtp("starttls");                            // its certificate is for "localhost"

        const result = await send({ host: "127.0.0.1", port: stub.port, trust: true });

        expect(result.sent).toBe(false);
        expect(result.kind).toBe("ESOCKET ERR_TLS_CERT_ALTNAME_INVALID at CONN");
        expect(first(stub).commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(first(stub).message).toBeNull();
    });

    it("an environment that says certificate checks are off does not switch them off here", async () => {
        const stub = await startTlsSmtp("starttls");

        const result = await send({ host: "localhost", port: stub.port, trust: false, env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" } });

        expect(result.sent).toBe(false);
        expect(result.kind).toMatch(/^ESOCKET (DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE) at CONN$/);
        expect(first(stub).commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(first(stub).message).toBeNull();
    });
});

describe.skipIf(!port465)("port 465: TLS from the first byte", () => {
    it("a certificate that checks out: the message is sent, and not one byte of the conversation is plain text", async () => {
        const stub = await startTlsSmtp("implicit", 465);

        const result = await send({ host: "localhost", port: 465, trust: true, stayMs: 1500 });

        const connection = first(stub);
        expect(result).toEqual({ sent: true });
        expect(plain(connection)).toEqual([]);
        expect(encrypted(connection)).toEqual(["EHLO", "AUTH", "MAIL", "RCPT", "DATA"]);
        expect(connection.plainText).toBe("");
        expect(connection.message?.encrypted).toBe(true);
        expect(connection.open).toBe(false);
        expect(connection.closedAt - connection.answeredAt).toBeLessThan(500);
    });

    it("a certificate the process does not trust: not one SMTP command is sent", async () => {
        const stub = await startTlsSmtp("implicit", 465);

        const result = await send({ host: "localhost", port: 465, trust: false });

        expect(result.sent).toBe(false);
        expect(result.outcome).toBe("not_accepted");
        expect(stub.connections.every((connection) => connection.commands.length === 0 && connection.message === null)).toBe(true);
    });

    it("a server that speaks plain text there: no fallback - the send fails, and nothing readable reaches the server", async () => {
        const stub = await startTlsSmtp("plain", 465);

        const result = await send({ host: "localhost", port: 465, trust: true });

        expect(result.sent).toBe(false);
        expect(result.kind).toMatch(/^ESOCKET ERR_SSL_/);
        for (const connection of stub.connections) {
            expect(connection.message).toBeNull();
            expect(connection.commands.some((command) => /^(AUTH|MAIL|RCPT|DATA)/.test(command))).toBe(false);
            expect(noSecretInTheClear(connection)).toBe(true);
        }
    });

    it("asking for plain text changes nothing on this port", async () => {
        const stub = await startTlsSmtp("plain", 465);

        const result = await send({ host: "127.0.0.1", port: 465, nodeEnv: "test", askForPlaintext: true });

        expect(result.sent).toBe(false);
        expect(stub.connections.every((connection) => connection.message === null && noSecretInTheClear(connection))).toBe(true);
    });
});

// A mail server made for a test may be spoken to without TLS - when a test
// asked for it, AND its address is a literal one of this computer, AND the
// process is not a production one. Every other combination is refused.

describe("the exception for a test's own mail server", () => {
    const refused = async (options: Omit<Send, "port">, mode: TlsMode = "no-starttls") => {
        const stub = await startTlsSmtp(mode);
        const result = await send({ ...options, port: stub.port });
        return { result, connection: first(stub) };
    };

    it("in production it does not exist: asked for, on a loopback address - refused all the same", async () => {
        const { result, connection } = await refused({ host: "127.0.0.1", nodeEnv: "production", askForPlaintext: true });

        expect(result).toMatchObject({ sent: false, outcome: "not_accepted", kind: "ETLS 502 at STARTTLS" });
        expect(connection.commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(noSecretInTheClear(connection)).toBe(true);
    });

    it.each(["test", "development"] as const)("outside production (%s), asked for - but the server is NAMED, not addressed: refused", async (nodeEnv) => {
        const { result, connection } = await refused({ host: "localhost", nodeEnv, askForPlaintext: true });

        expect(result).toMatchObject({ sent: false, kind: "ETLS 502 at STARTTLS" });
        expect(connection.commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(noSecretInTheClear(connection)).toBe(true);
    });

    it.each(["test", "development"] as const)("outside production (%s), on a loopback address - but NOT asked for: refused. TLS is the rule everywhere", async (nodeEnv) => {
        const { result, connection } = await refused({ host: "127.0.0.1", nodeEnv });

        expect(result).toMatchObject({ sent: false, kind: "ETLS 502 at STARTTLS" });
        expect(connection.commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
        expect(noSecretInTheClear(connection)).toBe(true);
    });

    it("all three together - a test, asked for, a loopback address: the one case in which plain text is spoken", async () => {
        const stub = await startTlsSmtp("no-starttls");

        const result = await send({ host: "127.0.0.1", port: stub.port, nodeEnv: "test", askForPlaintext: true });

        expect(result).toEqual({ sent: true });
        expect(first(stub).message?.encrypted).toBe(false);
        expect(plain(first(stub))).toEqual(["EHLO", "AUTH", "MAIL", "RCPT", "DATA"]);
    });

    it("...and a server that offers TLS is still asked for it, exception or not", async () => {
        const stub = await startTlsSmtp("starttls-refused");

        const result = await send({ host: "127.0.0.1", port: stub.port, nodeEnv: "test", askForPlaintext: true });

        expect(result).toMatchObject({ sent: false, kind: "ETLS 454 at STARTTLS" });
        expect(first(stub).commands).toEqual(["EHLO[plain]", "STARTTLS[plain]"]);
    });
});

// What the give-back does with these failures: the request is given back to the
// limit of the address only when the mail server was certainly never told
// the address AND the failure is on the agreed list. A refused or missing
// switch to TLS is on it ("the switch to TLS was refused or broke off");
// a certificate that does not check out is not.

describe("a failed switch to TLS, and the request of the address", () => {
    it.each([
        ["the server does not offer TLS",                 "no-starttls",      true,  true],
        ["the server offers TLS and refuses it",          "starttls-refused", true,  true],
        ["the server agrees and never starts it",         "starttls-silent",  true,  true],
        ["the certificate is not trusted",                "starttls",         false, false],
    ] as Array<[string, TlsMode, boolean, boolean]>)("%s: given back = %s... (%s)", async (_what, mode, trust, givenBack) => {
        const stub = await startTlsSmtp(mode);

        const result = await send({ host: "localhost", port: stub.port, trust, limits: { connection: 900, greeting: 900, socket: 3000, dns: 900, deadline: 8000 } });

        expect(result.sent).toBe(false);
        expect(result.outcome).toBe("not_accepted");
        expect(result.recipientNeverSent).toBe(givenBack);
        // Whatever is done with the request: the server was never told the recipient.
        expect(first(stub).commands.some((command) => /^(MAIL|RCPT)/.test(command))).toBe(false);
    });

    it("a trusted certificate for another name: not given back", async () => {
        const stub = await startTlsSmtp("starttls");

        const result = await send({ host: "127.0.0.1", port: stub.port, trust: true });

        expect(result).toMatchObject({ sent: false, outcome: "not_accepted", recipientNeverSent: false });
    });
});
