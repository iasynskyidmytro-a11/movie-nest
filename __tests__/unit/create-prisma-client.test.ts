import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { rememberEvents } from "../helpers/counted-events";
import { codeOf, sourceFiles } from "../helpers/source-code";

/**
 * Who makes a Prisma client, with what settings, and which database it is
 * for. The library is replaced by a class that only records its settings;
 * where a real client connects: `__tests__/infrastructure/prisma-client.test.ts`.
 */

const made = vi.hoisted(() => [] as unknown[]);
const listeners = vi.hoisted(() => new Map<string, (event: { target: string; message: string }) => void>());
vi.mock("@prisma/client", () => ({
    PrismaClient: class {
        user = { update: () => {} };
        constructor(settings: unknown) { made.push(settings); }
        $on(event: string, listener: (event: { target: string; message: string }) => void) { listeners.set(event, listener); }
    },
}));

const factory   = () => import("@/lib/create-prisma-client");
const appClient = async () => (await import("@/lib/prisma")).prisma;
const shared    = globalThis as { prisma?: unknown };
const SERVER_MARK = Symbol.for("movienest.server");
/** A script run by hand has no NODE_ENV at all. */
const NOT_DEVELOPMENT = [undefined, "test", "production"];
// A made-up database. The password has characters that an address has to encode.
const DATABASE = {
    username:   "app",
    password:   "not-a-real-p@ss/word",
    host:       "db.test:6543",
    path:       "/movienest",
    parameters: { schema: "public", sslmode: "require", connection_limit: "7" },
};

/** The address of that database, with more parameters when they are named. */
function address(more: Record<string, string> = {}): string {
    const url = new URL(`postgresql://${DATABASE.host}${DATABASE.path}`);
    url.username = DATABASE.username;
    url.password = DATABASE.password;
    url.search = new URLSearchParams({ ...DATABASE.parameters, ...more }).toString();
    return url.toString();
}

/** The database that the only client was made for, taken apart. */
function madeFor(): typeof DATABASE {
    expect(made).toHaveLength(1);
    const url = new URL((made[0] as { datasources: { db: { url: string } } }).datasources.db.url);
    return {
        username:   decodeURIComponent(url.username),
        password:   decodeURIComponent(url.password),
        host:       url.host,
        path:       url.pathname,
        parameters: Object.fromEntries(url.searchParams) as typeof DATABASE.parameters,
    };
}

/** The same database, with these `options` and no other difference. */
const withOptions = (options: string) => ({ ...DATABASE, parameters: { ...DATABASE.parameters, options } });

beforeEach(() => {
    vi.resetModules();
    made.length = 0;
    listeners.clear();
    delete shared.prisma;
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    delete shared.prisma;
});

const monitoring = rememberEvents();

describe("createPrismaClient", () => {
    it("importing it makes no client and sets no variable", async () => {
        const before = { ...process.env };

        await factory();

        expect(made).toEqual([]);
        expect({ ...process.env }).toEqual(before);
    });

    it("without an address it names none: the client is for the database of DATABASE_URL", async () => {
        const { createPrismaClient } = await factory();

        createPrismaClient();
        createPrismaClient({ log: ["warn"] });

        expect(made).toEqual([{}, { log: ["warn"] }]);
    });

    it("in development Prisma prints the errors itself", async () => {
        vi.stubEnv("NODE_ENV", "development");
        const { createPrismaClient } = await factory();

        createPrismaClient({ log: ["warn", "error"] });

        expect(made).toEqual([{ log: ["warn", "error"] }]);
        expect(listeners.size).toBe(0);
    });

    it.each(NOT_DEVELOPMENT)("NODE_ENV %j: Prisma prints no error, a line of ours names the call that failed", async (mode) => {
        const printed = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.stubEnv("NODE_ENV", mode);
        const { createPrismaClient } = await factory();

        createPrismaClient({ log: ["warn", "error"] });

        expect(made).toEqual([{ log: ["warn", { emit: "event", level: "error" }] }]);
        const message = "Can't reach database server at `db.internal.example:5432`";
        for (const target of ["user.update", "quaint::connector::postgres", "user.FAKE_SECRET", "FAKE_SECRET"]) listeners.get("error")!({ target, message });
        expect(printed.mock.calls).toEqual([["[prisma] user.update failed"], ["[prisma] the engine failed"], ["[prisma] the engine failed"], ["[prisma] the engine failed"]]);
        expect(monitoring.counted("database.")).toEqual({ "database.failed_queries": 4 });
        expect(monitoring.lines).toEqual(printed.mock.calls.flat());

        monitoring.answer.writes = false;
        listeners.get("error")!({ target: "user.update", message });
        expect(printed).toHaveBeenCalledTimes(4);
        printed.mockRestore();
    });

    it("a monitoring that throws: the line of the failed call is written, and Prisma gets no error out of it", async () => {
        const printed = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.stubEnv("NODE_ENV", "production");
        const { createPrismaClient } = await factory();
        createPrismaClient({ log: ["error"] });
        monitoring.answer.fails = true;

        expect(() => listeners.get("error")!({ target: "user.update", message: "FAKE" })).not.toThrow();

        expect(printed).toHaveBeenCalledWith("[prisma] user.update failed");
        printed.mockRestore();
    });

    it("a missing DATABASE_URL does not stop it: the module of the app's client is also loaded where no query is made", async () => {
        vi.stubEnv("DATABASE_URL", undefined);
        const { createPrismaClient } = await factory();

        expect(() => createPrismaClient()).not.toThrow();
    });

    it("an address that is given is the one used", async () => {
        const { createPrismaClient } = await factory();

        createPrismaClient({ url: "postgresql://nobody@127.0.0.1:1/movienest_test", log: [] });

        expect(made).toEqual([{ datasources: { db: { url: "postgresql://nobody@127.0.0.1:1/movienest_test" } }, log: [] }]);
    });

    it.each([["undefined", undefined], ["empty", ""], ["blank", "  "]])("an address that is given but %s is refused, not replaced by DATABASE_URL", async (_label, url) => {
        vi.stubEnv("DATABASE_URL", "postgresql://app:not-a-real-password@127.0.0.1:1/movienest");
        const { createPrismaClient } = await factory();

        expect(() => createPrismaClient({ url })).toThrow("[prisma] the address of the database was given but is empty");
        expect(made).toEqual([]);
    });

    it.each([
        ["the address given",    { url: address() }, undefined],
        ["that of DATABASE_URL", {},                 address()],
    ])("a time limit of a statement is added to %s, and nothing else in it changes", async (_label, settings, variable) => {
        vi.stubEnv("DATABASE_URL", variable);
        const { createPrismaClient } = await factory();

        createPrismaClient({ ...settings, statementTimeoutMs: 1500 });

        expect(madeFor()).toEqual(withOptions("-c statement_timeout=1500"));
    });

    it("options that the address already has are kept, after the time limit", async () => {
        const { createPrismaClient } = await factory();

        createPrismaClient({ url: address({ options: "-c lock_timeout=500" }), statementTimeoutMs: 1500 });

        expect(madeFor()).toEqual(withOptions("-c statement_timeout=1500 -c lock_timeout=500"));
    });

    it("the limit of the wait for a lock is one more of them, and the number of connections takes the place of the one in the address", async () => {
        const { createPrismaClient } = await factory();

        createPrismaClient({ url: address(), statementTimeoutMs: 2000, lockTimeoutMs: 1000, connections: 1 });

        const expected = withOptions("-c statement_timeout=2000 -c lock_timeout=1000");
        expect(madeFor()).toEqual({ ...expected, parameters: { ...expected.parameters, connection_limit: "1" } });
    });

    it.each([
        ["missing",    undefined,                         [{}]],
        ["unreadable", "postgresql://db.test:port/movie", [{ datasources: { db: { url: "postgresql://db.test:port/movie" } } }]],
    ])("with a time limit too, an address that is %s is left for Prisma to report", async (_label, variable, expected) => {
        vi.stubEnv("DATABASE_URL", variable);
        const { createPrismaClient } = await factory();

        createPrismaClient({ statementTimeoutMs: 1500 });

        expect(made).toEqual(expected);
    });

    it("every call makes a client of its own", async () => {
        const { createPrismaClient } = await factory();

        expect(createPrismaClient()).not.toBe(createPrismaClient());
    });
});

describe("the client of the app (lib/prisma.ts)", () => {
    it("in development a module loaded again after a change of the code gets the client that is there", async () => {
        vi.stubEnv("NODE_ENV", "development");

        const first = await appClient();
        vi.resetModules();
        const again = await appClient();

        expect(again).toBe(first);
        expect(made).toEqual([{ log: ["query", "warn", "error"] }]);
    });

    it.each(NOT_DEVELOPMENT)("NODE_ENV %j: it is asked for the errors alone, and production alone does not put it on globalThis", async (mode) => {
        vi.stubEnv("NODE_ENV", mode);

        const client = await appClient();

        expect(made).toEqual([{ log: [{ emit: "event", level: "error" }] }]);
        expect(shared.prisma).toBe(mode === "production" ? undefined : client);
    });

    it("in the process that server.js started a statement has 8 seconds", async () => {
        vi.stubEnv("DATABASE_URL", address());
        vi.stubGlobal(SERVER_MARK as unknown as string, {});

        await appClient();

        expect(madeFor()).toEqual(withOptions("-c statement_timeout=8000"));
    });

    it("in a script, which has no mark of server.js, a statement has no limit", async () => {
        vi.stubEnv("DATABASE_URL", address());

        await appClient();

        expect(made).toHaveLength(1);
        expect(made[0]).not.toHaveProperty("datasources");
    });
});

describe("who makes a client", () => {
    // The code of the running app: the folders and the files that
    // `coverage.include` of vitest.config.mts lists.
    const APP_FOLDERS = ["app", "components", "contexts", "hooks", "lib", "types"];
    const APP_FILES   = ["instrumentation.ts", "proxy.ts", "server.js"];

    const filesIn  = (...folders: string[]) => folders.flatMap(sourceFiles);
    const matching = (pattern: RegExp, files: string[]) => files.filter((file) => pattern.test(codeOf(file)));

    it("in the app, the scripts and the tests only the factory calls the constructor", () => {
        expect(matching(/new\s+PrismaClient\b/, [...filesIn(...APP_FOLDERS, "scripts", "__tests__"), ...APP_FILES]))
            .toEqual(["lib/create-prisma-client.ts"]);
    });

    it("the app has two clients, one of them for the monitoring alone: of its code only these two ask the factory", () => {
        expect(matching(/createPrismaClient\(/, [...filesIn(...APP_FOLDERS), ...APP_FILES]).filter((file) => file !== "lib/create-prisma-client.ts"))
            .toEqual(["lib/monitoring/start.ts", "lib/prisma.ts"]);
    });

    // Without an address a client is for the app's own database.
    it("what runs against a real PostgreSQL names the database at every call, and replaces the app's client", () => {
        const calls = matching(/createPrismaClient\(/, filesIn("__tests__/postgres", "__tests__/helpers"))
            .flatMap((file) => [...codeOf(file).matchAll(/createPrismaClient\(\s*(\{\s*url\b)?/g)].map((call) => `${file} ${call[1] ? "names it" : "does not"}`));
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.filter((call) => call.endsWith("does not"))).toEqual([]);

        const tests = sourceFiles("__tests__/postgres").filter((file) => file.endsWith(".test.ts"));
        expect(tests.length).toBeGreaterThan(0);
        expect(tests.filter((file) => !codeOf(file).includes('vi.mock("@/lib/prisma"'))).toEqual([]);
    });

    // Prisma 6 reads .env by itself when a client is made; nothing may count on
    // it. The app's client is made while the imports run, and any module of
    // the app can lead to it, so the variables have to be there before the
    // first import. The rule asks which files a script imports, not what they
    // reach: a script that needs no variable is an exception with its reason.
    it("a script that imports code of the app loads its variables before any other import", () => {
        const ownWay = [
            // Measures the status store in memory: no database, no variable.
            "scripts/profile-media-status.ts",
            // Loads them with Next's own loader and imports the app inside main().
            "scripts/verify-google-link.ts",
        ];
        const scripts = matching(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"](?:@\/|\.\.\/)/, filesIn("scripts"));
        expect(scripts.length).toBeGreaterThan(0);

        const firstImport = (file: string) => /^import .*$/m.exec(codeOf(file))?.[0] ?? "";
        expect(scripts.filter((file) => !/^import ['"]dotenv\/config['"]/.test(firstImport(file))).sort()).toEqual(ownWay);
    });
});
