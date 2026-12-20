import net from "node:net";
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
