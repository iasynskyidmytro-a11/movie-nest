import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

/**
 * The tops against a REAL PostgreSQL: who is in a rating top and in what order, the
 * same in the SQL of the people leaderboard, the year that opens by default, and a
 * rebuild that replaces one top and no other, or nothing when a title fails.
 *
 * The places are worked out by the database, twice: by a query for the page and by
 * a window function for the leaderboard. That the two agree, also after a refresh of
 * the catalogue, only a database can show.
 *
 * TMDb is replaced at `fetch`. Every title here is made up and removed after its
 * test.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);

import { getTopPeople } from "@/lib/people-leaderboard";
import { buildYearSnapshot, getLatestFilledTop, getTopMoviesAllTime, getTopMoviesByYear } from "@/lib/ranking-service";

vi.setConfig({ testTimeout: 30_000 });

const FIRST_ID = 8_720_000;
const IDS = { gte: FIRST_ID, lt: FIRST_ID + 1000 };

type Title = Partial<Prisma.MediaItemCreateManyInput> & { n: number };

describe("the tops on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;

    /** Title `n`, with a director of its own: "Director n". */
    const add = async (...titles: Title[]) => {
        await db.raw.mediaItem.createMany({
            data: titles.map(({ n, ...rest }) => ({ tmdbId: FIRST_ID + n, mediaType: "movie", title: `Film ${n}`, releaseDate: "1994-05-04", ...rest })),
        });
        for (const { n, mediaType = "movie" } of titles) {
            await db.raw.person.create({
                data: {
                    tmdbPersonId: FIRST_ID + n, name: `Director ${n}`,
                    personCredits: { create: { tmdbCreditId: `tops-${n}`, mediaId: FIRST_ID + n, mediaType, title: `Film ${n}`, job: "Director", department: "Directing" } },
                },
            });
        }
    };
    /** Stores a top with the titles in this order. */
    const store = (year: number, sort: "rating" | "revenue", numbers: number[], mediaType = "movie") => db.raw.topMovieRanking.createMany({
        data: numbers.map((n, index) => ({ year, sort, rank: index + 1, tmdbId: FIRST_ID + n, mediaType })),
    });
    const shown = async (year: number, sort: "rating" | "revenue", limit = 100, mediaType: "movie" | "tv" = "movie") =>
        (await getTopMoviesByYear({ year, mediaType, sort, limit }))!.map(({ tmdbId, rank }) => [tmdbId - FIRST_ID, rank]);
    // The top people are kept in memory for an hour by role and limit, so every look takes a limit of its own.
    let limit = 100;
    const points = async () => Object.fromEntries((await getTopPeople("director", ++limit)).map(({ tmdbPersonId, score }) => [tmdbPersonId - FIRST_ID, score]));

    beforeAll(async () => { db = await openTestDatabase("rankings"); }, 60_000);
    afterEach(async () => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        await db.raw.topMovieRanking.deleteMany({ where: { tmdbId: IDS } });
        await db.raw.person.deleteMany({ where: { tmdbPersonId: IDS } });   // credits go with their person
        await db.raw.mediaItem.deleteMany({ where: { tmdbId: IDS } });
    });
    afterAll(async () => { await db?.close(); });

    it("a rating top goes by the rating of the catalogue, and the leaderboard counts the same places - also after a refresh", async () => {
        await add(
            { n: 1, tmdbRating: 8.302, tmdbVoteCount: 9000 },
            { n: 2, tmdbRating: 8.304, tmdbVoteCount: 200 },     // 8.3 on the screen, as the next three
            { n: 3, tmdbRating: 8.302, tmdbVoteCount: 200 },
            { n: 4, tmdbRating: 8.302, tmdbVoteCount: 200 },
            { n: 5, tmdbRating: null,  tmdbVoteCount: null },
            { n: 6, tmdbRating: 9.9,   tmdbVoteCount: 9000, adult: true },
            { n: 7, tmdbRating: 9.8,   tmdbVoteCount: 9000, tmdbDeletedAt: new Date() },
        );
        await store(1994, "rating", [7, 6, 5, 4, 3, 2, 1]);

        expect(await shown(1994, "rating")).toEqual([[2, 1], [1, 2], [3, 3], [4, 4], [5, 5]]);
        expect(await shown(1994, "rating", 2)).toEqual([[2, 1], [1, 2]]);
        expect(await points()).toEqual({ 2: 100, 1: 99, 3: 98, 4: 97, 5: 96 });

        await db.raw.mediaItem.updateMany({ where: { tmdbId: FIRST_ID + 4 }, data: { tmdbRating: 8.4 } });
        await db.raw.mediaItem.updateMany({ where: { tmdbId: FIRST_ID + 2 }, data: { tmdbVoteCount: 1 } });

        // Film 2 stays: the votes are asked for when a top is built, not when it is read.
        expect(await shown(1994, "rating")).toEqual([[4, 1], [2, 2], [1, 3], [3, 4], [5, 5]]);
        expect(await points()).toEqual({ 4: 100, 2: 99, 1: 98, 3: 97, 5: 96 });
    });

    it("a revenue top keeps its stored places, and every top counts apart", async () => {
        await add(
            { n: 1, tmdbRating: 7, tmdbVoteCount: 500, revenue: 10n },
            { n: 2, tmdbRating: 9, tmdbVoteCount: 500, revenue: 30n, adult: true },
            { n: 3, tmdbRating: 8, tmdbVoteCount: 500, revenue: 20n },
            { n: 4, tmdbRating: 6, tmdbVoteCount: 1000, mediaType: "tv" },
        );
        await store(1990, "revenue", [1, 2, 3]);
        await store(1990, "rating", [1, 3]);
        await store(1990, "rating", [4], "tv");

        expect(await shown(1990, "revenue")).toEqual([[1, 1], [3, 3]]);
        // Film 1: the first by revenue and the second by rating; film 3: the third and the first.
        expect(await points()).toEqual({ 1: 100 + 99, 3: 98 + 100, 4: 100 });
    });

    it("the all-time top goes by the rating as it stands, from 5,000 votes for a film and 1,000 for a series", async () => {
        await add(
            { n: 1, tmdbRating: 8.7, tmdbVoteCount: 30_000 },
            { n: 2, tmdbRating: 9.0, tmdbVoteCount: 5000 },
            { n: 3, tmdbRating: 9.5, tmdbVoteCount: 4999 },
            { n: 4, tmdbRating: 9.3, tmdbVoteCount: 1000, mediaType: "tv" },
            { n: 5, tmdbRating: 9.4, tmdbVoteCount: 999,  mediaType: "tv" },
        );
        const top = async (mediaType: "movie" | "tv") => (await getTopMoviesAllTime({ mediaType, sort: "rating" })).map(({ tmdbId }) => tmdbId - FIRST_ID);

        expect(await top("movie")).toEqual([2, 1]);
        expect(await top("tv")).toEqual([4]);
    });

    it("the year that opens by default is the last one that shows ten titles, for each top of its own", async () => {
        const thisYear = new Date().getFullYear();
        const latest = async (sort: "rating" | "revenue") => {
            const { year, entries } = await getLatestFilledTop({ sort, limit: 10 });
            return { year, places: entries?.length ?? null };
        };
        expect(await latest("rating")).toEqual({ year: thisYear, places: null });
        expect(await latest("revenue")).toEqual({ year: thisYear, places: null });

        const nine = Array.from({ length: 9 }, (_, index) => index + 1);
        const seen = { tmdbRating: 8, tmdbVoteCount: 200, revenue: 10n };
        await add(
            ...[...nine, 10].map((n) => ({ n, ...seen })),
            { n: 12, ...seen, adult: true },
            { n: 13, ...seen, tmdbDeletedAt: new Date() },
        );
        // Every one of these tops has ten rows or more; the last number is the one that decides.
        await store(thisYear + 1, "rating", [...nine, 10]);
        await store(thisYear, "rating", [...nine, 12]);
        await store(thisYear, "revenue", [...nine, 12]);
        await store(thisYear - 1, "rating", [...nine, 13]);
        await store(thisYear - 1, "revenue", [12, ...nine, 10]);
        await store(2020, "rating", [...nine, 10]);
        expect(await latest("rating")).toEqual({ year: 2020, places: 10 });
        expect(await latest("revenue")).toEqual({ year: thisYear - 1, places: 9 });   // of the first ten places one is hidden

        await db.raw.mediaItem.updateMany({ where: { tmdbId: FIRST_ID + 12 }, data: { adult: false } });
        expect(await latest("rating")).toEqual({ year: thisYear, places: 10 });
    });

    /** TMDb with a list of films 1 and 2, and these answers for the details of a film. */
    const listOfTwo = (details: (id: number) => object) => {
        vi.stubEnv("TMDB_API_TOKEN", "not-a-real-token");
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input));
            if (url.hostname !== "api.themoviedb.org") throw new Error(`a test tried to reach ${url.hostname}`);
            return Response.json(url.pathname === "/3/discover/movie"
                ? { total_pages: 1, results: [{ id: FIRST_ID + 1, vote_average: 8.1, vote_count: 500 }, { id: FIRST_ID + 2, vote_average: 8.2, vote_count: 600 }] }
                : details(Number(url.pathname.split("/")[3])));
        }));
    };

    it("a rebuild replaces the top of that year and sort alone, and gives the members the numbers of TMDb's list", async () => {
        await add(
            { n: 1, tmdbRating: 9.0, tmdbVoteCount: 400, revenue: 10n, tmdbSyncedAt: new Date("2026-01-01") },
            { n: 2, tmdbRating: 7.0, tmdbVoteCount: 400, revenue: 20n },
            { n: 3, tmdbRating: 8.0, tmdbVoteCount: 400, mediaType: "tv" },
        );
        await store(1990, "rating", [1]);
        await store(1990, "revenue", [2, 1]);
        await store(1990, "rating", [3], "tv");
        // Details that tell nothing new.
        listOfTwo((id) => ({ id, title: "Film", results: [] }));

        const result = await buildYearSnapshot({ year: 1990, mediaType: "movie", sort: "rating" });

        expect(result).toMatchObject({ inserted: 2, skipped: false });
        expect(await shown(1990, "rating")).toEqual([[2, 1], [1, 2]]);
        expect(await shown(1990, "revenue")).toEqual([[2, 1], [1, 2]]);
        expect(await db.raw.topMovieRanking.count({ where: { year: 1990, mediaType: "tv" } })).toBe(1);
        expect(await db.raw.mediaItem.findFirst({ where: { tmdbId: FIRST_ID + 1 } })).toMatchObject({
            title: "Film 1", revenue: 10n, tmdbRating: 8.1, tmdbVoteCount: 500, tmdbSyncedAt: new Date("2026-01-01"),
        });
    });

    it("the vote floor of a year that is built comes from the films of the catalogue", async () => {
        // The twentieth has 5,000 votes. One film more above it, and the floor would be 510.
        const twenty = Array.from({ length: 20 }, (_, index) => ({ n: 101 + index, tmdbVoteCount: 5000 + 100 * index, releaseDate: "2015-06-01" }));
        const popular = { tmdbVoteCount: 90_000, releaseDate: "2015-06-01" };
        await add(
            ...twenty,
            { n: 121, ...popular, adult: true },
            { n: 122, ...popular, tmdbDeletedAt: new Date() },
            { n: 123, ...popular, mediaType: "tv" },
            { n: 124, ...popular, releaseDate: null },
            { n: 125, ...popular, releaseDate: "" },
            { n: 1 }, { n: 2 },
        );
        listOfTwo((id) => ({ id, title: "Film", results: [] }));

        await buildYearSnapshot({ year: 2015, mediaType: "movie", sort: "rating" });

        expect(new URL(String(vi.mocked(fetch).mock.calls[0][0])).searchParams.get("vote_count.gte")).toBe("500");
        expect(await shown(2015, "rating")).toEqual([[2, 1], [1, 2]]);
    });

    it("a rebuild that could not load one of its titles leaves the top and the numbers of the catalogue as they were", async () => {
        await add({ n: 1, tmdbRating: 9.0, tmdbVoteCount: 400 }, { n: 3, tmdbRating: 7.5, tmdbVoteCount: 400 });
        await store(1990, "rating", [1, 3]);
        // The details of film 2, which the catalogue does not hold, are about another film.
        listOfTwo((id) => ({ id: id === FIRST_ID + 2 ? 1 : id, title: "Film", results: [] }));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        await expect(buildYearSnapshot({ year: 1990, mediaType: "movie", sort: "rating" })).rejects.toThrow("1 of the titles of movie/1990 by rating could not be loaded");

        log.mockRestore();
        expect(await shown(1990, "rating")).toEqual([[1, 1], [3, 2]]);
        expect(await db.raw.mediaItem.findFirst({ where: { tmdbId: FIRST_ID + 1 } })).toMatchObject({ tmdbRating: 9, tmdbVoteCount: 400 });
    });
});
