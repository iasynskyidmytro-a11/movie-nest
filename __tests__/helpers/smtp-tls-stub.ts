import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "crypto";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import tls from "tls";
import type { AddressInfo } from "net";

/**
 * A mail server made for a test that can speak TLS - on this computer,
 * sending nothing anywhere. For every command it receives it writes down
 * whether the command arrived ENCRYPTED, and it keeps every byte that
 * arrived in plain text: whether a password, a code or an address crossed
 * the connection unprotected is read here, on the server's side.
 *
 * Its certificate is made when the tests run (`testCertificate()`): for
 * the name "localhost", valid for a day, trusted by nothing. Its private
 * key never leaves the memory of the test process; no key and no
 * certificate is kept in the repository. A process that is to send through
 * this server successfully is started with `NODE_EXTRA_CA_CERTS` pointing
 * at a copy of the certificate - it is then checked like any other, name
 * included. No test switches a certificate check off.
 */

// ── a certificate for "localhost", made here ─────────────────────────────────
//
// The key pair and the signature are Node's (`crypto`). What is written
// by hand is only the envelope around them - the few fields of an X.509
// certificate, in DER - because Node can read certificates but has no call
// that makes one. `mailer-tls.test.ts` has Node read the result back and
// check it.

const der = (tag: number, ...parts: Buffer[]): Buffer => {
    const body = Buffer.concat(parts);
    const length = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const oid      = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
const utcTime  = (date: Date) => der(0x17, Buffer.from(date.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z", "ascii"));

function selfSignedFor(name: string, privateKey: KeyObject, publicKey: KeyObject): string {
    const ecdsaWithSha256 = sequence(oid("2a8648ce3d040302"));
    const subject = sequence(der(0x31, sequence(oid("550403"), der(0x0c, Buffer.from(name, "utf8")))));        // CN=<name>
    const serial = randomBytes(8);
    serial[0] = (serial[0] & 0x7f) | 0x01;                                                                       // a positive number
    const extensions = der(0xa3, sequence(
        sequence(oid("551d11"), der(0x04, sequence(der(0x82, Buffer.from(name, "ascii"))))),                      // subjectAltName: DNS:<name>
        sequence(oid("551d13"), der(0x01, Buffer.from([0xff])), der(0x04, sequence(der(0x01, Buffer.from([0xff]))))), // basicConstraints, critical: CA
    ));
    const body = sequence(
        der(0xa0, der(0x02, Buffer.from([2]))),                                                                   // version 3
        der(0x02, serial),
        ecdsaWithSha256,
        subject,                                                                                                  // issued by itself
        sequence(utcTime(new Date(Date.now() - 60 * 60 * 1000)), utcTime(new Date(Date.now() + 24 * 60 * 60 * 1000))),
        subject,
        publicKey.export({ type: "spki", format: "der" }),
        extensions,
    );
    const certificate = sequence(body, ecdsaWithSha256, der(0x03, Buffer.from([0]), sign("sha256", body, privateKey)));
    return `-----BEGIN CERTIFICATE-----\n${certificate.toString("base64").replace(/(.{64})/g, "$1\n").trim()}\n-----END CERTIFICATE-----\n`;
}

type TestCertificate = { certificate: string; key: string; publicKey: KeyObject; file: string };
let made: TestCertificate | null = null;

/**
 * The certificate of the test mail servers, made on first use. `file` is a
 * copy of the CERTIFICATE alone in the system's folder for temporary files -
 * what `NODE_EXTRA_CA_CERTS` of a sending process points at. The key is
 * not written anywhere.
 */
export function testCertificate(): TestCertificate {
    if (made) return made;
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const certificate = selfSignedFor("localhost", privateKey, publicKey);
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "movienest-test-tls-"));
    const file = path.join(folder, "localhost-cert.pem");
    fs.writeFileSync(file, certificate);
    made = { certificate, key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), publicKey, file };
    return made;
}

/** Removes the copy of the certificate; the next use makes a new one. */
export function removeTestCertificate(): void {
    if (!made) return;
    fs.rmSync(path.dirname(made.file), { recursive: true, force: true });
    made = null;
}

export type TlsMode =
    /** Plain at first, offers STARTTLS, speaks TLS after it. */
    | "starttls"
    /** TLS from the first byte. */
    | "implicit"
    /** Plain, and offers no STARTTLS; asked for it all the same, it answers that it knows no such command. */
    | "no-starttls"
    /** Offers STARTTLS and refuses it. */
    | "starttls-refused"
    /** Offers STARTTLS, agrees - and then never starts it. */
    | "starttls-silent"
    /** Plain text where the client expects TLS from the first byte. */
    | "plain";

export type TlsConnection = {
    /** Every command, marked `[plain]` or `[tls]`. */
    commands: string[];
    /** The message, if one was transmitted, and whether it arrived encrypted. */
    message: { encrypted: boolean; text: string } | null;
    /** Everything that arrived in plain text, as it arrived. */
    plainText: string;
    handshake: "completed" | "failed" | null;
    open: boolean;
    answeredAt: number;
    closedAt: number;
};

export type TlsStub = { port: number; connections: TlsConnection[]; close: () => Promise<void> };

const stubs: TlsStub[] = [];

export async function startTlsSmtp(mode: TlsMode, port = 0): Promise<TlsStub> {
    const { key, certificate: cert } = testCertificate();
    const context = tls.createSecureContext({ key, cert });
    const connections: TlsConnection[] = [];
    const sockets = new Set<net.Socket>();

    /** The SMTP conversation on one stream: the plain socket, or the TLS one on top of it. */
    function converse(stream: net.Socket, connection: TlsConnection, encrypted: boolean, greet: boolean) {
        const say = (line: string) => { if (!stream.destroyed) stream.write(line + "\r\n"); };
        if (greet) say("220 stub ESMTP");
        let buffer = "";
        let inMessage = false;
        const onData = (chunk: Buffer) => {
            const text = chunk.toString("utf8");
            if (!encrypted) connection.plainText += text;
            buffer += text;
            for (;;) {
                if (inMessage) {
                    const end = buffer.indexOf("\r\n.\r\n");
                    if (end < 0) return;
                    connection.message = { encrypted, text: buffer.slice(0, end) };
                    buffer = buffer.slice(end + 5);
                    inMessage = false;
                    connection.answeredAt = Date.now();
                    say("250 2.0.0 OK queued");
                    continue;
                }
                const nl = buffer.indexOf("\r\n");
                if (nl < 0) return;
                const line = buffer.slice(0, nl);
                buffer = buffer.slice(nl + 2);
                const word = line.slice(0, 4).toUpperCase();
                connection.commands.push(`${word === "STAR" ? "STARTTLS" : word}${encrypted ? "[tls]" : "[plain]"}`);
                if (word === "EHLO") {
                    const offersTls = !encrypted && (mode === "starttls" || mode === "starttls-refused" || mode === "starttls-silent");
                    // Like a real server: a sign-in is offered only once the connection is protected -
                    // except by the server that never offers protection at all.
                    const offersAuth = encrypted || mode === "no-starttls" || mode === "plain";
                    say(["250-stub", ...(offersTls ? ["250-STARTTLS"] : []), ...(offersAuth ? ["250-AUTH PLAIN LOGIN"] : []), "250 OK"].join("\r\n"));
                }
                else if (word === "HELO") say("250 stub");
                else if (word === "STAR" && !encrypted) {
                    if (mode === "no-starttls" || mode === "plain") { say("502 5.5.1 Command not recognized"); continue; }
                    if (mode === "starttls-refused") { say("454 4.7.0 TLS not available"); continue; }
                    say("220 2.0.0 Ready to start TLS");
                    stream.removeListener("data", onData);
                    if (mode === "starttls-silent") return;                 // agreed, and never starts
                    const secure = new tls.TLSSocket(stream, { isServer: true, secureContext: context });
                    secure.on("secure", () => { connection.handshake = "completed"; });
                    secure.on("error", () => { if (connection.handshake !== "completed") connection.handshake = "failed"; });
                    converse(secure, connection, true, false);
                    return;
                }
                else if (word === "AUTH") say("235 2.7.0 Accepted");
                else if (word === "MAIL" || word === "RCPT") say("250 OK");
                else if (word === "DATA") { inMessage = true; say("354 Go ahead"); }
                else if (word === "QUIT") { say("221 Bye"); stream.end(); }
                else say("250 OK");
            }
        };
        stream.on("data", onData);
        stream.on("error", () => {});
    }

    const accept = (socket: net.Socket, encrypted: boolean) => {
        const connection: TlsConnection = {
            commands: [], message: null, plainText: "", handshake: encrypted ? "completed" : null, open: true, answeredAt: 0, closedAt: 0,
        };
        connections.push(connection);
        sockets.add(socket);
        socket.on("close", () => { connection.open = false; connection.closedAt = Date.now(); sockets.delete(socket); });
        socket.on("error", () => {});
        converse(socket, connection, encrypted, true);
    };

    const make = (): net.Server => mode === "implicit"
        ? tls.createServer({ key, cert }, (socket) => accept(socket, true)).on("tlsClientError", () => {
            connections.push({ commands: [], message: null, plainText: "", handshake: "failed", open: false, answeredAt: 0, closedAt: Date.now() });
        })
        : net.createServer((socket) => accept(socket, false));

    // "localhost" is reached over IPv4 or over IPv6: listen on both.
    const servers: net.Server[] = [];
    const listen = (host: string, onPort: number) => new Promise<number>((resolve, reject) => {
        const server = make();
        server.once("error", reject);
        server.listen(onPort, host, () => { servers.push(server); resolve((server.address() as AddressInfo).port); });
    });
    const actual = await listen("127.0.0.1", port);
    await listen("::1", actual).catch(() => {});

    const stub: TlsStub = {
        port: actual,
        connections,
        close: () => Promise.all(servers.map((server) => new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
        }))).then(() => {}),
    };
    stubs.push(stub);
    return stub;
}

/** Stops every TLS mail server a test has started. */
export async function stopAllTlsSmtp(): Promise<void> {
    for (const stub of stubs.splice(0)) await stub.close();
}
