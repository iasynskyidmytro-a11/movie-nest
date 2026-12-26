import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";
import { startBrowserRequests, signIn, send } from "../helpers/signed-in-request";

/**
 * Deleting an account against a REAL PostgreSQL: the confirmation route
 * deletes one row, and the database deletes everything that belongs to it
 * (ON DELETE CASCADE) - the library, the Google link, every session, the
 * franchise poster the person chose. A pretend database cannot show a
 * cascade, nor what a second confirmation finds once the rows are gone.
 *
 * Real here: the database, the route handler, the emailed token, NextAuth
 * and the session registry. Replaced: the sending of the notice "your
 * account has been deleted" - no mail leaves this computer.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file leaves in
 * it: nothing - two titles and one franchise of the shared catalogue are made
 * in `beforeAll` and removed in `afterAll`, with the users of this file.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
// The one limit asked here is the site's limit on emails, for the notice: counted in memory, far away.
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => ({ trust: "none" }),
    mailDailyLimit:  () => 1000,
}));
vi.mock("@/lib/mailer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/mailer")>()),
    sendEmail: vi.fn(),
}));

import { POST as confirmDeletion } from "@/app/api/account/delete/route";
import { buildDeleteToken } from "@/lib/auth/delete-token";
import { sendEmail } from "@/lib/mailer";

vi.setConfig({ testTimeout: 30_000 });

const TITLE_ID = 87108;          // a film and a series share this TMDb number
const FRANCHISE_ID = 9000100;

// What an account of this file owns, by table - and what is left of it afterwards.
const EVERYTHING = { Account: 1, UserMedia: 2, UserMovieCollection: 1, UserSession: 2 };
const NOTHING    = { Account: 0, UserMedia: 0, UserMovieCollection: 0, UserSession: 0 };
const DELETED    = { status: 200, body: { success: true }, cookiesRemoved: ["next-auth.session-token"] };

describe("account deletion on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;
    let stopBrowserRequests: () => void;
    let titles: Array<{ id: string }> = [];

    const removeCatalogue = async () => {
        await db.raw.mediaItem.deleteMany({ where: { tmdbId: TITLE_ID } });
        await db.raw.movieCollection.deleteMany({ where: { id: FRANCHISE_ID } });
    };

    /**
     * How many rows each table that points at a user holds for this one. The
     * tables are read from the database itself: a table added later shows up
     * here - and fails the tests below until an account of this file owns a
     * row in it - without anybody having to remember this file.
     */
    async function rowsOf(userId: string): Promise<Record<string, number>> {
        const owned = await db.raw.$queryRawUnsafe<Array<{ table: string; column: string }>>(`
            SELECT cl.relname::text AS "table", att.attname::text AS "column"
            FROM pg_constraint con
            JOIN pg_class cl ON cl.oid = con.conrelid
            JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
            WHERE con.contype = 'f' AND con.confrelid = '"User"'::regclass
            ORDER BY 1`);
        const counts: Record<string, number> = {};
        for (const { table, column } of owned) {
            const [row] = await db.raw.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "${column}" = $1`, userId);
            counts[table] = row.n;
        }
        return counts;
    }

    /** An account that owns a row in every such table, signed in on a laptop and on a phone, with the link it was emailed. */
    async function anAccount(label: string) {
        const user = await db.newUser(label);
        await db.raw.account.create({ data: { userId: user.id, type: "oauth", provider: "google", providerAccountId: `google-sub-of-${user.id}` } });
        await db.raw.userMedia.createMany({ data: titles.map((title) => ({ userId: user.id, mediaItemId: title.id })) });
        await db.raw.userMovieCollection.create({ data: { userId: user.id, collectionId: FRANCHISE_ID, posterPathOverride: `/chosen-by-${label}.jpg` } });
        const laptop = (await signIn(user)).cookie;
        const phone  = (await signIn(user)).cookie;
        return { ...user, laptop, phone, emailedToken: buildDeleteToken(user.id, user.email) };
    }
    const exists = async (account: { id: string }) => (await db.raw.user.count({ where: { id: account.id } })) === 1;

    const confirm = async (cookie: string, token: string) => {
        const res = await send("POST", "/api/account/delete", cookie, confirmDeletion, { token });
        return { status: res.status, body: await res.json(), cookiesRemoved: res.headers.getSetCookie().map((instruction) => instruction.split("=")[0]) };
    };

    beforeAll(async () => {
        db = await openTestDatabase("account-deletion");
        stopBrowserRequests = startBrowserRequests();
        await removeCatalogue();
        titles = [await db.newTitle(TITLE_ID, "movie", "Few Options"), await db.newTitle(TITLE_ID, "tv", "Chernobyl")];
        await db.raw.movieCollection.create({ data: { id: FRANCHISE_ID, name: "A franchise", partsJson: [] } });
    }, 180_000);

    beforeEach(() => {
        vi.mocked(sendEmail).mockReset();
    });

    afterAll(async () => {
        stopBrowserRequests?.();
        if (db) {
            await removeCatalogue().catch(() => {});
            await db.removeUsers().catch(() => {});
            await db.close();
        }
    });

    it("the emailed link, confirmed: the account is gone with everything that belongs to it - the shared catalogue and everybody else's rows stay", async () => {
        const leaving = await anAccount("leaving");
        const staying = await anAccount("staying");
        expect(await rowsOf(leaving.id)).toEqual(EVERYTHING);

        const answer = await confirm(leaving.laptop, leaving.emailedToken);

        expect(answer).toEqual(DELETED);
        expect(await exists(leaving)).toBe(false);
        expect(await rowsOf(leaving.id)).toEqual(NOTHING);
        // Shared, so not theirs to take along.
        expect(await db.raw.mediaItem.count({ where: { tmdbId: TITLE_ID } })).toBe(2);
        expect(await db.raw.movieCollection.count({ where: { id: FRANCHISE_ID } })).toBe(1);
        expect(await exists(staying)).toBe(true);
        expect(await rowsOf(staying.id)).toEqual(EVERYTHING);
        // One notice, to the address of the account that was deleted.
        expect(vi.mocked(sendEmail).mock.calls.map(([mail]) => mail.to)).toEqual([leaving.email]);
    });

    it("confirming once more afterwards - in the same browser, or in another one that was signed in: 401, no cookie is touched, no second notice", async () => {
        const leaving = await anAccount("once-more");
        expect(await confirm(leaving.laptop, leaving.emailedToken)).toEqual(DELETED);

        const sameBrowser  = await confirm(leaving.laptop, leaving.emailedToken);
        const otherBrowser = await confirm(leaving.phone, leaving.emailedToken);

        expect(sameBrowser).toEqual({ status: 401, body: { error: "Unauthorized" }, cookiesRemoved: [] });
        expect(otherBrowser).toEqual(sameBrowser);
        expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it("two browsers confirm at the same moment: the account is deleted once - one of them is told so, one notice is sent, nothing is left", async () => {
        const leaving = await anAccount("at-once");

        const answers = await Promise.all([
            confirm(leaving.laptop, leaving.emailedToken),
            confirm(leaving.phone, leaving.emailedToken),
        ]);

        expect(answers.filter((answer) => answer.status === 200)).toEqual([DELETED]);
        expect(await exists(leaving)).toBe(false);
        expect(await rowsOf(leaving.id)).toEqual(NOTHING);
        expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it.todo("two browsers confirm at the same moment: the one that comes second is answered like a confirmation after the deletion (401), not with a 500");

    it("a link that was emailed to another account deletes nothing - neither that account nor the one that is signed in", async () => {
        const owner    = await anAccount("owner");
        const somebody = await anAccount("somebody");

        const answer = await confirm(somebody.laptop, owner.emailedToken);

        expect(answer).toEqual({ status: 400, body: { error: "Confirmation link is for another account" }, cookiesRemoved: [] });
        for (const account of [owner, somebody]) {
            expect(await exists(account)).toBe(true);
            expect(await rowsOf(account.id)).toEqual(EVERYTHING);
        }
        expect(sendEmail).not.toHaveBeenCalled();
    });
});
