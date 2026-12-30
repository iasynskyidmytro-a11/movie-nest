import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

/**
 * The list of /franchises against a REAL PostgreSQL: one statement of raw SQL
 * decides which franchises are shown, in what order, and how much of each a
 * person owns. It joins the shared catalogue with the library and the poster
 * choices of one person, so a lost condition shows another person's numbers -
 * and nobody sees it while one person uses the site.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file leaves in
 * it: nothing - its franchises, titles and users are removed in `afterAll`.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);

import { listFranchisesForSidebar } from "@/lib/franchises-service";

vi.setConfig({ testTimeout: 30_000 });

// Ids against the order of the list, so that an order by id would show.
const BETA = 9000201, DELTA = 9000202, GAMMA = 9000203, EPSILON = 9000204, ALPHA = 9000205;
const ONE_RELEASED = 9000206, GONE_FROM_TMDB = 9000207, HIDDEN = 9000208, ONE_VISIBLE = 9000209;
const FRANCHISES = [BETA, DELTA, GAMMA, EPSILON, ALPHA, ONE_RELEASED, GONE_FROM_TMDB, HIDDEN, ONE_VISIBLE];

const ALPHA_1 = 87201, ALPHA_2 = 87202, ALPHA_3 = 87203, ALPHA_ANNOUNCED = 87204;
const BETA_1 = 87211, BETA_2 = 87212;
const GAMMA_ADULT = 87223, GAMMA_DELETED = 87224, SAME_NUMBER_AS_A_SERIES = 87222, LONELY_ADULT = 87282;
const TITLES = [ALPHA_1, ALPHA_2, ALPHA_3, ALPHA_ANNOUNCED, BETA_1, BETA_2, GAMMA_ADULT, GAMMA_DELETED, SAME_NUMBER_AS_A_SERIES, LONELY_ADULT];

const NEXT_YEAR = new Date(Date.now() + 400 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

const part = (tmdbId: number | null, releaseDate: string | null) => ({ tmdbId, title: `Part ${tmdbId}`, releaseDate, posterPath: null, voteAverage: 7 });

function franchise(id: number, name: string, partsJson: Prisma.InputJsonValue, more: Partial<Prisma.MovieCollectionCreateManyInput> = {}): Prisma.MovieCollectionCreateManyInput {
    return { id, name, partsJson, posterPath: `/${id}.jpg`, weightedRating: 10, totalVoteCount: 1_000_000, ...more };
}

describe("the list of franchises on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;

    const removeCatalogue = async () => {
        await db.raw.movieCollection.deleteMany({ where: { id: { in: FRANCHISES } } });   // poster choices go with their franchise
        await db.raw.mediaItem.deleteMany({ where: { tmdbId: { in: TITLES } } });          // library rows go with their title
    };

    const has = (who: { id: string }, title: { id: string }, inWishList = false) =>
        db.raw.userMedia.create({ data: { userId: who.id, mediaItemId: title.id, inWishList } });

    const posterOf = (who: { id: string }, collectionId: number, posterPathOverride: string) =>
        db.raw.userMovieCollection.create({ data: { userId: who.id, collectionId, posterPathOverride } });

    beforeAll(async () => {
        db = await openTestDatabase("franchises");
        await removeCatalogue();
        await db.raw.movieCollection.createMany({
            data: [
                // Rated lower than Beta and voted on far more: fame and rating together put it first.
                franchise(ALPHA, "Alpha Collection", [part(ALPHA_1, "2001-01-01"), part(ALPHA_2, "2005-05-05"), part(ALPHA_3, "2010-10-10"), part(ALPHA_ANNOUNCED, NEXT_YEAR)], { weightedRating: 8, totalVoteCount: 9999 }),
                franchise(BETA, "Beta Collection", [part(BETA_1, "1999-01-01"), part(BETA_2, "2002-02-02")], { weightedRating: 9, totalVoteCount: 99 }),
                // Two later parts are hidden by their titles, so they are neither counted nor the newest.
                franchise(GAMMA, "Gamma Collection", [part(87221, "1980-01-01"), part(SAME_NUMBER_AS_A_SERIES, "1985-01-01"), part(GAMMA_ADULT, "1990-01-01"), part(GAMMA_DELETED, "1995-01-01")], { weightedRating: 5.5, totalVoteCount: null }),
                // Not rated. Delta's list also holds parts that cannot be counted.
                franchise(EPSILON, "Epsilon Collection", [part(87241, "1990-01-01"), part(87242, "1991-01-01")], { weightedRating: null }),
                franchise(DELTA, "Delta Collection", [part(87231, "1970-01-01"), part(87232, "1971-12-31"), part(87233, null), part(87234, ""), part(87235, "2011"), part(null, "2012-01-01")], { weightedRating: null, posterPath: null }),
                // Never shown.
                franchise(ONE_RELEASED, "One film so far", [part(87251, "2020-01-01"), part(87252, NEXT_YEAR)]),
                franchise(GONE_FROM_TMDB, "Gone from TMDb", [part(87261, "2000-01-01"), part(87262, "2001-01-01")], { tmdbDeletedAt: new Date() }),
                franchise(HIDDEN, "A compilation", [part(87271, "2000-01-01"), part(87272, "2001-01-01")], { hiddenReason: "compilation" }),
                franchise(ONE_VISIBLE, "Two films, one adult", [part(87281, "2000-01-01"), part(LONELY_ADULT, "2001-01-01")]),
            ],
        });
        await db.raw.mediaItem.createMany({
            data: [
                { tmdbId: GAMMA_ADULT,             mediaType: "movie", title: "Adult",   adult: true },
                { tmdbId: GAMMA_DELETED,           mediaType: "movie", title: "Deleted", tmdbDeletedAt: new Date() },
                { tmdbId: SAME_NUMBER_AS_A_SERIES, mediaType: "tv",    title: "An adult series with the number of a part", adult: true },
                { tmdbId: LONELY_ADULT,            mediaType: "movie", title: "Adult",   adult: true },
            ],
        });
    }, 180_000);

    afterAll(async () => {
        if (db) {
            await removeCatalogue().catch(() => {});
            await db.removeUsers().catch(() => {});
            await db.close();
        }
    });

    it("a person without a library: the franchises with two released films or more, by fame and rating, the unrated ones last by id - nothing owned, the shared posters", async () => {
        const newcomer = await db.newUser("newcomer");

        const list = await listFranchisesForSidebar(newcomer.id);

        const nothing = { ownedNestCount: 0, ownedPercent: 0 };
        expect(list).toMatchObject({
            nextCursor: null,
            items: [
                { collectionId: ALPHA,   name: "Alpha Collection",   posterPath: `/${ALPHA}.jpg`,   weightedRating: 8,    totalParts: 3, newestReleaseDate: "2010-10-10", ...nothing },
                { collectionId: BETA,    name: "Beta Collection",    posterPath: `/${BETA}.jpg`,    weightedRating: 9,    totalParts: 2, newestReleaseDate: "2002-02-02", ...nothing },
                { collectionId: GAMMA,   name: "Gamma Collection",   posterPath: `/${GAMMA}.jpg`,   weightedRating: 5.5,  totalParts: 2, newestReleaseDate: "1985-01-01", ...nothing },
                { collectionId: DELTA,   name: "Delta Collection",   posterPath: null,              weightedRating: null, totalParts: 2, newestReleaseDate: "1971-12-31", ...nothing },
                { collectionId: EPSILON, name: "Epsilon Collection", posterPath: `/${EPSILON}.jpg`, weightedRating: null, totalParts: 2, newestReleaseDate: "1991-01-01", ...nothing },
            ],
        });
    });

    it("two people with films of the same franchises: each gets their own count and their own poster", async () => {
        const ann = await db.newUser("ann");
        const bob = await db.newUser("bob");
        const film = (tmdbId: number) => db.newTitle(tmdbId, "movie", `Film ${tmdbId}`);
        const [alpha1, alpha2, alpha3, announced, beta1, beta2] = [await film(ALPHA_1), await film(ALPHA_2), await film(ALPHA_3), await film(ALPHA_ANNOUNCED), await film(BETA_1), await film(BETA_2)];
        const series = await db.newTitle(ALPHA_3, "tv", "A series with the number of the third film");
        // Ann: two films of Alpha. Not counted: the series, a film that is not out yet, a film in Planned.
        for (const title of [alpha1, alpha2, series, announced]) await has(ann, title);
        await has(ann, beta1, true);
        await posterOf(ann, ALPHA, "/chosen-by-ann.jpg");
        // Bob: the third film of Alpha, and the whole of Beta.
        for (const title of [alpha3, beta1, beta2]) await has(bob, title);
        await posterOf(bob, BETA, "/chosen-by-bob.jpg");

        const owned = async (who: { id: string }) => (await listFranchisesForSidebar(who.id)).items
            .filter(({ collectionId }) => collectionId === ALPHA || collectionId === BETA)
            .map(({ collectionId, ownedNestCount, ownedPercent, posterPath }) => ({ collectionId, ownedNestCount, ownedPercent, posterPath }));

        expect(await owned(ann)).toEqual([
            { collectionId: ALPHA, ownedNestCount: 2, ownedPercent: 2 / 3, posterPath: "/chosen-by-ann.jpg" },
            { collectionId: BETA,  ownedNestCount: 0, ownedPercent: 0,     posterPath: `/${BETA}.jpg` },
        ]);
        expect(await owned(bob)).toEqual([
            { collectionId: ALPHA, ownedNestCount: 1, ownedPercent: 1 / 3, posterPath: `/${ALPHA}.jpg` },
            { collectionId: BETA,  ownedNestCount: 2, ownedPercent: 1,     posterPath: "/chosen-by-bob.jpg" },
        ]);
    });

    it("a part that is marked as adult counts neither for the franchise nor for its owner, and does again when the mark is gone", async () => {
        const cat = await db.newUser("cat");
        const mark = (adult: boolean) => db.raw.mediaItem.update({ where: { tmdbId_mediaType: { tmdbId: LONELY_ADULT, mediaType: "movie" } }, data: { adult } });
        const theirs = async () => (await listFranchisesForSidebar(cat.id)).items.find(({ collectionId }) => collectionId === ONE_VISIBLE);
        const { id } = await db.raw.mediaItem.findUniqueOrThrow({ where: { tmdbId_mediaType: { tmdbId: LONELY_ADULT, mediaType: "movie" } }, select: { id: true } });
        await has(cat, { id });

        expect(await theirs()).toBeUndefined();

        await mark(false);
        expect(await theirs()).toMatchObject({ totalParts: 2, ownedNestCount: 1, newestReleaseDate: "2001-01-01" });
        await mark(true);
        expect(await theirs()).toBeUndefined();
    });
});
