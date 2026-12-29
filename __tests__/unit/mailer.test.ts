import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { codeOf } from "../helpers/source-code";
import {
    describeMailError,
    describeMailFailure,
    MailSendError,
    SMTP_CONNECTION_TIMEOUT_MS,
    SMTP_GREETING_TIMEOUT_MS,
    SMTP_SOCKET_TIMEOUT_MS,
    SMTP_DNS_TIMEOUT_MS,
    MAIL_SEND_DEADLINE_MS,
} from "@/lib/mailer";

// lib/mailer.ts without a mail server: how a failure is read ("the server
// did not take the message" or "nobody knows"), who may say that the
// recipient was never sent, the limits of a send, and what the source may
// and may not contain - which part of the mail library it uses, and the rule
// that nothing leaves without TLS.
//
// The same module in a real SMTP conversation, with real time limits and
// real TLS: `__tests__/infrastructure/mailer-*.test.ts`
// (`npm run test:infra`).

const RECIPIENT = "person.to.protect@mail-test.example";

/** lib/mailer.ts without comments: they explain what is not done. */
const mailerCode = () => codeOf("lib/mailer.ts");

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
        // A word that is on no list, though it has the form of a code.
        [{ code: "FAKE_SECRET", originalCode: "FAKE_SECRET", timeoutType: "FAKE_SECRET", command: "FAKE SECRET" }, "uncertain", "UNKNOWN"],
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
        const imports = [...code.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]).filter((name) => !name.startsWith("@/")).sort();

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

        expect(Number(version.split(".")[0])).toBe(11);
    });
});

// Real TLS is in `__tests__/infrastructure/mailer-tls.test.ts`, and the
// exception for a test's own mail server in action in
// `mailer-connections.test.ts` there. Here: what the rule is made of.

describe("TLS is required - and the exception for a test's own mail server is narrow", () => {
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
