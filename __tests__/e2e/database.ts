import fs from "fs";
import { createPrismaClient } from "@/lib/create-prisma-client";
import { checkConnectedTestDatabase, testDatabaseRefusal } from "@/lib/test-database-guard";
import { openTestDatabase } from "../helpers/test-database";
import { SESSION_FILE } from "./addresses";

// The browser tests need a catalogue, and the guard refuses a test database
// that holds one. So they have a database of their own on the same throwaway
// server, made new for every run.
const E2E_DATABASE = "movienest_e2e_test";
const DROP = `DROP DATABASE IF EXISTS "${E2E_DATABASE}" WITH (FORCE)`;

export function e2eDatabaseUrl(): string {
    const address = new URL(process.env.TEST_DATABASE_URL ?? "");
    address.pathname = `/${E2E_DATABASE}`;
    return address.href;
}

/** Nothing is done to a server that the guard refuses. */
export async function createE2eDatabase(): Promise<void> {
    const marked = await openTestDatabase("browser-tests");
    try {
        await marked.raw.$executeRawUnsafe(DROP);
        // A copy of the marked database, which has just been migrated.
        await marked.raw.$executeRawUnsafe(`CREATE DATABASE "${E2E_DATABASE}" TEMPLATE "${marked.name}"`);
    } finally {
        await marked.close();
    }
}

/** The global teardown of Playwright, after a failed test as well: the database and the saved session go. */
export default async function cleanUp(): Promise<void> {
    fs.rmSync(SESSION_FILE, { force: true });
    const url = process.env.TEST_DATABASE_URL ?? "";
    const marked = createPrismaClient({ url, log: [] });
    try {
        const reasons = await checkConnectedTestDatabase(marked, new URL(url).pathname.slice(1));
        if (reasons.length > 0) throw testDatabaseRefusal(reasons);
        await marked.$executeRawUnsafe(DROP);
    } finally {
        await marked.$disconnect();
    }
}
