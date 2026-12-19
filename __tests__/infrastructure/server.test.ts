import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "fs";
import http from "http";
import net from "net";
import path from "path";
import { createRequire } from "module";
import type { AddressInfo } from "net";

// `server.js` - the HTTP server the app is started with. Tested here with
// REAL http servers and sockets, without Next.js: the address of the
// connection is written onto every request and nothing a client sends can
// take its place; a request that fails is answered without details; a stop
// signal lets the requests in progress finish. Next.js itself behind this
// file is checked on the stand (`TESTING_STRATEGY.md`).

const nodeRequire = createRequire(import.meta.url);
const server = nodeRequire("../../server.js") as {
    PEER_ADDRESS_HEADER: string;
    SERVER_MARK: symbol;
    SHUTDOWN_GRACE_MS: number;
    readOptions(argv: string[], env: Record<string, string | undefined>): { dev: boolean; port: number; hostname: string | undefined };
    stampPeerAddress(req: http.IncomingMessage): string;
    createRequestListener(handle: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, log?: (line: string) => void): http.RequestListener;
    installShutdown(server: http.Server, closeApp: () => unknown, options?: Record<string, unknown>): (signal: string) => void;
    listenErrorMessage(err: unknown, port: number): string;
};

const open: http.Server[] = [];
afterEach(async () => {
    for (const s of open.splice(0)) {
        s.closeAllConnections?.();
        await new Promise((resolve) => s.close(resolve));
    }
});

/** A real server on a free port, running the listener of server.js in front of `handle`. */
async function listen(handle: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, log: (line: string) => void = () => {}) {
    const s = http.createServer(server.createRequestListener(handle, log));
    open.push(s);
    await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
    return { server: s, port: (s.address() as AddressInfo).port };
}

type Got = { status: number; body: string; headers: http.IncomingHttpHeaders };
/** One request with exactly these header lines; an array value is sent as several lines. */
function get(port: number, headers: Record<string, string | string[]> = {}, { localAddress = "127.0.0.1", agent }: { localAddress?: string; agent?: http.Agent } = {}): Promise<Got> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path: "/", method: "GET", localAddress, agent, headers: agent ? headers : { connection: "close", ...headers } }, (res) => {
            let body = "";
            res.on("data", (chunk) => { body += chunk; });
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
        });
        req.on("error", reject);
        req.end();
    });
}

/** What the code behind the listener - Next.js in the real app - is handed. */
function echo(req: http.IncomingMessage, res: http.ServerResponse) {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
        // The two views of the parsed headers Node.js keeps - what Next.js and the app read.
        header:   req.headers[server.PEER_ADDRESS_HEADER],
        distinct: req.headersDistinct[server.PEER_ADDRESS_HEADER],
        forwarded: req.headers["x-forwarded-for"],
    }));
}

describe("server.js and lib/client-ip.ts speak about the same header", () => {
    it("the name is the same in both files (server.js is plain JavaScript and cannot import the other)", async () => {
        vi.doMock("@/lib/env", () => ({ rateLimitConfig: () => ({ store: "memory", keySecret: null }), clientIpConfig: () => ({ trust: "none" }) }));
        const clientIp = await import("@/lib/client-ip");

        expect(server.PEER_ADDRESS_HEADER).toBe(clientIp.PEER_ADDRESS_HEADER);
        expect(server.PEER_ADDRESS_HEADER).toBe("x-movienest-peer-address");
        expect(server.SERVER_MARK).toBe(Symbol.for("movienest.server"));
        vi.doUnmock("@/lib/env");
    });

    it("server.js uses only public APIs: no patching of Node.js or Next.js, no diagnostics channel", () => {
        const source = fs.readFileSync(path.join(process.cwd(), "server.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

        expect([...source.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]).sort()).toEqual(["http", "next"]);
        expect(source).not.toMatch(/\.prototype\b|diagnostics_channel|next\/dist|process\.binding|Module\._/);
        expect(source).toMatch(/http\.createServer\(/);
        expect(source).toMatch(/req\.socket\.remoteAddress/);
        expect(source).toMatch(/app\.getRequestHandler\(\)/);
    });
});

describe("the address of the connection on every request", () => {
    it("is written when the client sent nothing", async () => {
        const { port } = await listen(echo);

        const got = JSON.parse((await get(port)).body);

        expect(got).toMatchObject({ header: "127.0.0.1", distinct: ["127.0.0.1"] });
    });

    it("replaces a value the client sent under the same name", async () => {
        const { port } = await listen(echo);

        const got = JSON.parse((await get(port, { "x-movienest-peer-address": "203.0.113.7" })).body);

        expect(got).toMatchObject({ header: "127.0.0.1", distinct: ["127.0.0.1"] });
    });

    it("...also when the client sent it twice, three times, or in another spelling - nothing of it is left in what the app reads", async () => {
        const { port } = await listen(echo);

        const twice    = JSON.parse((await get(port, { "x-movienest-peer-address": ["203.0.113.7", "198.51.100.1"] })).body);
        const thrice   = JSON.parse((await get(port, { "x-movienest-peer-address": ["203.0.113.7", "198.51.100.1", "203.0.113.7"] })).body);
        const shouting = JSON.parse((await get(port, { "X-MOVIENEST-PEER-ADDRESS": "203.0.113.7" })).body);

        for (const got of [twice, thrice, shouting]) {
            expect(got).toMatchObject({ header: "127.0.0.1", distinct: ["127.0.0.1"] });
            expect(JSON.stringify(got)).not.toContain("203.0.113.7");
            expect(JSON.stringify(got)).not.toContain("198.51.100.1");
        }
    });

    it("shows the address the connection really comes from - another local address is another caller", async () => {
        const { port } = await listen(echo);

        const fromTwo   = JSON.parse((await get(port, { "x-movienest-peer-address": "127.0.0.9" }, { localAddress: "127.0.0.2" })).body);
        const fromThree = JSON.parse((await get(port, {}, { localAddress: "127.0.0.3" })).body);

        expect(fromTwo.header).toBe("127.0.0.2");
        expect(fromThree.header).toBe("127.0.0.3");
    });

    it("many requests at once from two addresses: each carries its own", async () => {
        const { port } = await listen(echo);

        const answers = await Promise.all(Array.from({ length: 80 }, (_unused, i) =>
            get(port, { "x-movienest-peer-address": "203.0.113.7" }, { localAddress: i % 2 ? "127.0.0.2" : "127.0.0.3" })
                .then((got) => [i % 2 ? "127.0.0.2" : "127.0.0.3", (JSON.parse(got.body) as { header: string }).header])));

        expect(answers.every(([want, header]) => want === header)).toBe(true);
    });

    it("leaves the other headers alone - whether they are believed is not this file's business", async () => {
        const { port } = await listen(echo);

        expect(JSON.parse((await get(port, { "x-forwarded-for": "203.0.113.7" })).body).forwarded).toBe("203.0.113.7");
    });

    it("a connection that is already gone gets an empty value, never the client's", () => {
        const req = { socket: { remoteAddress: undefined }, headers: { "x-movienest-peer-address": "203.0.113.7" }, headersDistinct: { "x-movienest-peer-address": ["203.0.113.7"] } };

        expect(server.stampPeerAddress(req as unknown as http.IncomingMessage)).toBe("");
        expect(req.headers["x-movienest-peer-address"]).toBe("");
        expect(req.headersDistinct["x-movienest-peer-address"]).toEqual([""]);
    });
});

describe("a request the app could not handle", () => {
    it("is answered 500 with two plain words - and the log gets the kind of the error, nothing of the request", async () => {
        const lines: string[] = [];
        const { port } = await listen(() => { throw Object.assign(new Error("database at db.internal.example:5432 said no to person@example.com"), { name: "SomeError" }); }, (line) => lines.push(line));

        const got = await get(port, { cookie: "next-auth.session-token=secret-cookie", "x-forwarded-for": "203.0.113.7" });

        expect(got.status).toBe(500);
        expect(got.body).toBe("Internal Server Error");
        expect(lines).toEqual(["[server] a request could not be handled (SomeError)"]);
        for (const inside of ["db.internal.example", "person@example.com", "secret-cookie", "203.0.113.7", "127.0.0.1"]) {
            expect(got.body + lines.join("\n")).not.toContain(inside);
        }
    });

    it("the same for a handler that fails later (a rejected promise)", async () => {
        const { port } = await listen(async () => { await new Promise((r) => setTimeout(r, 10)); throw new Error("late"); });

        expect((await get(port)).status).toBe(500);
    });

    it("if the answer had already begun the connection is closed, not decorated", async () => {
        const { port } = await listen(async (_req, res) => { res.writeHead(200); res.write("partial"); throw new Error("mid-way"); });

        await expect(get(port)).rejects.toThrow();
    });
});

describe("the options of a start", () => {
    it("production on port 3000, all interfaces, when nothing is said", () => {
        expect(server.readOptions([], {})).toEqual({ dev: false, port: 3000, hostname: undefined });
    });

    it("--dev is development; nothing else switches it on", () => {
        expect(server.readOptions(["--dev"], {}).dev).toBe(true);
        expect(server.readOptions([], { NODE_ENV: "development" }).dev).toBe(false);
    });

    it("the port: -p, --port, --port=, PORT - an option wins over the variable", () => {
        expect(server.readOptions(["-p", "3100"], {}).port).toBe(3100);
        expect(server.readOptions(["--port", "3101"], { PORT: "9999" }).port).toBe(3101);
        expect(server.readOptions(["--port=3102"], {}).port).toBe(3102);
        expect(server.readOptions([], { PORT: "8080" }).port).toBe(8080);
    });

    it("the interface: -H, --hostname, LISTEN_HOST", () => {
        expect(server.readOptions(["-H", "127.0.0.1"], {}).hostname).toBe("127.0.0.1");
        expect(server.readOptions(["--hostname=::1"], {}).hostname).toBe("::1");
        expect(server.readOptions([], { LISTEN_HOST: "0.0.0.0" }).hostname).toBe("0.0.0.0");
    });

    it.each([["-p", "abc"], ["-p", "0"], ["-p", "70000"], ["-p", "30 00"], ["-p", "-1"], ["-p"]])("a port that is not one is refused (%j)", (...argv) => {
        expect(() => server.readOptions(argv as string[], {})).toThrow("is not a port number");
    });

    it("an option it does not know is refused instead of ignored", () => {
        expect(() => server.readOptions(["--turbo"], {})).toThrow('unknown option "--turbo"');
    });

    it("what a failed start says: a busy port is named as that", () => {
        expect(server.listenErrorMessage({ code: "EADDRINUSE" }, 3000)).toContain("port 3000 is already in use");
        expect(server.listenErrorMessage({ code: "EACCES" }, 80)).toContain("no permission to listen on port 80");
        expect(server.listenErrorMessage(new Error("boom"), 3000)).toBe("[server] could not start listening (Error)");
    });
});

describe("stopping", () => {
    /** A server whose stop signals are the test's to send, and whose exit is recorded instead of carried out. */
    async function stoppable(handle: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, graceMs = 2000) {
        const { server: s, port } = await listen(handle);
        const handlers = new Map<string, () => void>();
        const exits: number[] = [];
        const lines: string[] = [];
        let closed = 0;
        const stop = server.installShutdown(s, async () => { closed++; }, {
            graceMs,
            exit: (code: number) => { exits.push(code); },
            log:  (line: string) => { lines.push(line); },
            on:   (signal: string, handler: () => void) => { handlers.set(signal, handler); },
        });
        return { server: s, port, handlers, exits, lines, stop, appClosed: () => closed };
    }
    const until = async (condition: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!condition() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); return condition(); };
    const refused = (port: number) => new Promise<boolean>((resolve) => {
        const socket = net.connect(port, "127.0.0.1");
        socket.on("connect", () => { socket.destroy(); resolve(false); });
        socket.on("error", () => resolve(true));
    });

    it("listens for SIGTERM and SIGINT", async () => {
        const s = await stoppable(echo);

        expect([...s.handlers.keys()].sort()).toEqual(["SIGINT", "SIGTERM"]);
    });

    it("a request in progress is allowed to finish; new connections are refused; then the app is closed and the process ends with 0", async () => {
        let release!: () => void;
        const s = await stoppable(async (_req, res) => { await new Promise<void>((resolve) => { release = resolve; }); res.end("finished"); });

        const pending = get(s.port);
        await until(() => typeof release === "function");
        s.handlers.get("SIGTERM")!();

        expect(await until(() => s.server.listening === false)).toBe(true);
        expect(await refused(s.port)).toBe(true);
        expect(s.exits).toEqual([]);                    // still waiting for the request
        release();

        expect((await pending).body).toBe("finished");
        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(s.exits).toEqual([0]);
        expect(s.appClosed()).toBe(1);
        expect(s.lines[0]).toBe("[server] SIGTERM: no new connections; finishing the requests in progress");
    });

    it("idle keep-alive connections do not hold the stop back", async () => {
        const s = await stoppable(echo);
        const agent = new http.Agent({ keepAlive: true });
        await get(s.port, {}, { agent });               // the connection stays open, idle

        s.handlers.get("SIGINT")!();

        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(s.exits).toEqual([0]);
        agent.destroy();
    });

    it("a second signal changes nothing", async () => {
        const s = await stoppable(echo);

        s.handlers.get("SIGTERM")!();
        s.handlers.get("SIGTERM")!();
        s.handlers.get("SIGINT")!();

        expect(await until(() => s.exits.length >= 1)).toBe(true);
        await new Promise((r) => setTimeout(r, 100));
        expect(s.exits).toEqual([0]);
        expect(s.appClosed()).toBe(1);
        expect(s.lines.filter((line) => line.includes("no new connections"))).toHaveLength(1);
    });

    it("a request that never finishes does not keep the process forever: after the grace period it ends with 1", async () => {
        const s = await stoppable(() => { /* never answers */ }, 300);
        get(s.port).catch(() => {});
        await new Promise((r) => setTimeout(r, 50));

        s.handlers.get("SIGTERM")!();

        expect(await until(() => s.exits.length === 1, 3000)).toBe(true);
        expect(s.exits).toEqual([1]);
        expect(s.lines.at(-1)).toContain("still busy after");
        expect(s.appClosed()).toBe(0);
    });

    it("the grace period of the real server is ten seconds", () => {
        expect(server.SHUTDOWN_GRACE_MS).toBe(10000);
    });
});
