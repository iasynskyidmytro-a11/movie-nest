import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { eventually, openTestDatabase, waitingForALock, type TestDatabase } from "../helpers/test-database";

/**
 * The time limit of a statement against a REAL PostgreSQL: what is cancelled,
 * what the cancelled transaction leaves behind, and whether the connections
 * can be used afterwards. The limit is one second here; that the app's own
 * client gets eight, and a script none: `__tests__/unit/create-prisma-client.test.ts`.
 *
 * What this file leaves in the database: nothing.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);

vi.setConfig({ testTimeout: 30_000 });

const LIMIT_MS = 1000;
const CANCELLED = /canceling statement due to statement timeout/;
const EXPIRED = /expired transaction/;

describe("the time limit of a statement on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;
    let app: PrismaClient;

    beforeAll(async () => {
        db = await openTestDatabase("statement-timeout");
        app = db.connect({ statementTimeoutMs: LIMIT_MS });
    }, 120_000);

    afterAll(async () => {
        if (!db) return;
        await db.removeUsers();
        await db.close();
    });

    const nameOf = async (id: string) => (await db.raw.user.findUniqueOrThrow({ where: { id } })).name;
    const exists = async (email: string) => (await db.raw.user.count({ where: { email } })) > 0;

    // Both write one row, then wait for another that somebody else has locked.
    const TRANSACTIONS = [
        {
            kind: "a list of operations",
            error: CANCELLED,
            run: (email: string, id: string) =>
                app.$transaction([
                    app.user.create({ data: { email } }),
                    app.user.update({ where: { id }, data: { name: "changed" } }),
                ]),
        },
        {
            kind: "an interactive transaction",
            error: EXPIRED,
            // Its own limit runs out before that of the statement, as in the app: 5 s and 8 s.
            run: (email: string, id: string) =>
                app.$transaction(async (tx) => {
                    await tx.user.create({ data: { email } });
                    await tx.user.update({ where: { id }, data: { name: "changed" } });
                }, { timeout: LIMIT_MS / 2 }),
        },
    ];

    it.each(TRANSACTIONS)("$kind that waits for a lock is cancelled as a whole, and its connection stays good", async ({ kind, error, run }) => {
        const { id } = await db.newUser("locked");
        const email = db.address(kind.replaceAll(" ", "-"));

        const connection = await db.inTransaction(async (tx) => {
            await tx.$executeRaw`SELECT 1 FROM "User" WHERE "id" = ${id} FOR UPDATE`;
            const refused = expect(run(email, id)).rejects.toThrow(error);
            expect(await eventually(async () => (await waitingForALock(db.raw)) === 1, LIMIT_MS)).toBe(true);
            const [waiting] = await db.raw.$queryRaw<Array<{ pid: number }>>`
                SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            await refused;
            return waiting.pid;
        });

        expect(await exists(email)).toBe(false);
        expect(await nameOf(id)).toBeNull();
        expect(await db.raw.$queryRaw`SELECT state FROM pg_stat_activity WHERE pid = ${connection}`).toEqual([{ state: "idle" }]);

        await run(email, id);
        expect(await exists(email)).toBe(true);
        expect(await nameOf(id)).toBe("changed");
    });

    it("a client without the limit, as a script has, finishes a statement that the app's may not", async () => {
        const script = db.connect();
        const longer = (client: PrismaClient) => client.$queryRaw`SELECT 'done' AS answer FROM pg_sleep(1.5)`;

        await Promise.all([
            expect(longer(app)).rejects.toThrow(CANCELLED),
            expect(longer(script)).resolves.toEqual([{ answer: "done" }]),
        ]);
    });

    // The server stays up meanwhile: this is neither a restart nor a pause of PostgreSQL.
    it("a client whose connections were all ended by the server works again by itself, with the limit", async () => {
        const { id } = await db.newUser("restart");
        const client = db.connect({ statementTimeoutMs: LIMIT_MS });
        const three = () => Promise.all(Array.from({ length: 3 }, () =>
            client.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid FROM pg_sleep(0.1)`));
        const before = (await three()).map(([row]) => row.pid);
        expect(new Set(before).size).toBe(3);

        await db.raw.$queryRaw`SELECT pg_terminate_backend(pid) FROM unnest(${before}::int[]) AS pid`;

        expect(await eventually(() => three().then(() => true, () => false))).toBe(true);
        await client.user.update({ where: { id }, data: { name: "after" } });
        expect(await nameOf(id)).toBe("after");
        expect(await client.$queryRaw`SELECT current_setting('statement_timeout') AS value`).toEqual([{ value: "1s" }]);
    });
});
