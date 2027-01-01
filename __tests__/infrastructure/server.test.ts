import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import http from "http";
import net from "net";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { createRequire } from "module";
import type { AddressInfo } from "net";
import { MONITOR } from "@/lib/monitoring";
import { rememberEvents } from "../helpers/counted-events";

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
    MONITOR: symbol;
    SHUTDOWN_GRACE_MS: number;
    readOptions(argv: string[], env: Record<string, string | undefined>): { dev: boolean; port: number; hostname: string | undefined };
    stampPeerAddress(req: http.IncomingMessage): string;
    createRequestListener(handle: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, log?: (line: string) => void, underWay?: Set<Promise<unknown>>): http.RequestListener;
    installShutdown(server: http.Server, closeApp: () => unknown, options?: Record<string, unknown>): (signal: string) => void;
    listenErrorMessage(err: unknown, port: number): string;
    startErrorMessage(err: unknown, hasBuild: boolean): string;
};

const open: http.Server[] = [];
afterEach(async () => {
    for (const s of open.splice(0)) {
        s.closeAllConnections?.();
        await new Promise((resolve) => s.close(resolve));
    }
});

/** A real server on a free port, running the listener of server.js in front of `handle`. */
async function listen(handle: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, log: (line: string) => void = () => {}, underWay?: Set<Promise<unknown>>) {
    const s = http.createServer(server.createRequestListener(handle, log, underWay));
    open.push(s);
    await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
    return { server: s, port: (s.address() as AddressInfo).port };
}

type Got = { status: number; body: string; headers: http.IncomingHttpHeaders };
/** One request with exactly these header lines; an array value is sent as several lines. */
function get(port: number, headers: Record<string, string | string[]> = {}, { localAddress = "127.0.0.1", agent, target = "/", method = "GET" }: { localAddress?: string; agent?: http.Agent; target?: string; method?: string } = {}): Promise<Got> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, path: target, method, localAddress, agent, headers: agent ? headers : { connection: "close", ...headers } }, (res) => {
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

    it("the monitoring is looked for where the app puts it", () => {
        expect(server.MONITOR).toBe(MONITOR);
    });

    it("server.js uses only public APIs: no patching of Node.js or Next.js, no diagnostics channel", () => {
        const source = fs.readFileSync(path.join(process.cwd(), "server.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

        expect([...source.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]).sort()).toEqual(["fs", "http", "next", "path", "util"]);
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
        const { port } = await listen(() => { throw Object.assign(new Error("database at db.internal.example:5432 said no to person@example.com"), { name: "FakeSecretError" }); }, (line) => lines.push(line));

        const got = await get(port, { cookie: "next-auth.session-token=secret-cookie", "x-forwarded-for": "203.0.113.7" });

        expect(got.status).toBe(500);
        expect(got.body).toBe("Internal Server Error");
        expect(lines).toEqual(["[server] a request could not be handled (Error)"]);
        for (const inside of ["FakeSecret", "db.internal.example", "person@example.com", "secret-cookie", "203.0.113.7", "127.0.0.1"]) {
            expect(got.body + lines.join("\n")).not.toContain(inside);
        }
    });

    it.each<[string, () => unknown, string]>([
        ["a class of JavaScript", () => new TypeError("x"), "TypeError"],
        ["a code of the system",  () => Object.assign(new Error("connect ECONNREFUSED FakeSecret"), { code: "ECONNREFUSED" }), "Error ECONNREFUSED"],
        ["a code of its own",     () => Object.assign(new TypeError("x"), { code: "FAKE_SECRET" }), "TypeError"],
        ["something else",        () => "FakeSecret",       "unknown error"],
        ["an error that cannot be read", () => Object.defineProperty(new Error("x"), "name", { get() { throw new Error("FakeSecret"); } }), "unknown error"],
    ])("the kind in the log: %s", async (_what, thrown, kind) => {
        const lines: string[] = [];
        const { port } = await listen(() => { throw thrown(); }, (line) => lines.push(line));

        expect((await get(port)).status).toBe(500);
        expect(lines).toEqual([`[server] a request could not be handled (${kind})`]);
    });

    it("a 500 that Next.js answered by itself leaves a line, another answer does not", async () => {
        const lines: string[] = [];
        const { port } = await listen((req, res) => { res.statusCode = Number(req.headers["x-status"]); res.end(); }, (line) => lines.push(line));

        for (const status of ["200", "404", "503", "500"]) await get(port, { "x-status": status });

        expect(lines).toEqual(["[server] a GET request for a page was answered with 500"]);
    });

    describe("with the monitoring", () => {
        const monitoring = rememberEvents();

        it("every 500 is counted, and its line is written only when it is not one of many", async () => {
            const lines: string[] = [];
            const { port } = await listen((req, res) => {
                if (req.headers["x-status"] === "throw") throw new TypeError("FakeSecret");
                res.statusCode = Number(req.headers["x-status"]);
                res.end();
            }, (line) => lines.push(line));

            for (const status of ["200", "503", "500", "throw"]) await get(port, { "x-status": status });
            monitoring.answer.writes = false;
            await get(port, { "x-status": "500" });

            const [answered, threw] = ["[server] a GET request for a page was answered with 500", "[server] a request could not be handled (TypeError)"];
            expect(monitoring.counted("")).toEqual({ "answers.500": 3 });
            expect(monitoring.lines).toEqual([answered, threw, answered]);
            expect(lines).toEqual([answered, threw]);
        });

        /** Begins an answer with this status and fails in the middle of it. */
        const breaksOff = (req: http.IncomingMessage, res: http.ServerResponse) => {
            res.writeHead(Number(req.headers["x-status"]));
            res.write("partial");
            throw new TypeError("FakeSecret");
        };
        const BROKEN_OFF = "[server] a request could not be handled after its answer had begun (TypeError)";

        it.each([[200, 0], [404, 0], [503, 0], [500, 1]])("an answer that began with %i and broke off is counted as an answer with 500 %i times, and has its line", async (status, times) => {
            const lines: string[] = [];
            const { port } = await listen(breaksOff, (line) => lines.push(line));

            await expect(get(port, { "x-status": String(status) })).rejects.toThrow();

            expect(monitoring.counted("")).toEqual(times === 0 ? {} : { "answers.500": times });
            expect(lines).toEqual([BROKEN_OFF]);
        });

        it("an answer with 500 that was sent whole before the failure is counted once", async () => {
            const lines: string[] = [];
            const { port } = await listen((_req, res) => { res.statusCode = 500; res.end("sent"); throw new TypeError("FakeSecret"); }, (line) => lines.push(line));

            await get(port).catch(() => {});

            expect(monitoring.counted("")).toEqual({ "answers.500": 1 });
            expect(lines).toEqual([BROKEN_OFF]);
        });

        it("a monitoring that throws changes no answer, and every line is written", async () => {
            monitoring.answer.fails = true;
            const lines: string[] = [];
            const { port } = await listen((req, res) => {
                if (req.headers["x-status"] === "throw") throw new TypeError("FakeSecret");
                res.statusCode = Number(req.headers["x-status"]);
                res.end("of Next.js");
            }, (line) => lines.push(line));

            const got = [];
            for (const status of ["200", "500", "throw", "500"]) got.push(await get(port, { "x-status": status }));

            expect(got.map(({ status, body }) => [status, body])).toEqual([[200, "of Next.js"], [500, "of Next.js"], [500, "Internal Server Error"], [500, "of Next.js"]]);
            const answered = "[server] a GET request for a page was answered with 500";
            expect(lines).toEqual([answered, "[server] a request could not be handled (TypeError)", answered]);
        });
    });

    it.each([
        ["GET",  "/people/123?name=FakeSecret",                 "a GET request for a page"],
        ["POST", "/api/account/delete?token=FakeSecret",         "a POST request for the API"],
        ["GET",  "/_next/image?url=https%3A%2F%2FFakeSecret",    "a GET request for a file of Next.js"],
        ["GET",  "/FakeSecret/api/_next/",                       "a GET request for a page"],
    ])("the line says what kind of address was asked for, not the address: %s %s", async (method, target, what) => {
        const lines: string[] = [];
        // Next.js may rewrite the address of the request while it handles it.
        const { port } = await listen((req, res) => { req.url = "/FakeSecret"; res.statusCode = 500; res.end(); }, (line) => lines.push(line));

        await get(port, { cookie: "FakeSecret" }, { method, target });

        expect(lines).toEqual([`[server] ${what} was answered with 500`]);
    });

    it("Next.js prints no error of a request itself, except in development", () => {
        expect(fs.readFileSync(path.join(process.cwd(), "server.js"), "utf8")).toMatch(/quiet: !options\.dev,/);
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

/**
 * In a process of its own, for both streams whole. What stands behind the
 * listener prints every request it gets with all its headers, as Next.js does
 * with a call of a Server Action it does not know.
 */
describe("a call of a Server Action, which the app has none of", () => {
    const SCRIPT = `
        const { createRequestListener } = require("./server.js");
        const behind = (req, res) => { console.log("handled"); console.warn(new Error(JSON.stringify(req.headers))); req.pipe(res); };
        const server = require("http").createServer(createRequestListener(behind));
        server.listen(0, "127.0.0.1", () => process.send(server.address().port));
        process.on("message", () => { server.closeAllConnections(); server.close(); process.disconnect(); });
    `;

    /** Sends the requests one after another; what each was answered, and what the server wrote. */
    async function answers(requests: Array<{ method: string; target?: string; headers: Record<string, string>; body?: string }>) {
        const child = spawn(process.execPath, ["-e", SCRIPT], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe", "ipc"], timeout: 30_000 });
        let out = "", err = "";
        child.stdout!.on("data", (chunk) => { out += chunk; });
        child.stderr!.on("data", (chunk) => { err += chunk; });
        const port = await new Promise<number>((resolve, reject) => { child.on("message", (sent) => resolve(Number(sent))); child.on("error", reject); });
        const got: Array<{ status: number; body: string }> = [];
        for (const { method, target = "/", headers, body } of requests) {
            const res = await fetch(`http://127.0.0.1:${port}${target}`, { method, headers, body });
            got.push({ status: res.status, body: await res.text() });
        }
        child.send("stop");
        await new Promise((resolve) => child.on("close", resolve));
        return { got, out, err };
    }

    it("is refused before Next.js: neither the header nor anything else of the request is on stdout or stderr", async () => {
        const form = "--x\r\nContent-Disposition: form-data; name=\"$ACTION_ID_FAKE_SECRET\"\r\n\r\nFAKE_SECRET\r\n--x--\r\n";
        const { got, out, err } = await answers([
            { method: "POST", headers: { "next-action": "FAKE_SECRET", "content-type": "text/plain" }, body: "FAKE_SECRET" },
            { method: "POST", headers: { "Next-Action": "00aabbccddeeff00112233445566778899aabbccdd" }, body: "[]" },
            { method: "POST", headers: { "next-action": "" } },
            { method: "POST", target: "/api/health/FAKE_SECRET", headers: { "next-action": "FAKE_SECRET" } },
            { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x", origin: "https://FAKE_SECRET.test" }, body: form },
        ]);

        const refusal = { status: 400, body: '{"error":"Server Actions and multipart/form-data are not supported"}' };
        expect(got).toEqual([refusal, refusal, refusal, refusal, refusal]);
        expect({ out, err }).toEqual({ out: "", err: "" });
    }, 40_000);

    it("the requests that the app and NextAuth make go through as they are", async () => {
        const { got, out } = await answers([
            { method: "POST",   target: "/api/movies",                       headers: { "content-type": "application/json" }, body: '{"id":"tmdb-movie-1"}' },
            { method: "POST",   target: "/api/auth/callback/credentials",    headers: { "content-type": "application/x-www-form-urlencoded" }, body: "csrfToken=x" },
            { method: "DELETE", target: "/api/account/sessions/current",     headers: {} },
            { method: "GET",    target: "/nest",                             headers: { rsc: "1" } },
        ]);

        expect(got).toEqual([
            { status: 200, body: '{"id":"tmdb-movie-1"}' }, { status: 200, body: "csrfToken=x" }, { status: 200, body: "" }, { status: 200, body: "" },
        ]);
        expect(out.trim().split(/\r?\n/)).toEqual(["handled", "handled", "handled", "handled"]);
    }, 40_000);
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

    it("the text says where the wrong port stands, and does not repeat it", () => {
        expect(() => server.readOptions(["-p", "FAKE_SECRET"], {})).toThrow(/^the value of -p \/ --port is not a port number from 1 to 65535$/);
        expect(() => server.readOptions([], { PORT: "FAKE_SECRET" })).toThrow(/^PORT is not a port number from 1 to 65535$/);
    });

    it("an option it does not know is refused instead of ignored: the text says which one by its place, and does not repeat it", () => {
        expect(() => server.readOptions(["--dev", "--token=FAKE_SECRET"], {}))
            .toThrow(/^argument 2 is an unknown option \(known: --dev, -p \/ --port, -H \/ --hostname\)$/);
    });

    it("what a failed start says: a busy port is named as that", () => {
        expect(server.listenErrorMessage({ code: "EADDRINUSE" }, 3000)).toContain("port 3000 is already in use");
        expect(server.listenErrorMessage({ code: "EACCES" }, 80)).toContain("no permission to listen on port 80");
        expect(server.listenErrorMessage(new Error("boom"), 3000)).toBe("[server] could not start listening (Error)");
    });

    it("an interface that this computer does not have: the text names the setting, not its value", async () => {
        // 203.0.113.0/24 is for documentation: no computer has an address of it.
        const err = await new Promise<Error>((resolve) => http.createServer().on("error", resolve).listen(0, "203.0.113.7"));
        expect(err.message).toContain("203.0.113.7");

        expect(server.listenErrorMessage(err, 3000)).toBe("[server] the interface named by -H / --hostname or LISTEN_HOST is not one of this computer (EADDRNOTAVAIL)");
    });

    it("what a start says that failed before: the kind of the error, and whether the build is missing", () => {
        const err = Object.assign(new Error("Cannot find module '/srv/FAKE_PATH'"), { code: "MODULE_NOT_FOUND" });

        expect(server.startErrorMessage(err, true)).toBe("[server] could not start (Error MODULE_NOT_FOUND)");
        expect(server.startErrorMessage(err, false)).toBe("[server] could not start (Error MODULE_NOT_FOUND): there is no production build, run `npm run build` first");
    });
});

/**
 * The file as it is started, in a process of its own: both streams, whole.
 * The folder it runs in is empty, so Next.js finds no build, no settings and
 * nothing to change.
 */
describe("a start that fails, as the operator sees it", () => {
    let folder: string;
    beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), "movienest-start-")); });
    afterEach(() => { fs.rmSync(folder, { recursive: true, force: true }); });

    function start(args: string[], env: Record<string, string> = {}): Promise<{ out: string; err: string; code: number | null }> {
        const { PORT: _port, LISTEN_HOST: _host, NEXT_DIST_DIR: _dist, ...rest } = process.env;
        return new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [path.join(process.cwd(), "server.js"), ...args], {
                cwd: folder,
                env: { ...rest, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ...env },
                timeout: 30_000,
            });
            let out = "", err = "";
            child.stdout.on("data", (chunk) => { out += chunk; });
            child.stderr.on("data", (chunk) => { err += chunk; });
            child.on("error", reject);
            child.on("close", (code) => resolve({ out, err, code }));
        });
    }

    it.each<[string, string[], Record<string, string>, string]>([
        ["an unknown option",       ["--token=FAKE_SECRET"], {},                      "argument 1 is an unknown option (known: --dev, -p / --port, -H / --hostname)"],
        ["the same in development", ["--dev", "FAKE_SECRET"], {},                     "argument 2 is an unknown option (known: --dev, -p / --port, -H / --hostname)"],
        ["a port that is not one",  [],                      { PORT: "FAKE_SECRET" }, "PORT is not a port number from 1 to 65535"],
    ])("%s: one line with the reason, the process ends with 1", async (_what, args, env, reason) => {
        expect(await start(args, env)).toEqual({ out: "", err: `[server] could not start: ${reason}\n`, code: 1 });
    }, 40_000);

    it("no production build: the line says what to do, no path and no stack stand in either stream", async () => {
        const { out, err, code } = await start(["-p", "3999"], { LISTEN_HOST: "FAKE_HOST", NEXT_DIST_DIR: "FAKE_FOLDER" });

        expect({ err, code }).toEqual({ err: "[server] could not start (Error): there is no production build, run `npm run build` first\n", code: 1 });
        // Next.js may say there how long it read its settings.
        for (const inside of ["FAKE", folder, process.cwd(), "    at "]) expect(out).not.toContain(inside);
    }, 40_000);
});

describe("stopping", () => {
    /** A server whose stop signals are the test's to send, and whose exit is recorded instead of carried out. */
    async function stoppable(handle: (req: http.IncomingMessage, res: http.ServerResponse) => unknown, graceMs = 2000, finish?: () => unknown, more: Record<string, unknown> = {}) {
        const underWay = new Set<Promise<unknown>>();
        const { server: s, port } = await listen(handle, () => {}, underWay);
        const handlers = new Map<string, () => void>();
        const exits: number[] = [];
        const lines: string[] = [];
        let closed = 0;
        const stop = server.installShutdown(s, async () => { closed++; }, {
            graceMs,
            underWay,
            ...(finish && { finish }),
            ...more,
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

    it("what the monitoring has is written before the end: after the last request, and once", async () => {
        const order: string[] = [];
        const s = await stoppable(async (_req, res) => { await new Promise((r) => setTimeout(r, 50)); res.end(); order.push("answered"); }, 2000, async () => {
            await new Promise((r) => setTimeout(r, 50));
            order.push(`written, ${s.exits.length} ends`);
        });
        const pending = get(s.port);
        await new Promise((r) => setTimeout(r, 20));

        s.handlers.get("SIGTERM")!();

        await pending;
        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(order).toEqual(["answered", "written, 0 ends"]);
        expect(s.exits).toEqual([0]);
    });

    it("...also when a request does not end in time", async () => {
        const written = vi.fn();
        const s = await stoppable(() => { /* never answers */ }, 200, written);
        get(s.port).catch(() => {});
        await new Promise((r) => setTimeout(r, 50));

        s.handlers.get("SIGTERM")!();

        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(written).toHaveBeenCalledTimes(1);
        expect(s.exits).toEqual([1]);
    });

    const BUSY = expect.stringContaining("still busy after");
    const sleep = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

    it("the monitoring is told at once, collects the errors of the requests in progress, and writes when the last one is over", async () => {
        const order: string[] = [];
        const shared = globalThis as unknown as Record<symbol, unknown>;
        shared[MONITOR] = {
            count: (name: string) => { order.push(name); }, line: () => true,
            beginStop: () => { order.push("told"); }, stop: async () => { order.push("written"); },
        };
        try {
            const s = await stoppable(async (req, res) => {
                await sleep(req.url === "/throws" ? 100 : 200);
                order.push(`${req.url} fails`);
                if (req.url === "/throws") throw new Error("FAKE");
                res.statusCode = 500;
                res.end();
                await sleep(100);       // what Next.js still does after an answer
            }, 2000, undefined, { closeApp: undefined });
            const answers = ["/throws", "/answers"].map((target) => get(s.port, {}, { target }));
            await sleep(50);

            s.handlers.get("SIGTERM")!();

            expect((await Promise.all(answers)).map(({ status }) => status)).toEqual([500, 500]);
            expect(await until(() => s.exits.length === 1)).toBe(true);
            expect(order).toEqual(["told", "/throws fails", "answers.500", "/answers fails", "answers.500", "written"]);
            expect(s.exits).toEqual([0]);
        } finally {
            delete shared[MONITOR];
        }
    });

    it("a request that ends just in time: the last write may go past the grace period, and the end is an ordinary one", async () => {
        let isWritten = false;
        const s = await stoppable(async (_req, res) => { await sleep(300); res.end("finished"); }, 500, async () => { await sleep(500); isWritten = true; });
        const pending = get(s.port);
        await sleep(20);

        s.handlers.get("SIGTERM")!();

        expect((await pending).body).toBe("finished");
        expect(await until(() => s.exits.length > 0)).toBe(true);
        await sleep(100);
        expect([s.exits, isWritten, s.appClosed()]).toEqual([[0], true, 1]);
        expect(s.lines).not.toContainEqual(BUSY);
    });

    it("a connection that its client keeps open does not count as a request in progress once it has its answer", async () => {
        const s = await stoppable(async (_req, res) => { await sleep(300); res.end("finished"); }, 1000);
        const agent = new http.Agent({ keepAlive: true });
        const pending = get(s.port, {}, { agent });
        await sleep(50);

        s.handlers.get("SIGTERM")!();

        expect((await pending).body).toBe("finished");
        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(s.exits).toEqual([0]);
        expect(s.lines).not.toContainEqual(BUSY);
        agent.destroy();
    });

    it("an answer that the visitor has given up is not waited for, although its handling never ends", async () => {
        const s = await stoppable((_req, res) => { res.write("a part"); return new Promise(() => {}); });
        const request = http.get({ host: "127.0.0.1", port: s.port, agent: false }).on("error", () => {});
        await new Promise((resolve) => { request.on("response", resolve); });
        request.destroy();
        await sleep(50);
        const from = Date.now();

        s.handlers.get("SIGTERM")!();

        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(s.exits).toEqual([0]);
        expect(Date.now() - from).toBeLessThan(400);
    });

    it("a second signal during the last write neither repeats nor prolongs it", async () => {
        const finish = vi.fn(() => sleep(300));
        const s = await stoppable(echo, 2000, finish);
        const from = Date.now();

        s.handlers.get("SIGTERM")!();
        await until(() => finish.mock.calls.length === 1);
        for (const signal of ["SIGTERM", "SIGINT"]) { await sleep(100); s.handlers.get(signal)!(); }

        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(Date.now() - from).toBeLessThan(600);
        await sleep(400);
        expect(finish).toHaveBeenCalledTimes(1);
        expect(s.exits).toEqual([0]);
    });

    it("a monitoring that never ends its last write is left behind, and the end is an ordinary one", async () => {
        const s = await stoppable(echo, 2000, () => new Promise(() => {}), { lastWriteMs: 200 });

        s.handlers.get("SIGTERM")!();

        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect([s.exits, s.appClosed()]).toEqual([[0], 1]);
        expect(s.lines).toHaveLength(1);
    });

    it("Next.js that does not close does not keep the process: it ends with 1, and the log names the reason", async () => {
        const { server: s } = await listen(echo);
        const exits: number[] = [], lines: string[] = [];
        const stop = server.installShutdown(s, () => new Promise(() => {}), { closeAppMs: 200, finish: () => {}, exit: (code: number) => { exits.push(code); }, log: (line: string) => { lines.push(line); }, on: () => {} });

        stop("SIGTERM");

        expect(await until(() => exits.length === 1)).toBe(true);
        expect(exits).toEqual([1]);
        expect(lines.slice(1)).toEqual([expect.stringMatching(/^\[server\] Next\.js was not closed within \d+ s - stopping anyway$/)]);
    });

    it("a monitoring that fails does not stop the end", async () => {
        const s = await stoppable(echo, 2000, () => { throw new Error("FakeSecret"); });

        s.handlers.get("SIGTERM")!();

        expect(await until(() => s.exits.length === 1)).toBe(true);
        expect(s.exits).toEqual([0]);
        expect(s.appClosed()).toBe(1);
    });

    it("the grace period of the real server is ten seconds", () => {
        expect(server.SHUTDOWN_GRACE_MS).toBe(10000);
    });
});
