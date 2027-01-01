import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { appDatabase, openTestDatabase, type TestDatabase } from "../helpers/test-database";
import { startBrowserRequests, signIn, send, answer } from "../helpers/signed-in-request";

/**
 * The list of /nest and /wishlist, read from a REAL PostgreSQL.
 *
 * It is read in parts of 1,000. So what one query gives by itself has to be shown:
 * every title once and in its order, and a list that is of one moment although the
 * library is changed between two parts.
 *
 * Then the move of many titles, by the ids of that list, as the page sends them.
 *
 * What this file leaves in the database: nothing - its titles go after every test,
 * its users in `afterAll`.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
// Loaded only because the sign-in code imports the request limiter; no limit is asked here.
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => ({ trust: "none" }),
}));

import { POST as moveTitles } from "@/app/api/movies/move/bulk/route";
import { attachFranchiseReleasedCounts, formatUserMediaSlim, userMediaSlimSelect } from "@/lib/format-user-media";
import { readLibraryList } from "@/lib/library-list";

vi.setConfig({ testTimeout: 30_000 });

const FIRST_ID = 8_000_000;
const FRANCHISE_ID = 8_100_000;
const NEST = { inWishList: false }, PLANNED = { inWishList: true };

describe("the list of /nest and /wishlist on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;
    let stopBrowserRequests: () => void;
    /** The number of rows of each part that was read, and what happens after a part. */
    let parts: number[];
    let afterPart: (part: number) => Promise<unknown>;

    type Person = { id: string; cookie: string };
    async function signedIn(label: string): Promise<Person> {
        const user = await db.newUser(label);
        return { id: user.id, cookie: (await signIn(user)).cookie };
    }

    const ours = { tmdbId: { gte: FIRST_ID, lt: FIRST_ID + 100_000 } };
    async function removeCatalogue() {
        await db.raw.mediaItem.deleteMany({ where: ours });   // library rows go with their title
        await db.raw.movieCollection.deleteMany({ where: { id: FRANCHISE_ID } });
    }

    const libraryId = (n: number) => `tmdb-${n % 3 === 0 ? "tv" : "movie"}-${FIRST_ID + n}`;
    /** Titles 0 to `count` - 1 of the catalogue: every third is a series, drama and comedy take turns. */
    const addTitles = (count: number, title: (n: number) => Partial<Prisma.MediaItemCreateManyInput> = () => ({})) => db.raw.mediaItem.createMany({
        data: Array.from({ length: count }, (_, n) => ({
            id:        `library-list-${n}`,
            tmdbId:    FIRST_ID + n,
            mediaType: n % 3 === 0 ? "tv" : "movie",
            title:     `Title ${n}`,
            genre:     n % 2 === 0 ? "Drama" : "Comedy",
            ...title(n),
        })),
    });
    /** Puts these titles into a library. Title 0 is the last one added, each next one was added a second earlier. */
    const addToLibrary = (who: { id: string }, numbers: number[], row: (n: number) => Partial<Prisma.UserMediaCreateManyInput> = () => ({})) => db.raw.userMedia.createMany({
        data: numbers.map((n) => ({ userId: who.id, mediaItemId: `library-list-${n}`, createdAt: new Date(Date.UTC(2026, 0, 1) - n * 1000), ...row(n) })),
    });
    const numbers = (count: number) => Array.from({ length: count }, (_, n) => n);

    const idsOf = async (who: { id: string }, list: { inWishList: boolean }) => (await readLibraryList(who.id, list)).map(({ id }) => id);
    const moveMany = (who: Person, fromWishList: boolean, ids: string[]) =>
        answer(send("POST", "/api/movies/move/bulk", who.cookie, moveTitles, { fromWishList, ids }));

    beforeAll(async () => {
        db = await openTestDatabase("library-list");
        await removeCatalogue();
        stopBrowserRequests = startBrowserRequests();
        appDatabase.client = db.raw.$extends({
            query: {
                userMedia: {
                    async findMany({ args, query }) {
                        const rows = await query(args);
                        parts.push(rows.length);
                        await afterPart(parts.length);
                        return rows;
                    },
                },
            },
        });
    }, 180_000);

    beforeEach(() => {
        parts = [];
        afterPart = async () => {};
    });

    afterEach(removeCatalogue);

    afterAll(async () => {
        stopBrowserRequests?.();
        if (db) {
            await removeCatalogue().catch(() => {});
            await db.removeUsers().catch(() => {});
            await db.close();
        }
    });

    it("is, read in parts, the list that one query gives: each title once, in the same order and with the same content", async () => {
        const [ann, bob] = [await db.newUser("ann"), await db.newUser("bob")];
        await db.raw.movieCollection.create({
            data: {
                id: FRANCHISE_ID, name: "A franchise",
                partsJson: [1, 2].map((n) => ({ tmdbId: FIRST_ID + n, title: `Title ${n}`, releaseDate: "2001-05-04", posterPath: null, voteAverage: 7 })),
            },
        });
        await addTitles(2600, (n) => ({
            adult: n % 50 === 7,
            ...(n === 1 || n === 2300 ? { collectionJson: { id: FRANCHISE_ID, name: "A franchise" } } : {}),
        }));
        // An import writes many rows at one moment. Those around both borders have one time, and only the id orders them.
        const together = (n: number) => (n > 800 && n < 1300) || (n > 1900 && n < 2200);
        await addToLibrary(ann, numbers(2600), (n) => ({
            inWishList:  n % 100 === 3,
            inWatchList: n % 2 === 0,
            ...(together(n) ? { createdAt: new Date(Date.UTC(2026, 0, 1) - (n < 1300 ? 1000 : 2000) * 1000) } : {}),
        }));
        await addToLibrary(bob, numbers(300));

        const list = await readLibraryList(ann.id, NEST);

        expect(parts).toEqual([1000, 1000, 522]);
        const whole = await db.raw.userMedia.findMany({
            where:   { userId: ann.id, inWishList: false, mediaItem: { adult: false } },
            select:  userMediaSlimSelect,
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        expect(list).toEqual(await attachFranchiseReleasedCounts(whole.map(formatUserMediaSlim)));
        expect(new Set(list.map(({ id }) => id)).size).toBe(2522);
        expect(list.flatMap(({ collectionJson }) => (collectionJson ? [collectionJson.releasedPartsCount] : []))).toEqual([2, 2]);
        expect((await idsOf(ann, PLANNED)).sort()).toEqual(numbers(2600).filter((n) => n % 100 === 3).map(libraryId).sort());
    });

    it("has no title too many or too few when it ends at the border of a part", async () => {
        const ann = await db.newUser("borders");
        await addTitles(2001);
        await addToLibrary(ann, numbers(2001));

        for (const [count, read] of [[2001, [1000, 1000, 1]], [2000, [1000, 1000, 0]], [1001, [1000, 1]], [1000, [1000, 0]], [999, [999]], [0, [0]]] as const) {
            await db.raw.userMedia.deleteMany({ where: { userId: ann.id, mediaItem: { tmdbId: { gte: FIRST_ID + count } } } });
            parts = [];
            expect(await idsOf(ann, NEST)).toEqual(numbers(count).map(libraryId));
            expect(parts).toEqual(read);
        }
    });

    it("is of one moment, whatever is moved, deleted or added between two parts", async () => {
        const ann = await signedIn("one-moment");
        await addTitles(2502);
        await addToLibrary(ann, numbers(2500));
        await addToLibrary(ann, [2500], () => PLANNED);
        // On both sides of the border, the last row of the first part among them: the next one goes on after it.
        const moved = numbers(2500).filter((n) => n % 2 === 1);
        const deleted = [998, 1000];
        afterPart = async (part) => {
            if (part !== 1) return;
            expect(await moveMany(ann, false, moved.map(libraryId))).toMatchObject({ status: 200, body: { moved: 1250 } });
            expect(await moveMany(ann, true, [libraryId(2500)])).toMatchObject({ status: 200, body: { moved: 1 } });
            await db.raw.userMedia.deleteMany({ where: { userId: ann.id, mediaItemId: { in: deleted.map((n) => `library-list-${n}`) } } });
            await addToLibrary(ann, [2501]);
        };

        expect(await idsOf(ann, NEST)).toEqual(numbers(2500).map(libraryId));

        // The page asks for itself again after a change, and gets all of it.
        afterPart = async () => {};
        const left = numbers(2500).filter((n) => n % 2 === 0 && !deleted.includes(n));
        expect(await idsOf(ann, NEST)).toEqual([...left, 2500, 2501].map(libraryId));
        expect(await idsOf(ann, PLANNED)).toEqual(moved.map(libraryId));
    });

    it("gives a bulk move every id it needs: all the titles go to Planned and back, and then only those of a filter", async () => {
        const [ann, bob] = [await signedIn("move-all"), await db.newUser("move-all-bob")];
        await addTitles(2500);
        await addToLibrary(ann, numbers(2500));
        await addToLibrary(bob, numbers(2500));
        const all = numbers(2500).map(libraryId);

        const nest = await idsOf(ann, NEST);
        expect(await moveMany(ann, false, nest)).toMatchObject({ status: 200, body: { moved: 2500 } });
        expect([await idsOf(ann, NEST), await idsOf(ann, PLANNED)]).toEqual([[], all]);

        expect(await moveMany(ann, true, await idsOf(ann, PLANNED))).toMatchObject({ status: 200, body: { moved: 2500 } });
        expect([await idsOf(ann, NEST), await idsOf(ann, PLANNED)]).toEqual([all, []]);

        // As the page filters: series that are comedies, of the whole list and not of its first part.
        const found = (await readLibraryList(ann.id, NEST)).filter(({ type, genre }) => type === "series" && genre === "Comedy").map(({ id }) => id);
        const chosen = numbers(2500).filter((n) => n % 3 === 0 && n % 2 === 1);
        expect(found).toEqual(chosen.map(libraryId));
        expect(await moveMany(ann, false, found)).toMatchObject({ status: 200, body: { moved: chosen.length } });
        expect(await idsOf(ann, PLANNED)).toEqual(found);
        expect(await idsOf(ann, NEST)).toEqual(all.filter((id) => !found.includes(id)));

        expect([await idsOf(bob, NEST), await idsOf(bob, PLANNED)]).toEqual([all, []]);
    });
});
