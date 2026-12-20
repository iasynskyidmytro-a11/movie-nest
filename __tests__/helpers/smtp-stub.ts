import net from "net";
import type { AddressInfo } from "net";

/**
 * A mail server made for a test: a few lines of SMTP on a local port.
 * Nothing is sent anywhere - a message it "takes" ends in `messages`.
 *
 * It writes down every command it RECEIVES (`commands`, and per connection
 * `sessions`). That is the evidence the tests of a given-back attempt rest
 * on: whether the recipient was passed to the mail server is read here, on
 * the server's side of the wire, not from what the client says about itself.
 */
export type SmtpScript = {
    /** false: accept the connection and say nothing. A string: say that instead of the greeting. */
    greet?: boolean | string;
    /** The answer to EHLO instead of the list of extensions; "drop" closes the connection. */
    ehlo?: string;
    /** Offer STARTTLS, and what to answer when it is asked for (this server never speaks TLS). */
    startTls?: string;
    /** Offer PIPELINING: the client then writes sender, recipient and DATA at once. */
    pipelining?: boolean;
    /** false: offer no sign-in at all. */
    offerAuth?: boolean;
    /** The answer to AUTH; "silence" says nothing. */
    auth?: string;
    mailFrom?: string;
    rcpt?: string;
    /** The answer to DATA; "drop" closes the connection in place of one. */
    data?: string;
    /** After the message itself: an answer, "silence", or "drop" (close the connection). */
    final?: string;
    /** Wait this long before every answer. */
    delayMs?: number;
};

export type SmtpStub = {
    port: number;
    connections: number;
    /** The messages the server was given, as transmitted. */
    messages: string[];
    /** The first word of every command received, over all connections. */
    commands: string[];
    /** The same, connection by connection. */
    sessions: string[][];
    /** How many connections are open on the server's side at this moment. */
    open: () => number;
    /** Replaces what the server does from the next connection on. */
    script: (next: SmtpScript) => void;
    close: () => Promise<void>;
};

const stubs: SmtpStub[] = [];

export function startSmtp(first: SmtpScript = {}): Promise<SmtpStub> {
    let script = first;
    const sockets = new Set<net.Socket>();
    const stub: SmtpStub = {
        port: 0, connections: 0, messages: [], commands: [], sessions: [],
        open: () => sockets.size,
        script: (next) => { script = next; },
        close: async () => {},
    };
    const server = net.createServer((socket) => {
        // What this connection does is fixed when it is made.
        const does = script;
        const session: string[] = [];
        stub.connections++;
        stub.sessions.push(session);
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        socket.on("error", () => {});
        // An answer goes out at once; a timer only for a script that asks for a delay.
        const write = (line: string) => { if (!socket.destroyed) socket.write(line + "\r\n"); };
        const say = (line: string) => { if (does.delayMs) setTimeout(() => write(line), does.delayMs); else write(line); };

        if (does.greet === false) return;
        say(typeof does.greet === "string" ? does.greet : "220 stub ESMTP");

        let buffer = "";
        let inMessage = false;
        // After agreeing to TLS this server understands nothing any more.
        let deaf = false;
        // Like a real server: no recipient before a sender, no DATA before a recipient.
        let senderOk = false, recipientOk = false;
        socket.on("data", (chunk) => {
            if (deaf) return;
            buffer += chunk.toString("utf8");
            for (;;) {
                if (inMessage) {
                    const end = buffer.indexOf("\r\n.\r\n");
                    if (end < 0) return;
                    stub.messages.push(buffer.slice(0, end));
                    buffer = buffer.slice(end + 5);
                    inMessage = false;
                    senderOk = recipientOk = false;
                    if (does.final === "silence") return;
                    if (does.final === "drop") { socket.destroy(); return; }
                    say(does.final ?? "250 2.0.0 OK queued");
                    continue;
                }
                const nl = buffer.indexOf("\r\n");
                if (nl < 0) return;
                const line = buffer.slice(0, nl);
                buffer = buffer.slice(nl + 2);
                const command = line.slice(0, 4).toUpperCase();
                stub.commands.push(command);
                session.push(command);
                if (command === "EHLO") {
                    if (does.ehlo === "drop") { socket.destroy(); return; }
                    if (does.ehlo) { say(does.ehlo); continue; }
                    say([
                        "250-stub",
                        ...(does.startTls ? ["250-STARTTLS"] : []),
                        ...(does.pipelining ? ["250-PIPELINING"] : []),
                        ...(does.offerAuth === false ? [] : ["250-AUTH PLAIN LOGIN"]),
                        "250 OK",
                    ].join("\r\n"));
                }
                else if (command === "HELO") say("250 stub");
                else if (command === "STAR") {
                    const answer = does.startTls ?? "454 4.7.0 TLS not available";
                    say(answer);
                    if (answer.startsWith("220")) { deaf = true; return; }
                }
                else if (command === "AUTH") { if (does.auth !== "silence") say(does.auth ?? "235 2.7.0 Accepted"); }
                else if (command === "MAIL") {
                    const answer = does.mailFrom ?? "250 2.1.0 OK";
                    senderOk = answer.startsWith("2");
                    say(answer);
                }
                else if (command === "RCPT") {
                    const answer = senderOk ? does.rcpt ?? "250 2.1.5 OK" : "503 5.5.1 MAIL first";
                    recipientOk = recipientOk || (senderOk && answer.startsWith("2"));
                    say(answer);
                }
                else if (command === "DATA") {
                    if (does.data === "drop") { socket.end(); return; }
                    const answer = recipientOk ? does.data ?? "354 Go ahead" : "503 5.5.1 RCPT first";
                    if (answer.startsWith("354")) inMessage = true;
                    say(answer);
                }
                else if (command === "QUIT") { say("221 2.0.0 Bye"); socket.end(); }
                else say("250 OK");
            }
        });
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
        stub.port = (server.address() as AddressInfo).port;
        stub.close = () => new Promise<void>((done) => { for (const s of sockets) s.destroy(); server.close(() => done()); });
        stubs.push(stub);
        resolve(stub);
    }));
}

/** A port on this computer where nothing listens. */
export async function closedPort(): Promise<number> {
    const stub = await startSmtp();
    await stub.close();
    stubs.splice(stubs.indexOf(stub), 1);
    return stub.port;
}

/** Stops every mail server a test has started. */
export async function stopAllSmtp(): Promise<void> {
    for (const stub of stubs.splice(0)) await stub.close();
}
