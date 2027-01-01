import { describe, it, expect, vi, beforeAll, afterAll, afterEach, type MockInstance } from "vitest";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";
import { startBrowserRequests, signIn, send, answer, at } from "../helpers/signed-in-request";

/**
 * A session that has ended, at the routes of the library - against a REAL
 * PostgreSQL and with nothing of the sign-in replaced.
 *
 * Almost every route learns who is asking from NextAuth's
 * `getServerSession(authOptions)`, and the tests of those routes replace it.
 * Here it runs: NextAuth decodes the cookie, the `session` callback of
 * `lib/auth.ts` asks the session registry, and the route answers what it
 * answers. The question each test puts: a browser still holds its cookie
 * after its session ended on the server - does that cookie read or change
 * anything?
 *
 * (The registry itself, and the three routes that manage sessions - they read
 * it without `getServerSession` - are in `user-sessions-postgres.test.ts`.)
 *
 * Real here: the database, the route handlers, NextAuth, the session
 * registry. TMDb is never needed - the two titles are written straight into
 * the catalogue - and the stand-in for `fetch` refuses every address.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file leaves in
 * it: nothing - its two titles and its users go in `afterAll`.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
// Loaded only because the sign-in code imports the request limiter; no limit is asked here.
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => ({ trust: "none" }),
}));

import { cleanupExpiredSessionsIfDue, SESSION_IDLE_MS } from "@/lib/auth/sessions";
import * as library from "@/app/api/movies/route";
import * as oneTitle from "@/app/api/movies/[id]/route";
import { DELETE as signOutEverywhere } from "@/app/api/account/sessions/route";
import { DELETE as endSession } from "@/app/api/account/sessions/[id]/route";

vi.setConfig({ testTimeout: 30_000 });

const OWNED_ID = 87201, NEW_ID = 87202;
const OWNED = `tmdb-movie-${OWNED_ID}`;      // in the library of every person of this file
const NOT_YET = `tmdb-movie-${NEW_ID}`;      // in the catalogue only
const MIN = 60 * 1000;

const REFUSED = { status: 401, body: { error: "Not authenticated" } };
const ALL_REFUSED = { read: REFUSED, add: REFUSED, change: REFUSED, remove: REFUSED };
// For `toMatchObject`: a library of exactly one title.
const LET_IN = { status: 200, body: [{ id: OWNED }] };

describe("a session that has ended, at the library routes, on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;
    let stopBrowserRequests: () => void;
    let errors: MockInstance<typeof console.error>;
    let owned: { id: string };
    const outside = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
        throw new Error(`a test tried to reach ${new URL(String(input)).hostname}`);
    });

    const removeCatalogue = () => db.raw.mediaItem.deleteMany({ where: { tmdbId: { in: [OWNED_ID, NEW_ID] } } });   // library rows go with their title

    /** A person with one title in Nest, signed in on that many browsers; each browser holds its cookie. */
    async function aPerson(label: string, signedInOn = 1) {
        const user = await db.newUser(label);
        await db.raw.userMedia.create({ data: { userId: user.id, mediaItemId: owned.id } });
        const browsers: Array<{ id: string; cookie: string }> = [];
        for (let i = 0; i < signedInOn; i++) browsers.push(await signIn(user));
        return { ...user, browsers };
    }

    // What a browser can ask of the library with its cookie: read it, add to it, move a title to Planned, delete it.
    const read   = (cookie: string) => answer(send("GET", "/api/movies?summary=1", cookie, library.GET));
    const add    = (cookie: string) => answer(send("POST", "/api/movies", cookie, library.POST, { id: NOT_YET }));
    const change = (cookie: string) => answer(send("PATCH", `/api/movies/${OWNED}`, cookie, (request) => oneTitle.PATCH(request, at(OWNED)), { inWishList: true }));
    const remove = (cookie: string) => answer(send("DELETE", `/api/movies/${OWNED}`, cookie, (request) => oneTitle.DELETE(request, at(OWNED))));
    const everything = async (cookie: string) => ({ read: await read(cookie), add: await add(cookie), change: await change(cookie), remove: await remove(cookie) });

    // What the database holds of a person: the library with every column, and how many sessions.
    const libraryOf = (who: { id: string }) => db.raw.userMedia.findMany({ where: { userId: who.id }, orderBy: { id: "asc" } });
    const sessionsOf = (who: { id: string }) => db.raw.userSession.count({ where: { userId: who.id } });

    beforeAll(async () => {
        db = await openTestDatabase("session-revocation");
        await removeCatalogue();
        owned = await db.newTitle(OWNED_ID, "movie", "In The Library");
        await db.newTitle(NEW_ID, "movie", "Not In The Library Yet");
        stopBrowserRequests = startBrowserRequests();
        vi.stubGlobal("fetch", outside);
        errors = vi.spyOn(console, "error").mockImplementation(() => {});
    }, 180_000);

    afterEach(() => {
        errors.mockClear();
    });

    afterAll(async () => {
        vi.unstubAllGlobals();
        errors?.mockRestore();
        stopBrowserRequests?.();
        if (db) {
            await removeCatalogue().catch(() => {});
            await db.removeUsers().catch(() => {});
            await db.close();
        }
    });

    it("one session is ended from another browser of the same person: its cookie reads and changes nothing from the next request on - the browser that ended it goes on as before", async () => {
        const ann = await aPerson("one-ended", 2);
        const [laptop, phone] = ann.browsers;
        expect(await read(phone.cookie)).toMatchObject(LET_IN);
        const before = await libraryOf(ann);

        const ended = await answer(send("DELETE", `/api/account/sessions/${phone.id}`, laptop.cookie, (request) => endSession(request, at(phone.id))));

        expect(ended.status).toBe(200);
        expect(await everything(phone.cookie)).toEqual(ALL_REFUSED);
        expect(await libraryOf(ann)).toEqual(before);
        // The very same requests from the browser that is still signed in: each is carried out.
        expect(await everything(laptop.cookie)).toMatchObject({
            read:   LET_IN,
            add:    { status: 200, body: { id: NOT_YET, created: true } },
            change: { status: 200, body: { id: OWNED, inWishList: true } },
            remove: { status: 200, body: { ok: true } },
        });
        expect(await read(laptop.cookie)).toMatchObject({ status: 200, body: [{ id: NOT_YET }] });
        expect(errors).not.toHaveBeenCalled();
        expect(outside).not.toHaveBeenCalled();
    });

    it("'sign out from all devices': every cookie of that person is refused, the one that asked for it included - another person stays signed in", async () => {
        const ann = await aPerson("all-ended", 2);
        const bob = await aPerson("all-ended-somebody-else");
        const [laptop, phone] = ann.browsers;
        for (const browser of ann.browsers) expect(await read(browser.cookie)).toMatchObject(LET_IN);
        const before = await libraryOf(ann);

        const ended = await answer(send("DELETE", "/api/account/sessions", phone.cookie, signOutEverywhere));

        expect(ended).toEqual({ status: 200, body: { ok: true } });
        expect(await everything(laptop.cookie)).toEqual(ALL_REFUSED);
        expect(await everything(phone.cookie)).toEqual(ALL_REFUSED);
        expect(await libraryOf(ann)).toEqual(before);
        expect(await read(bob.browsers[0].cookie)).toMatchObject(LET_IN);
        expect(errors).not.toHaveBeenCalled();
    });

    it("a session past its 30 days, or 14 days without activity, is refused while its row is still in the table - a minute before either end it is still let in", async () => {
        // Housekeeping deletes such rows, at most once an hour: after this call it is not due again while the test runs.
        await cleanupExpiredSessionsIfDue();
        const ann = await aPerson("by-time", 4);
        const [nearlyExpired, nearlyIdle, expired, idle] = ann.browsers;
        for (const browser of ann.browsers) expect(await read(browser.cookie)).toMatchObject(LET_IN);
        const now = Date.now();
        const setTimes = (browser: { id: string }, data: { expiresAt?: Date; lastActiveAt?: Date }) =>
            db.raw.userSession.update({ where: { id: browser.id }, data });
        await setTimes(nearlyExpired, { expiresAt: new Date(now + MIN) });
        await setTimes(nearlyIdle,    { lastActiveAt: new Date(now - SESSION_IDLE_MS + MIN) });
        await setTimes(expired,       { expiresAt: new Date(now - MIN) });
        await setTimes(idle,          { lastActiveAt: new Date(now - SESSION_IDLE_MS - MIN) });
        const before = await libraryOf(ann);

        expect(await read(nearlyExpired.cookie)).toMatchObject(LET_IN);
        expect(await read(nearlyIdle.cookie)).toMatchObject(LET_IN);
        expect(await everything(expired.cookie)).toEqual(ALL_REFUSED);
        expect(await everything(idle.cookie)).toEqual(ALL_REFUSED);

        expect(await libraryOf(ann)).toEqual(before);
        // Refused for their times: both rows were there to be read.
        expect(await sessionsOf(ann)).toBe(4);
        expect(errors).not.toHaveBeenCalled();
    });

    it("the registry does not answer: the request is refused like one without a session and nothing is read or written - no session ends by it, and the same cookie is let in again once the registry answers", async () => {
        const ann = await aPerson("no-answer");
        const [browser] = ann.browsers;
        expect(await read(browser.cookie)).toMatchObject(LET_IN);
        const before = await libraryOf(ann);

        // Every statement on "UserSession" waits while the lock is held; the tables of the library answer as always.
        const during = await db.inTransaction(async (lock) => {
            await lock.$executeRawUnsafe(`LOCK TABLE "UserSession" IN ACCESS EXCLUSIVE MODE`);
            const [reading, changing] = await Promise.all([read(browser.cookie), change(browser.cookie)]);
            return { reading, changing };
        });

        expect(during).toEqual({ reading: REFUSED, changing: REFUSED });
        // Refused because the registry gave no answer in time - it never said that the session had ended.
        const reported = errors.mock.calls.map(([line]) => String(line));
        expect(reported).toHaveLength(2);
        for (const line of reported) expect(line).toMatch(/could not check a session - access refused: .*timed out/);
        expect(await libraryOf(ann)).toEqual(before);
        expect(await sessionsOf(ann)).toBe(1);
        expect(await read(browser.cookie)).toMatchObject(LET_IN);
        expect((await change(browser.cookie)).status).toBe(200);
    });
});
