import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { errorDigest, logError, printableError } from "@/lib/log-error";
import { SettingError } from "@/lib/setting-error";
import { rememberEvents } from "../helpers/counted-events";

/**
 * One line about a failure, made of what is known to be safe. Every made-up
 * secret here has FAKE in it, so a line may not contain that word.
 */

// The name of a chunk as the build of Next.js writes it, brackets included.
const CHUNK = "server/chunks/[root-of-the-server]__0abc._.js";
let root: string;
const built = (file = CHUNK) => path.join(root, ".next", ...file.split("/"));

/** An error with this stack behind its message. */
function errorAt(message: string, frames: string[], fields: object = {}): Error {
    const err = new Error(message);
    err.stack = [`Error: ${message}`, ...frames.map((frame) => `    at ${frame}`)].join("\n");
    return Object.assign(err, fields);
}

const printed = vi.spyOn(console, "error").mockImplementation(() => {});
const others = (["log", "info", "warn", "debug"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));

/** What was printed: one call, one text, one line. */
function line(): string {
    expect(printed).toHaveBeenCalledTimes(1);
    expect(printed.mock.calls[0]).toHaveLength(1);
    const text = String(printed.mock.calls[0][0]);
    expect(text).not.toContain("\n");
    return text;
}

beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "log-error-"));
    for (const file of [CHUNK, "server/chunks/node_modules_next_dist_1._.js", "server/chunks/[turbopack]_runtime.js", "server/app/(group)/page.js"]) {
        fs.mkdirSync(path.dirname(built(file)), { recursive: true });
        fs.writeFileSync(built(file), "");
    }
    fs.writeFileSync(path.join(root, "FAKE_OUTSIDE.js"), "");
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
    printed.mockReset();
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(process, "cwd").mockReturnValue(root);
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(process.cwd).mockRestore();
    for (const other of others) expect(other).not.toHaveBeenCalled();
});

describe("logError in production", () => {
    it("the place, the kind of the error, the kind of its cause and where it arose", () => {
        const cause = Object.assign(new Error("Can't reach database server at `FAKE_HOST:5432`"), { name: "PrismaClientInitializationError" });

        logError("[posters] failed", errorAt("FAKE", [`load (${built()}:1:95)`], { name: "SessionStoreUnavailableError", cause }));

        expect(line()).toBe(`[posters] failed: SessionStoreUnavailableError < PrismaClientInitializationError P1001 - the database server cannot be reached (.next/${CHUNK}:1:95)`);
    });

    it("no field of the error, of its cause or of its stack gets out by itself", () => {
        const fake = { name: "FAKE_NAME", code: "FAKE_CODE", errorCode: "FAKE_ERROR_CODE", status: "FAKE_STATUS", digest: "FAKE_DIGEST", meta: { code: "FAKE1", message: "FAKE_META" }, input: "https://FAKE_INPUT/" };
        const cause = errorAt("FAKE_CAUSE", ["FAKE_CAUSE_FRAME (FAKE:1:1)"], fake);

        logError("[posters] failed", errorAt("FAKE_MESSAGE", [`FAKE_FUNCTION (${built()}:1:95)`], { ...fake, cause }));

        expect(line()).toBe(`[posters] failed: Error < Error (.next/${CHUNK}:1:95)`);
    });

    it.each([
        ["a file outside the build",           () => path.join(root, "FAKE_OUTSIDE.js")],
        ["a way out of the build",             () => `${path.join(root, ".next")}${path.sep}..${path.sep}FAKE_OUTSIDE.js`],
        ["a file that the build does not have", () => built("server/chunks/FAKE_SECRET.js")],
        ["a file with a query",                () => `${built()}?FAKE_SECRET`],
        ["a relative path",                    () => ".next/FAKE_SECRET.js"],
        ["a module of Node.js",                () => "node:internal/FAKE"],
        ["a library in a chunk of its own",    () => built("server/chunks/node_modules_next_dist_1._.js")],
        ["the runtime of the bundler",         () => built("server/chunks/[turbopack]_runtime.js")],
    ])("%s is no position", (_what, file) => {
        logError("[x] failed", errorAt("FAKE", [`f (${file()}:1:1)`, `${file()}:2:2`]));

        expect(line()).toBe("[x] failed: Error");
    });

    it("the nearest position first, in any form of a frame, also one that waits for a function without a name", () => {
        const page = built("server/app/(group)/page.js");

        logError("[x] failed", errorAt("FAKE", [`async FAKE (${page}:1:1)`, "async Promise.all (index 0)", `${built()}:2:2`, `async ${built()}:3:3`, `new FAKE (${built()}:4:4)`]));

        expect(line()).toBe(`[x] failed: Error (.next/server/app/(group)/page.js:1:1, .next/${CHUNK}:2:2, .next/${CHUNK}:3:3, .next/${CHUNK}:4:4)`);
    });

    it("fifteen positions at most, of a stack that was written by hand: Node.js records fewer", () => {
        logError("[x] failed", errorAt("FAKE", Array.from({ length: 40 }, (_, i) => `f (${built()}:1:${i + 1})`)));

        expect(line().match(/:1:\d+/g)).toEqual(Array.from({ length: 15 }, (_, i) => `:1:${i + 1}`));
    });

    it("a stack made to be slow does not hold the server", () => {
        const started = performance.now();

        logError("[x] failed", errorAt("FAKE", [...Array.from({ length: 98 }, () => " (".repeat(20_000)), `f (${built()}:1:1)`]));

        expect(performance.now() - started).toBeLessThan(1000);
        expect(line()).toBe(`[x] failed: Error (.next/${CHUNK}:1:1)`);
    });

    it("lines of the message that look like frames are not positions", () => {
        logError("[x] failed", errorAt(`FAKE\n    at FAKE (${built()}:7:7)`, [`f (${built()}:1:1)`]));

        expect(line()).toBe(`[x] failed: Error (.next/${CHUNK}:1:1)`);
    });

    it("a stack that does not hold the message has no position: where the message ends is unknown", () => {
        logError("[x] failed", Object.assign(errorAt("FAKE_OLD", [`f (${built()}:1:1)`]), { message: "FAKE_NEW" }));

        expect(line()).toBe("[x] failed: Error");
    });

    it.each<[string, () => unknown]>([
        ["a text",                      () => "FAKE_SECRET"],
        ["nothing",                     () => undefined],
        ["an object",                   () => ({ name: "Error", message: "FAKE", stack: "FAKE" })],
        ["a proxy that always throws",  () => new Proxy({}, { get() { throw new Error("FAKE"); }, getPrototypeOf() { throw new Error("FAKE"); } })],
    ])("%s instead of an error is an unknown error", (_what, thrown) => {
        expect(() => logError("[x] failed", thrown())).not.toThrow();

        expect(line()).toBe("[x] failed: unknown error");
    });

    it.each(["name", "message", "code", "stack", "cause"])("a getter of `%s` that throws costs that field only", (field) => {
        const err = errorAt("FAKE", [], { code: "ECONNREFUSED" });
        Object.defineProperty(err, field, { get() { throw new Error("FAKE"); } });

        expect(() => logError("[x] failed", err)).not.toThrow();

        expect(line()).toBe(field === "code" ? "[x] failed: Error" : "[x] failed: Error ECONNREFUSED - the connection was refused");
    });
});

describe("logError and the monitoring", () => {
    const monitoring = rememberEvents();

    it("the error is reported in fixed words with its places in the build and the code of the page, and nothing else of it", () => {
        const err = errorAt("FAKE", [`f (${built()}:1:95)`], { name: "PrismaClientKnownRequestError", code: "P2002", digest: "1234567890" });

        logError("[x] number 7 failed", err, "[x] failed");

        expect(monitoring.errors).toEqual([{
            operation: "[x] failed", kind: "PrismaClientKnownRequestError P2002", description: "a value that has to be unique exists already",
            query: null, places: [{ file: built(), line: 1, column: 95 }], code: "1234567890", err,
        }]);
        expect(line()).toBe(`[x] number 7 failed: PrismaClientKnownRequestError P2002 - a value that has to be unique exists already (.next/${CHUNK}:1:95)`);
    });

    it("without a name of its own the operation is the place", () => {
        logError("[x] failed", new Error("FAKE"));

        expect(monitoring.errors.map(({ operation }) => operation)).toEqual(["[x] failed"]);
        line();
    });

    it("a repetition is reported and not written", () => {
        monitoring.answer.writes = false;

        logError("[x] failed", new Error("FAKE"));

        expect(monitoring.errors).toHaveLength(1);
        expect(printed).not.toHaveBeenCalled();
    });

    it("a monitoring that fails costs nothing: the line is written", () => {
        monitoring.answer.fails = true;

        for (let i = 0; i < 5; i++) logError("[x] failed", new Error("FAKE"));

        const lines = printed.mock.calls.flat().filter((text) => !String(text).startsWith("[monitoring]"));
        expect(lines).toEqual(Array(5).fill("[x] failed: Error"));
        printed.mockClear();
    });
});

describe("logError in development", () => {
    beforeEach(() => vi.stubEnv("NODE_ENV", "development"));

    it("prints the whole error", () => {
        const err = new Error("the text");

        logError("[x] failed", err);

        expect(printed.mock.calls).toEqual([["[x] failed:", err]]);
    });

    it("does not throw when the console cannot show the error", () => {
        printed.mockImplementationOnce(() => { throw new Error("FAKE"); });

        expect(() => logError("[x] failed", new Error("FAKE"))).not.toThrow();

        expect(printed.mock.lastCall).toEqual(["[x] failed: unknown error"]);
    });
});

describe("printableError - for a place where somebody else prints the error whole", () => {
    /** As Next.js does it with a failed start: it writes before the message, then prints the error. */
    function printedByNext(err: unknown): string {
        const printable = printableError(err);
        printable.message = `An error occurred: ${printable.message}`;
        return inspect(printable);
    }

    it("a wrong setting: its text, without a stack", () => {
        expect(printedByNext(new SettingError("[env] SOME_LIMIT is not set"))).toMatch(/^\[?Error: (An error occurred: )?\[env\] SOME_LIMIT is not set\]?$/);
    });

    it("any other error: its kind and the position in the build, nothing of its text, its fields or the paths of the server", () => {
        const cause = Object.assign(new Error("FAKE_CAUSE"), { code: "ECONNREFUSED" });
        const text = printedByNext(errorAt("FAKE_MESSAGE", [`FAKE (${built()}:1:95)`, `f (${path.join(root, "FAKE_OUTSIDE.js")}:1:1)`], { code: "FAKE_CODE", secret: "FAKE", cause }));

        expect(text).toContain(`Error < Error ECONNREFUSED - the connection was refused (.next/${CHUNK}:1:95)`);
        expect(text).not.toContain("FAKE");
        expect(text).not.toContain(root);
        expect(text).not.toContain("\n");
    });

    it("what is no error, or cannot be read, is an unknown error", () => {
        for (const thrown of ["FAKE", undefined, new Proxy({}, { get() { throw new Error("FAKE"); } })]) {
            expect(printableError(thrown).message).toBe("unknown error");
        }
    });
});

describe("errorDigest", () => {
    it("is the hash of Next.js", () => {
        expect(errorDigest(Object.assign(new Error("x"), { digest: "4294967295" }))).toBe("4294967295");
    });

    it.each(["FAKE_DIGEST", "NEXT_REDIRECT;replace;/nest?q=FAKE;307;", "12345678901", "", 42, undefined])("%j is not one", (digest) => {
        expect(errorDigest(Object.assign(new Error("x"), { digest }))).toBeNull();
    });
});
