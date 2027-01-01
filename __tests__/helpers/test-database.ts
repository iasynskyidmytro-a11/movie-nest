import fs from "fs";
import net from "net";
import path from "path";
import { spawnSync } from "child_process";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/create-prisma-client";
import {
    checkTestDatabaseUrl,
    checkConnectedTestDatabase,
    testDatabaseRefusal,
    TEST_USER_EMAIL_DOMAIN,
    type QueryRunner,
} from "@/lib/test-database-guard";

/**
 * The guarded start of a test file that runs against a REAL PostgreSQL
 * (`__tests__/postgres`), in one place.
 *
 * `openTestDatabase` hands out a database only after
 * `lib/test-database-guard.ts` has accepted both the connection string in
 * TEST_DATABASE_URL and the database behind it (this computer, a server other
 * than the app's, a marker a person put there, no foreign data). No flag and
 * no variable skips a step, and without the variable it refuses - it does not
 * skip. How to set a database up: `docs/agent-operations/TESTING_STRATEGY.md`.
 *
 * What it does to that database, and nothing more:
 *   - `prisma migrate deploy` (pending migrations only; never a reset);
 *   - when asked, writes a user or a title (`newUser`, `newTitle`) and
 *     deletes the users of the calling file (`removeUsers`).
 *
 * The app's own database client is never created. A test file replaces
 * `@/lib/prisma` with `prismaModule` below, and the app's code then talks to
 * the client this helper opened:
 *
 *     vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
 */

const TEST_URL = (process.env.TEST_DATABASE_URL ?? "").trim();

/** The client the app's code gets in place of its own. Set by `openTestDatabase`; a test may point it elsewhere. */
export const appDatabase: { client: object | null } = { client: null };

/** What `@/lib/prisma` is replaced with (see above). */
export const prismaModule = {
    prisma: new Proxy({}, { get: (_target, property) => (appDatabase.client as Record<PropertyKey, unknown>)[property] }),
};

/** The app's own connection strings, from wherever they are kept - only to make sure this is NOT one of them. */
function workingConnectionStrings(): Array<string | undefined> {
    const found: Array<string | undefined> = [process.env.DATABASE_URL, process.env.DIRECT_URL];
    for (const file of [".env", ".env.local"]) {
        let text: string;
        try {
            text = fs.readFileSync(path.join(process.cwd(), file), "utf8");
        } catch {
            continue;
        }
        for (const line of text.split(/\r?\n/)) {
            const match = /^\s*(?:DATABASE_URL|DIRECT_URL)\s*=\s*(.*)$/.exec(line);
            if (match) found.push(match[1].trim().replace(/^["']|["']$/g, ""));
        }
    }
    return found;
}

export type CliResult = { status: number | null; output: string };

/** The Prisma CLI against the test database. What it printed is returned without the password. */
export function prismaCli(args: string[]): CliResult {
    const run = spawnSync(process.execPath, [path.join("node_modules", "prisma", "build", "index.js"), ...args], {
        cwd:      process.cwd(),
        encoding: "utf8",
        // Both names point at the test database for this child process only.
        env:      { ...process.env, DATABASE_URL: TEST_URL, DIRECT_URL: TEST_URL },
    });
    const password = (() => { try { return new URL(TEST_URL).password; } catch { return ""; } })();
    const output = `${run.stdout}${run.stderr}`;
    return { status: run.status, output: password ? output.split(password).join("***") : output };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks `condition` again and again until it says yes, or until `ms` have passed. */
export async function eventually(condition: () => Promise<boolean>, ms = 8000): Promise<boolean> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        if (await condition()) return true;
        await sleep(50);
    }
    return condition();
}

/**
 * Runs `body` with a client pointed at an address of this computer where
 * nothing listens: a database that is stopped. It is `body` that decides who
 * gets that client (`appDatabase.client`, or a store made for the test).
 */
export async function withStoppedDatabase<T>(body: (stopped: PrismaClient) => Promise<T>): Promise<T> {
    const port = await new Promise<number>((resolve) => {
        const probe = net.createServer();
        probe.listen(0, "127.0.0.1", () => {
            const { port: free } = probe.address() as net.AddressInfo;
            probe.close(() => resolve(free));
        });
    });
    const stopped = createPrismaClient({
        url: `postgresql://nobody:not-a-real-password@127.0.0.1:${port}/none?connect_timeout=2`,
        log: [],
    });
    try {
        return await body(stopped);
    } finally {
        await stopped.$disconnect().catch(() => {});
    }
}

/**
 * How many statements of this database are waiting, right now, for a lock
 * that another connection holds. A test that makes two requests collide on
 * purpose holds the lock, waits until both are counted here, and lets go.
 */
export async function waitingForALock(client: QueryRunner): Promise<number> {
    // Inside a transaction PostgreSQL goes on showing the connections of the first
    // look: one that was opened later would never be counted.
    await client.$queryRawUnsafe("SELECT pg_stat_clear_snapshot()::text");
    const [row] = await client.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    return row.n;
}

type ConnectionLimits = Pick<NonNullable<Parameters<typeof createPrismaClient>[0]>, "statementTimeoutMs" | "lockTimeoutMs" | "connections">;

export type TestDatabase = {
    /** The name of the database, as the connection string says it. */
    name: string;
    /** The test's own hands: setup and inspection. */
    raw: PrismaClient;
    /** What `prisma migrate deploy` said, and the comparison of the result with schema.prisma. */
    migrate: CliResult;
    drift: CliResult;
    /** One more connection pool on the same database: a second instance of the app, with the limits that are named. */
    connect(settings?: ConnectionLimits): PrismaClient;
    /**
     * Runs `body` in a transaction on a connection of its own. What `body`
     * locks there - a table, a row, a row it has inserted - stays locked for
     * every other connection until `body` is done (25 s at most).
     */
    inTransaction<T>(body: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
    /** An address in the test mail domain that only the calling file uses. */
    address(label: string): string;
    /** A Prisma filter for exactly those addresses. */
    addresses: { startsWith: string; endsWith: string };
    /** A new user with such an address. `label` says in the address which test made it, and may repeat. */
    newUser(label: string): Promise<{ id: string; email: string }>;
    /** A title written straight into the shared catalogue. The calling file removes it: the next file is refused a database with a catalogue. */
    newTitle(tmdbId: number, mediaType: "movie" | "tv", title: string): Promise<{ id: string }>;
    /** Deletes the users with those addresses - and with them (ON DELETE CASCADE) everything that belongs to them. */
    removeUsers(): Promise<unknown>;
    /** Closes every connection opened here. */
    close(): Promise<void>;
};

/**
 * `file`: a short name of the calling test file (lower-case letters and "-").
 * It starts every address the file makes, so that a file removes its own
 * users and nobody else's.
 */
export async function openTestDatabase(file: string): Promise<TestDatabase> {
    if (!/^[a-z-]+$/.test(file)) throw new Error("the name of a test file: lower-case letters and \"-\"");

    // 1. The connection string - before any connection exists.
    const url = checkTestDatabaseUrl(TEST_URL, process.env, workingConnectionStrings());
    if (!url.ok) throw testDatabaseRefusal(url.reasons);
    const name = url.target.database;

    // 2. The database behind it - read-only, before anything is changed.
    const raw = createPrismaClient({ url: TEST_URL, log: [] });
    const clients = [raw];
    let migrate: CliResult, drift: CliResult;
    try {
        const before = await checkConnectedTestDatabase(raw, name);
        if (before.length > 0) throw testDatabaseRefusal(before);

        // 3. Pending migrations only. `migrate deploy` never resets anything.
        migrate = prismaCli(["migrate", "deploy"]);
        if (migrate.status !== 0) throw new Error(`prisma migrate deploy failed on the test database:\n${migrate.output}`);
        // A test proves something about the app only on the tables the app
        // really has: what the migrations built must be what schema.prisma says.
        drift = prismaCli(["migrate", "diff", "--from-url", TEST_URL, "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"]);
        if (drift.status !== 0) throw new Error(`the test database is not what prisma/schema.prisma describes:\n${drift.output}`);

        // 4. Now that the tables exist: still nothing foreign in them?
        const after = await checkConnectedTestDatabase(raw, name);
        if (after.length > 0) throw testDatabaseRefusal(after);
    } catch (refusal) {
        await raw.$disconnect();
        throw refusal;
    }

    appDatabase.client = raw;

    const start = `${file}-${Math.random().toString(36).slice(2, 10)}.`;
    const addresses = { startsWith: start, endsWith: `@${TEST_USER_EMAIL_DOMAIN}` };
    const address = (label: string) => `${start}${label}@${TEST_USER_EMAIL_DOMAIN}`;
    const connect = (settings: ConnectionLimits = {}) => {
        const client = createPrismaClient({ url: TEST_URL, log: [], ...settings });
        clients.push(client);
        return client;
    };
    let holder: PrismaClient | undefined;
    let users = 0;

    return {
        name,
        raw,
        migrate,
        drift,
        connect,
        inTransaction: (body) => (holder ??= connect()).$transaction(body, { timeout: 25_000, maxWait: 10_000 }),
        address,
        addresses,
        newUser(label) {
            const email = address(`${label}-${++users}`);
            return raw.user.create({ data: { email, emailNormalized: email, emailVerified: new Date() }, select: { id: true, email: true } });
        },
        newTitle: (tmdbId, mediaType, title) => raw.mediaItem.create({ data: { tmdbId, mediaType, title }, select: { id: true } }),
        removeUsers: () => raw.user.deleteMany({ where: { email: addresses } }),
        async close() {
            for (const client of clients) await client.$disconnect().catch(() => {});
        },
    };
}
