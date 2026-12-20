import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/create-prisma-client";
import { MAIN_ACCOUNT } from "./addresses";
import { e2eDatabaseUrl } from "./database";

/**
 * The titles, the franchise and the person of the browser tests, all made up.
 *
 * The app of the stand cannot ask TMDb. So whatever an opened page would ask
 * for is here, marked as read today. And no title has a picture: a page then
 * asks for none.
 */

const today = new Date();

type Title = Pick<Prisma.MediaItemCreateManyInput, "tmdbId" | "title" | "tmdbRating" | "tmdbVoteCount"> & Partial<Prisma.MediaItemCreateManyInput>;

const inCatalogue = (title: Title): Prisma.MediaItemCreateManyInput & { id: string } => ({
    id:                     `e2e-${title.tmdbId}`,
    mediaType:              "movie",
    genre:                  "Drama",
    releaseDate:            "2001-05-04",
    year:                   "2001",
    overview:               "Made up for the browser tests.",
    tmdbSyncedAt:           today,
    watchProvidersJson:     { results: {} },
    watchProvidersSyncedAt: today,
    ...title,
});

/**
 * "Voyage 01" to "Voyage 60", the library of the main account: more than two
 * pages of its list in every window of the tests. The number is the place by
 * rating, the order of the list. Every third is a series, and drama and comedy
 * take turns: 20 are films and dramas.
 */
const voyages = Array.from({ length: 60 }, (_, index) => inCatalogue({
    tmdbId:        910_001 + index,
    mediaType:     index % 3 === 2 ? "tv" : "movie",
    title:         `Voyage ${String(index + 1).padStart(2, "0")}`,
    genre:         index % 2 === 0 ? "Drama" : "Comedy",
    tmdbRating:    (90 - index) / 10,
    tmdbVoteCount: 1000,
    revenue:       index % 3 === 2 ? null : BigInt(900 - index) * 1_000_000n,
}));

/** In nobody's library. The best rating puts it at the top of a list, the votes at the top of a search. */
const lighthouse = inCatalogue({ tmdbId: 920_001, title: "Voyage to the Lighthouse", tmdbRating: 9.5, tmdbVoteCount: 9000 });

const HARBOUR = { id: 930_001, name: "Harbour Collection" };
const harbours = ["First", "Second", "Third"].map((which, index) => inCatalogue({
    tmdbId:         930_101 + index,
    title:          `The ${which} Harbour`,
    releaseDate:    `200${index + 1}-05-04`,
    year:           `200${index + 1}`,
    tmdbRating:     8,
    tmdbVoteCount:  2000,
    collectionJson: HARBOUR,
}));

const DIRECTOR = { id: "e2e-director", tmdbPersonId: 940_001, name: "Ada Testwood" };

async function withDatabase<T>(work: (db: PrismaClient) => Promise<T>): Promise<T> {
    const db = createPrismaClient({ url: e2eDatabaseUrl() });
    try {
        return await work(db);
    } finally {
        await db.$disconnect();
    }
}

/** Once, into the empty database of a run. */
export const fillCatalogue = () => withDatabase(async (db) => {
    await db.mediaItem.createMany({ data: [...voyages, lighthouse, ...harbours] });
    await db.movieCollection.create({
        data: {
            ...HARBOUR,
            partsJson: harbours.map(({ tmdbId, title, releaseDate }) => ({ tmdbId, title, releaseDate, posterPath: null, voteAverage: 8 })),
            weightedRating: 8,
            totalVoteCount: 6000,
            syncedAt:       today,
        },
    });
    await db.person.create({ data: { ...DIRECTOR, knownForDept: "Directing", detailsSyncedAt: today, creditsSyncedAt: today } });
    await db.personCredit.createMany({
        data: harbours.slice(0, 2).map(({ tmdbId, title, releaseDate }) => ({
            personId:     DIRECTOR.id,
            tmdbCreditId: `e2e-credit-${tmdbId}`,
            mediaId:      tmdbId,
            mediaType:    "movie",
            title,
            job:          "Director",
            department:   "Directing",
            releaseDate:  new Date(`${releaseDate}T00:00:00Z`),
            voteAverage:  8,
            voteCount:    2000,
        })),
    });
    // The people page opens with the directors of ranked films.
    await db.topMovieRanking.create({ data: { year: 2001, sort: "rating", rank: 1, tmdbId: harbours[0].tmdbId, mediaType: "movie" } });
});

export const accountExists = (email: string) => withDatabase(async (db) => (await db.user.count({ where: { email } })) > 0);

/** Before each test of the main account: the sixty voyages in Nest and nothing else, whatever the test before has done. */
export const resetLibrary = () => withDatabase(async (db) => {
    const { id: userId } = await db.user.findUniqueOrThrow({ where: { email: MAIN_ACCOUNT }, select: { id: true } });
    await db.$transaction([
        db.userMedia.deleteMany({ where: { userId } }),
        db.userMedia.createMany({ data: voyages.map(({ id }) => ({ userId, mediaItemId: id, bucketEnteredAt: today })) }),
    ]);
});
