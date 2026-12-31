import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPrismaClient } from "@/lib/create-prisma-client";

/**
 * Where a real client connects. Two servers of this test stand in for the
 * app's database and for a database that a caller names; both only count the
 * connections and hang up, so every query fails and no database is reached.
 */

type Listener = { address: string; connections: () => number; close: () => Promise<void> };

async function listen(database: string): Promise<Listener> {
    let connections = 0;
    const server = net.createServer((socket) => {
        connections++;
        socket.on("error", () => {});
        socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    return {
        address:     `postgresql://nobody:not-a-real-password@127.0.0.1:${port}/${database}`,
        connections: () => connections,
        close:       () => new Promise((resolve) => server.close(() => resolve())),
    };
}

describe("the database a client connects to", () => {
    let ofTheApp: Listener, named: Listener;

    beforeEach(async () => {
        [ofTheApp, named] = await Promise.all([listen("app"), listen("named")]);
        // Set before a client exists: Prisma 6 fills in from .env what is not set.
        vi.stubEnv("DATABASE_URL", ofTheApp.address);
        vi.stubEnv("DIRECT_URL", ofTheApp.address);
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await Promise.all([ofTheApp.close(), named.close()]);
    });

    async function ask(settings?: Parameters<typeof createPrismaClient>[0]): Promise<void> {
        const client = createPrismaClient({ log: [], ...settings });
        try {
            await expect(client.$queryRaw`SELECT 1`).rejects.toThrow();
        } finally {
            await client.$disconnect();
        }
    }

    it("the one the caller names - the app's is not touched although DATABASE_URL is set", async () => {
        await ask({ url: named.address });

        expect(named.connections()).toBeGreaterThan(0);
        expect(ofTheApp.connections()).toBe(0);
    }, 30_000);

    it("the one of DATABASE_URL when the caller names none", async () => {
        await ask();

        expect(ofTheApp.connections()).toBeGreaterThan(0);
        expect(named.connections()).toBe(0);
    }, 30_000);
});

/**
 * What a process writes when the database cannot be reached: a real
 * process, because the engine could write past the console of the test. Nothing
 * listens on port 1.
 */
describe.concurrent("the log of the app's client", () => {
    function run(NODE_ENV: string | undefined): Promise<{ out: string; err: string; code: number | null }> {
        const address = "postgresql://FAKE_USER:not-a-real-password@127.0.0.1:1/FAKE_DATABASE?connect_timeout=2";
        return new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [path.join("node_modules", "tsx", "dist", "cli.mjs"), "--tsconfig", "tsconfig.json", path.join("__tests__", "helpers", "ask-unreachable-database.ts")], {
                cwd: process.cwd(),
                env: { ...process.env, NODE_ENV: NODE_ENV as "production", DATABASE_URL: address, DIRECT_URL: address },
                timeout: 30_000,
            });
            let out = "", err = "";
            child.stdout.on("data", (chunk) => { out += chunk; });
            child.stderr.on("data", (chunk) => { err += chunk; });
            child.on("error", reject);
            child.on("close", (code) => resolve({ out, err, code }));
        });
    }

    it.each([undefined, "test", "production"])("NODE_ENV %j: the call and the kind of the error on stderr, nothing on stdout, no address and no value on either", async (mode) => {
        const { out, err, code } = await run(mode);

        expect(out).toBe("");
        expect(err.trim().split(/\r?\n/)).toEqual([
            "[prisma] user.findUnique failed",
            "[test] failed: PrismaClientInitializationError P1001 - the database server cannot be reached; query user.findUnique",
            "[prisma] $queryRaw failed",
            "[test] failed: PrismaClientInitializationError P1001 - the database server cannot be reached; query $queryRaw",
            "[test] failed: PrismaClientValidationError - Prisma refuses the arguments of a query; query user.update",
        ]);
        expect(code).toBe(0);
    }, 60_000);

    it("in development: the whole error, from Prisma and from our own line", async () => {
        const { out, err, code } = await run("development");

        expect(`${out}${err}`).toMatch(/prisma:error[^]*Can't reach database server at `127\.0\.0\.1:1`/);
        expect(err).toMatch(/\[test\] failed: PrismaClientInitializationError: [^]*Can't reach database server at `127\.0\.0\.1:1`/);
        expect(code).toBe(0);
    }, 60_000);
});
