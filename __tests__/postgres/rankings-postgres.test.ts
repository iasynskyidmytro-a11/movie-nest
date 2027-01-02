import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

/**
 * The tops against a REAL PostgreSQL: who is in a rating top and in what order, the
 * same in the SQL of the people leaderboard, the year that opens by default, and a
 * rebuild that replaces one top and no other, or nothing when a title fails. Then the
 * tops that are read from the catalogue alone, and how far the list of TMDb is read
 * to bring their films there.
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
import type { RankingSort } from "@/lib/ranking-rules";
import { buildYearSnapshot, getLatestFilledTop, getTopMoviesAllTime, getTopMoviesByYear, loadRankingTitles } from "@/lib/ranking-service";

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
    const shown = async (year: number, sort: RankingSort, limit = 100, mediaType: "movie" | "tv" = "movie") =>
        (await getTopMoviesByYear({ year, mediaType, sort, limit }))!.map(({ tmdbId, rank }) => [tmdbId - FIRST_ID, rank]);
    // The top people are kept in memory for an hour by role and limit, so every look takes a limit of its own.
    let limit = 100;
    const points = async () => Object.fromEntries((await getTopPeople("director", ++limit)).map(({ tmdbPersonId, score }) => [tmdbPersonId - FIRST_ID, score]));

    beforeAll(async () => { db = await openTestDatabase("rankings"); }, 60_000);
    afterEach(async () => {
        vi.useRealTimers();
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
        const latest = async (sort: RankingSort) => {
            const { year, entries } = await getLatestFilledTop({ sort, limit: 10 });
            return { year, places: entries?.length ?? null };
        };
        expect(await latest("rating")).toEqual({ year: thisYear, places: null });
        expect(await latest("revenue")).toEqual({ year: thisYear, places: null });
        expect(await latest("votes")).toEqual({ year: thisYear, places: 0 });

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
        // All of these films are of 1994.
        expect(await latest("votes")).toEqual({ year: 1994, places: 10 });
    });

    const ofAllTime = async (sort: RankingSort, mediaType: "movie" | "tv" = "movie") =>
        (await getTopMoviesAllTime({ mediaType, sort })).map(({ tmdbId, rank }) => [tmdbId - FIRST_ID, rank]);

    it("the most voted: from 100 votes, at the same votes the better rated first, of one year, one decade or all time", async () => {
        await add(
            { n: 1, tmdbVoteCount: 100, tmdbRating: 9 },
            { n: 2, tmdbVoteCount: 99,  tmdbRating: 9 },
            { n: 3, tmdbVoteCount: 700, tmdbRating: 6.1 },
            { n: 4, tmdbVoteCount: 700, tmdbRating: 6.2 },
            { n: 5, tmdbVoteCount: 900, tmdbRating: 5, releaseDate: "1995-01-01" },
            { n: 6, tmdbVoteCount: 901, releaseDate: null },
            { n: 7, tmdbVoteCount: 999, adult: true },
            { n: 8, tmdbVoteCount: 999, tmdbDeletedAt: new Date() },
            { n: 11, mediaType: "tv", tmdbVoteCount: 300, releaseDate: "1990-01-01" },
            { n: 12, mediaType: "tv", tmdbVoteCount: 400, releaseDate: "1999-12-31" },
            { n: 13, mediaType: "tv", tmdbVoteCount: 500, releaseDate: "2000-01-01" },
        );

        expect(await shown(1994, "votes")).toEqual([[4, 1], [3, 2], [1, 3]]);
        expect(await ofAllTime("votes")).toEqual([[6, 1], [5, 2], [4, 3], [3, 4], [1, 5]]);
        expect(await shown(1990, "votes", 100, "tv")).toEqual([[12, 1], [11, 2]]);
        expect(await ofAllTime("votes", "tv")).toEqual([[13, 1], [12, 2], [11, 3]]);
        // A place in such a top brings nobody a point.
        expect(await points()).toEqual({});
    });

    it("by profit and by ROI: the films with both numbers, that earned more than they cost, from a smallest budget and a smallest number of votes", async () => {
        const voted = { tmdbVoteCount: 1000 };
        await add(
            { n: 1, ...voted, budget: 100_000n,    revenue: 1_100_000n },                       // +1.0M, 1,000%
            { n: 2, ...voted, budget: 50_000_000n, revenue: 60_000_000n },                      // +10M, 20%
            { n: 3, ...voted, budget: 99_999n,     revenue: 90_000_000n },                      // too small a budget for the profit
            { n: 4, ...voted, budget: 10_000n,     revenue: 50_000n },                          // 400%
            { n: 5, ...voted, budget: 9_999n,      revenue: 90_000_000n },
            { n: 6, ...voted, budget: 5_000_000n,  revenue: 5_000_000n },
            { n: 7, ...voted, budget: null,        revenue: 90_000_000n },
            { n: 8, ...voted, budget: 5_000_000n,  revenue: null },
            { n: 9,  tmdbVoteCount: 99,  budget: 200_000n, revenue: 90_000_000n },
            { n: 10, tmdbVoteCount: 999, budget: 200_000n, revenue: 20_200_000n },              // +20M, 10,000%
        );

        expect(await shown(1994, "profit")).toEqual([[10, 1], [2, 2], [1, 3]]);
        expect(await ofAllTime("profit")).toEqual([[10, 1], [2, 2], [1, 3]]);
        // Of a year from the vote floor of its Top Rated, which is 100 here, of all time from 1,000 votes.
        expect(await shown(1994, "roi")).toEqual([[3, 1], [10, 2], [1, 3], [4, 4], [2, 5]]);
        expect(await ofAllTime("roi")).toEqual([[3, 1], [1, 2], [4, 3], [2, 4]]);
    });

    it("by ROI of a year whose films have many votes: the floor is that of its Top Rated", async () => {
        const money = { budget: 1_000_000n, revenue: 3_000_000n, releaseDate: "2015-06-01" };
        await add(
            ...Array.from({ length: 20 }, (_, index) => ({ n: 101 + index, tmdbVoteCount: 5000, releaseDate: "2015-06-01" })),
            { n: 1, ...money, tmdbVoteCount: 500 },
            { n: 2, ...money, tmdbVoteCount: 499 },
        );

        expect(await shown(2015, "roi")).toEqual([[1, 1]]);
        expect(await shown(2015, "profit")).toEqual([[1, 1], [2, 2]]);
    });

    /**
     * TMDb whose list by revenue has these pages, and whose details say this budget and revenue,
     * in millions. Of a film without them the details cannot be read. Returns what was asked of the list.
     */
    const listByRevenue = (pages: { n: number; votes?: number; adult?: boolean; date?: string }[][], money: Record<number, [number, number]>) => {
        const asked: { page: number; year: string | null; floor: string | null }[] = [];
        vi.stubEnv("TMDB_API_TOKEN", "not-a-real-token");
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input));
            if (url.hostname !== "api.themoviedb.org") throw new Error(`a test tried to reach ${url.hostname}`);
            if (url.pathname !== "/3/discover/movie") {
                const id = Number(url.pathname.split("/")[3]);
                const [budget, revenue] = money[id - FIRST_ID] ?? [];
                if (budget === undefined) return Response.json({ id: 1, title: "Another film" });
                return Response.json({
                    id, title: `Film ${id - FIRST_ID}`, release_date: pages.flat().find(({ n }) => n === id - FIRST_ID)?.date ?? "1994-05-04", adult: false, poster_path: null, backdrop_path: null,
                    vote_average: 7.5, vote_count: 450, budget: budget * 1e6, revenue: revenue! * 1e6, results: [], posters: [], backdrops: [],
                });
            }
            if (url.searchParams.get("sort_by") === "vote_count.desc") return Response.json({ total_pages: 1, results: [] });
            const page = Number(url.searchParams.get("page"));
            asked.push({ page, year: url.searchParams.get("primary_release_year"), floor: url.searchParams.get("vote_count.gte") });
            return Response.json({ total_pages: pages.length, results: pages[page - 1].map(({ n, votes = 450, adult = false }) => ({ id: FIRST_ID + n, vote_average: 7.5, vote_count: votes, adult })) });
        }));
        return asked;
    };
    const THIRTY = Array.from({ length: 30 }, (_, index) => ({ n: 101 + index }));
    /** The details of these thirty films, a full top of a year. */
    const thirty = (budget: number, revenue: number) => Object.fromEntries(THIRTY.map(({ n }) => [n, [budget, revenue]])) as Record<number, [number, number]>;
    const held = (n: number) => db.raw.mediaItem.findFirst({ where: { tmdbId: FIRST_ID + n } });

    it("the films for the top by profit: old numbers of the catalogue do not end the list by revenue", async () => {
        const old = { budget: 1_000_000n, tmdbSyncedAt: new Date("2026-01-01") };
        await add(
            { n: 1, ...old, revenue: 5_000_000n },
            ...THIRTY.map(({ n }) => ({ n, ...old, revenue: null })),
            // A full top of films that earn far less by now: TMDb's list does not name them above the others.
            ...THIRTY.map(({ n }) => ({ n: n + 100, ...old, revenue: 900_000_000n, tmdbVoteCount: 450 })),
        );
        const asked = listByRevenue([[{ n: 1 }], [{ n: 2 }], THIRTY, [{ n: 3 }], [{ n: 4 }]], {
            1: [895, 900], 2: [1, 300], ...thirty(10, 110), 3: [1, 99], 4: [1, 98],
        });

        expect(await loadRankingTitles({ mediaType: "movie", year: 1994 })).toEqual({ listed: 33, added: 2, failed: 0 });

        // The third page still has revenues above the thirtieth profit, 100M, the fourth has none.
        expect(asked).toEqual([1, 2, 3, 4].map((page) => ({ page, year: "1994", floor: "100" })));
        expect(await held(1)).toMatchObject({ budget: 895_000_000n, revenue: 900_000_000n });
        expect(await held(2)).toMatchObject({ title: "Film 2", budget: 1_000_000n, revenue: 300_000_000n, tmdbVoteCount: 450 });
        expect(await held(4)).toBeNull();
        expect(await db.raw.topMovieRanking.count({ where: { tmdbId: IDS } })).toBe(0);

        // Another run finds nothing that is missing and asks for no film again.
        vi.mocked(fetch).mockClear();
        expect(await loadRankingTitles({ mediaType: "movie", year: 1994 })).toEqual({ listed: 33, added: 0, failed: 0 });
        expect(vi.mocked(fetch).mock.calls.filter(([input]) => !String(input).includes("/discover/"))).toEqual([]);
    });

    it("the films for the top by profit: a page without a film, and one whose film could not be loaded, do not end the list", async () => {
        const asked = listByRevenue([THIRTY, [{ n: 1, adult: true }], [{ n: 2 }], [{ n: 3 }], [{ n: 4 }], [{ n: 5 }]], {
            ...thirty(800, 900), 3: [1, 300], 4: [1, 99],
        });
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        const result = await loadRankingTitles({ mediaType: "movie", year: 1994 });

        log.mockRestore();
        expect(result).toEqual({ listed: 33, added: 32, failed: 1 });
        expect(asked.map(({ page }) => page)).toEqual([1, 2, 3, 4, 5]);
        expect((await shown(1994, "profit", 30))[0]).toEqual([3, 1]);
    });

    it("Top Grossing of all time shows released films alone: none without a release date and none whose date is still to come", async () => {
        await add(
            { n: 1, revenue: 900n, releaseDate: null },
            { n: 2, revenue: 800n, releaseDate: "" },
            { n: 3, revenue: 700n, releaseDate: "2026-06-16" },
            { n: 4, revenue: 600n, releaseDate: "2026-06-15", tmdbVoteCount: 0 },
            { n: 5, revenue: 500n, releaseDate: "1925-12-30" },
            { n: 6, revenue: null, releaseDate: "2020-01-01" },
        );
        vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-15T12:00:00Z") });

        expect(await ofAllTime("revenue")).toEqual([[4, 1], [5, 2]]);

        vi.setSystemTime(new Date("2026-06-16T00:00:00Z"));
        expect(await ofAllTime("revenue")).toEqual([[3, 1], [4, 2], [5, 3]]);
    });

    it("Top Grossing of all time has no vote floor, and neither has the list that brings its films - the released ones alone", async () => {
        const asked = listByRevenue([[{ n: 3, votes: 0, date: "" }, { n: 1, votes: 12 }, { n: 2 }]], { 1: [10, 800], 2: [10, 700], 3: [0, 1000] });

        expect(await loadRankingTitles({ mediaType: "movie", year: null })).toEqual({ listed: 3, added: 2, failed: 0 });
        expect(await held(3)).toBeNull();

        expect(asked).toEqual([{ page: 1, year: null, floor: "0" }]);
        expect(await ofAllTime("revenue")).toEqual([[1, 1], [2, 2]]);
        // The floor of the top by profit stays.
        expect(await ofAllTime("profit")).toEqual([[2, 1]]);
    });

    /** TMDb with a list of these films, each better rated than the one before, and these answers for the details of a film. */
    const listOf = (numbers: number[], details: (id: number) => object) => {
        vi.stubEnv("TMDB_API_TOKEN", "not-a-real-token");
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
            const url = new URL(String(input));
            if (url.hostname !== "api.themoviedb.org") throw new Error(`a test tried to reach ${url.hostname}`);
            return Response.json(url.pathname === "/3/discover/movie"
                ? { total_pages: 1, results: numbers.map((n) => ({
                    id: FIRST_ID + n, vote_average: 8 + n / 10, vote_count: 400 + 100 * n, release_date: `${url.searchParams.get("primary_release_year")}-05-04`,
                })) }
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
        listOf([1, 2], (id) => ({ id, title: "Film", results: [] }));

        const result = await buildYearSnapshot({ year: 1990, mediaType: "movie", sort: "rating" });

        expect(result).toMatchObject({ inserted: 2, skipped: false });
        expect(await shown(1990, "rating")).toEqual([[2, 1], [1, 2]]);
        expect(await shown(1990, "revenue")).toEqual([[2, 1], [1, 2]]);
        expect(await db.raw.topMovieRanking.count({ where: { year: 1990, mediaType: "tv" } })).toBe(1);
        expect(await db.raw.mediaItem.findFirst({ where: { tmdbId: FIRST_ID + 1 } })).toMatchObject({
            title: "Film 1", revenue: 10n, tmdbRating: 8.1, tmdbVoteCount: 500, tmdbSyncedAt: new Date("2026-01-01"),
        });
    });

    it("Top Grossing of a year: a rebuild keeps and takes in the released films with a revenue alone, and removes no film from the catalogue", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-15T12:00:00Z") });
        await add(...[1, 2, 3, 4].map((n) => ({ n, revenue: 1000n - BigInt(n), releaseDate: "2026-03-01" })));
        await store(2026, "revenue", [1, 2, 3, 4]);
        const says: Record<number, [revenue: number, date: string]> = {
            1: [0, "2026-03-01"], 2: [900, "2026-09-01"], 3: [800, "2025-12-31"], 4: [700, "2026-03-01"],
            5: [600, "2026-06-15"], 6: [0, "2026-03-01"], 7: [500, "2026-06-16"], 8: [400, ""],
        };
        listOf([1, 2, 3, 4, 5, 6, 7, 8], (id) => {
            const [revenue, release_date] = says[id - FIRST_ID];
            return { id, title: "Film", budget: 0, revenue, release_date, adult: false, poster_path: null, backdrop_path: null, vote_average: 7, vote_count: 3, results: [], posters: [], backdrops: [] };
        });

        expect(await buildYearSnapshot({ year: 2026, mediaType: "movie", sort: "revenue" })).toMatchObject({ candidates: 8, inserted: 2 });

        expect(await shown(2026, "revenue")).toEqual([[4, 1], [5, 2]]);
        expect(new URL(String(vi.mocked(fetch).mock.calls[0][0])).searchParams.get("primary_release_date.lte")).toBe("2026-06-15");
        const catalogue = await db.raw.mediaItem.findMany({ where: { tmdbId: IDS }, orderBy: { tmdbId: "asc" }, select: { tmdbId: true, revenue: true } });
        expect(catalogue.map(({ tmdbId, revenue }) => [tmdbId - FIRST_ID, revenue])).toEqual([[1, null], [2, 900n], [3, 800n], [4, 700n], [5, 600n]]);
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
        listOf([1, 2], (id) => ({ id, title: "Film", results: [] }));

        await buildYearSnapshot({ year: 2015, mediaType: "movie", sort: "rating" });

        expect(new URL(String(vi.mocked(fetch).mock.calls[0][0])).searchParams.get("vote_count.gte")).toBe("500");
        expect(await shown(2015, "rating")).toEqual([[2, 1], [1, 2]]);
    });

    it("a rebuild that could not load one of its titles leaves the top and the numbers of the catalogue as they were", async () => {
        await add({ n: 1, tmdbRating: 9.0, tmdbVoteCount: 400 }, { n: 3, tmdbRating: 7.5, tmdbVoteCount: 400 });
        await store(1990, "rating", [1, 3]);
        // The details of film 2, which the catalogue does not hold, are about another film.
        listOf([1, 2], (id) => ({ id: id === FIRST_ID + 2 ? 1 : id, title: "Film", results: [] }));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        await expect(buildYearSnapshot({ year: 1990, mediaType: "movie", sort: "rating" })).rejects.toThrow("1 of the titles of movie/1990 by rating could not be loaded");

        log.mockRestore();
        expect(await shown(1990, "rating")).toEqual([[1, 1], [3, 2]]);
        expect(await db.raw.mediaItem.findFirst({ where: { tmdbId: FIRST_ID + 1 } })).toMatchObject({ tmdbRating: 9, tmdbVoteCount: 400 });
    });
});
