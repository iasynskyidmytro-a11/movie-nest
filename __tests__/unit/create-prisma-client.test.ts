import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { codeOf, sourceFiles } from "../helpers/source-code";

/**
 * Who makes a Prisma client, with what settings, and which database it is
 * for. The library is replaced by a class that only records its settings;
 * where a real client connects: `__tests__/infrastructure/prisma-client.test.ts`.
 */

const made = vi.hoisted(() => [] as unknown[]);
vi.mock("@prisma/client", () => ({
    PrismaClient: class {
        constructor(settings: unknown) { made.push(settings); }
    },
}));

const factory   = () => import("@/lib/create-prisma-client");
const appClient = async () => (await import("@/lib/prisma")).prisma;
const shared    = globalThis as { prisma?: unknown };

beforeEach(() => {
    vi.resetModules();
    made.length = 0;
    delete shared.prisma;
});

afterEach(() => {
    vi.unstubAllEnvs();
    delete shared.prisma;
});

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
        createPrismaClient({ log: ["warn", "error"] });

        expect(made).toEqual([{}, { log: ["warn", "error"] }]);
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

    it("in production it prints errors only and is not put on globalThis", async () => {
        vi.stubEnv("NODE_ENV", "production");

        await appClient();

        expect(made).toEqual([{ log: ["error"] }]);
        expect(shared.prisma).toBeUndefined();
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

    it("the app has one client: of its code only lib/prisma.ts asks the factory", () => {
        expect(matching(/createPrismaClient\(/, [...filesIn(...APP_FOLDERS), ...APP_FILES]).filter((file) => file !== "lib/create-prisma-client.ts"))
            .toEqual(["lib/prisma.ts"]);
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
