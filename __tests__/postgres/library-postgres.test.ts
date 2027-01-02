import { describe, it, expect, vi, beforeAll, afterAll, afterEach, type MockInstance } from "vitest";
import type { UserMedia } from "@prisma/client";
import { openTestDatabase, eventually, waitingForALock, type TestDatabase } from "../helpers/test-database";
import { startBrowserRequests, signIn, send, answer, at } from "../helpers/signed-in-request";

/**
 * The shared catalogue and a person's library against a REAL PostgreSQL.
 *
 * First the adds: what the unique keys of "MediaItem", "MovieCollection",
 * "TmdbSearchCache" and "UserMedia" do with requests that arrive at the same
 * moment, and what the app answers then. A pretend database cannot show it -
 * there the test itself decides which request is refused.
 *
 * Then a refresh of the catalogue: what it leaves of the rows when TMDb's
 * answer cannot be read, and of the images a person chose in any case.
 *
 * Then the library through its API, on rows: the list a person gets, a
 * delete, a title that only another person has, what "Undo" sends after a
 * move or an add, a bulk move and the two changes of marks, also with the
 * longest lists and while another request holds a row. Whose rows a request
 * reaches is decided by the queries themselves, so it is read off the rows
 * afterwards - a pretend database would only repeat what the test told it.
 *
 * Last a title that TMDb marks as adult: the library, the tops and the people
 * leaderboard leave it out, its rows stay, and it is back with the mark gone.
 *
 * Real here: the database, the app's TMDb client and its mappers, the route
 * handlers, NextAuth and the session registry. Replaced: TMDb itself - the
 * global `fetch` answers for api.themoviedb.org from the few lines below and
 * refuses every other address, so nothing leaves this computer.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file leaves in
 * it: nothing - the catalogue rows it made go after every test (the next file
 * would be refused a database with a catalogue), its users in `afterAll`.
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);
// Loaded only because the sign-in code imports the request limiter; no limit is asked here.
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => ({ store: "memory", keySecret: null }),
    clientIpConfig:  () => ({ trust: "none" }),
}));

import { buildMovieSearchCacheKey, getOrCreateMediaItem, refreshMediaItem, setMovieSearchCache } from "@/lib/media-item-service";
import { getCollectionWithRefresh } from "@/lib/movie-collection-service";
import { GET as readLibrary, POST as addToLibrary } from "@/app/api/movies/route";
import { GET as readTitle, PATCH as changeTitle, DELETE as removeTitle } from "@/app/api/movies/[id]/route";
import { POST as moveTitles } from "@/app/api/movies/move/bulk/route";
import { PATCH as markAll } from "@/app/api/movies/watchlist/route";
import { POST as markSome } from "@/app/api/movies/watchlist/sync/route";
import { getTopPeople } from "@/lib/people-leaderboard";
import { getTopMoviesAllTime, getTopMoviesByYear } from "@/lib/ranking-service";

vi.setConfig({ testTimeout: 30_000 });

// TMDb numbers films and series separately: 87108 is a film and a series.
const ID = 87108;
const UNKNOWN_ID = 404404;
const PEOPLE = [9000001, 9000002, 9000003, 9000004];
const FILM = `tmdb-movie-${ID}`, SERIES = `tmdb-tv-${ID}`;
// A second number with a film and a series, written straight into the catalogue (TMDb is not asked for it).
const OTHER_ID = 87109;
const OTHER_FILM = `tmdb-movie-${OTHER_ID}`, OTHER_SERIES = `tmdb-tv-${OTHER_ID}`;
const NOBODYS = `tmdb-movie-${UNKNOWN_ID}`;
const FRANCHISE_ID = 87110;
const SEARCHED = { title: "Few Options", year: 2011 };

const DAY = 24 * 60 * 60 * 1000;
const LONG_AGO = new Date(Date.now() - 40 * DAY);
const NOT_THERE = { status: 404, body: { error: "Not found" } };

const FILM_DETAILS = {
    id: ID, adult: false, title: "Few Options", original_title: "Few Options", overview: "A man comes home after twenty-two years in prison.",
    release_date: "2011-03-25", poster_path: "/few-options.jpg", backdrop_path: null, vote_average: 5.6, vote_count: 21, budget: 0, revenue: 0,
    runtime: 93, genres: [{ id: 80, name: "Crime" }], original_language: "en", belongs_to_collection: null,
    external_ids: { imdb_id: "tt0000001" },
    credits: {
        crew: [{ id: PEOPLE[0], name: "Dana Director", job: "Director", department: "Directing", credit_id: "few-options-director", profile_path: null }],
        cast: [{ id: PEOPLE[1], name: "Lee Lead", character: "Frank", credit_id: "few-options-cast", profile_path: null }],
    },
};
const FILM_IMAGES = { id: ID, posters: [{ file_path: "/few-options.jpg", iso_639_1: "en" }], backdrops: [] };
const FRANCHISE = {
    id: FRANCHISE_ID, name: "Few Options Collection", poster_path: "/few-options-collection.jpg", backdrop_path: null,
    parts: [{ id: ID, title: "Few Options", release_date: "2011-03-25", poster_path: "/few-options.jpg", vote_average: 5.6, vote_count: 21 }],
    images: { posters: [{ file_path: "/few-options-collection.jpg", iso_639_1: "en" }] },
};

const TMDB: Record<string, unknown> = {
    [`/3/movie/${ID}`]: FILM_DETAILS,
    [`/3/movie/${ID}/images`]: FILM_IMAGES,
    [`/3/movie/${ID}/videos`]: {
        id: ID,
        results: [{ key: "few-options-trailer", site: "YouTube", type: "Trailer", official: true, name: "Official Trailer", iso_639_1: "en", published_at: "2011-02-01T00:00:00.000Z" }],
    },
    [`/3/tv/${ID}`]: {
        id: ID, adult: false, name: "Chernobyl", original_name: "Chernobyl", overview: "The explosion at the power plant, and what came after it.",
        first_air_date: "2019-05-06", last_air_date: "2019-06-03", status: "Ended", in_production: false,
        poster_path: "/chernobyl.jpg", backdrop_path: null, vote_average: 8.7, vote_count: 6000,
        episode_run_time: [65], number_of_seasons: 1, number_of_episodes: 5, genres: [{ id: 18, name: "Drama" }], original_language: "en",
        external_ids: { imdb_id: "tt0000002" },
        created_by: [{ id: PEOPLE[2], name: "Chris Creator", credit_id: "chernobyl-creator", profile_path: null }],
        aggregate_credits: { cast: [{ id: PEOPLE[3], name: "Sam Second", roles: [{ credit_id: "chernobyl-cast", character: "Valery" }], profile_path: null }] },
    },
    [`/3/tv/${ID}/videos`]: { id: ID, results: [] },
    [`/3/collection/${FRANCHISE_ID}`]: FRANCHISE,
};
/** What TMDb answers instead, for the rest of a test. */
let changedAnswers: Record<string, unknown> = {};

/** TMDb, as far as this file goes: the answers above, "no such title" for the rest. */
async function tmdb(input: RequestInfo | URL): Promise<Response> {
    const url = new URL(String(input));
    if (url.hostname !== "api.themoviedb.org") throw new Error(`a test tried to reach ${url.hostname}`);
    const answer = changedAnswers[url.pathname] ?? TMDB[url.pathname];
    return answer
        ? Response.json(answer)
        : Response.json({ success: false, status_code: 34, status_message: "The resource you requested could not be found." }, { status: 404 });
}

describe("the catalogue and an add to a library on PostgreSQL (TEST_DATABASE_URL)", () => {
    let db: TestDatabase;
    let stopBrowserRequests: () => void;
    let errors: MockInstance<typeof console.error>;

    const titles = () => db.raw.mediaItem.findMany({ where: { tmdbId: ID }, orderBy: { mediaType: "asc" } });
    const removeCatalogue = async () => {
        await db.raw.mediaItem.deleteMany({ where: { tmdbId: { in: [ID, UNKNOWN_ID, OTHER_ID] } } });   // library rows go with their title
        await db.raw.person.deleteMany({ where: { tmdbPersonId: { in: PEOPLE } } });                     // credits go with their person
        await db.raw.movieCollection.deleteMany({ where: { id: FRANCHISE_ID } });
        await db.raw.topMovieRanking.deleteMany({ where: { tmdbId: { in: [ID, OTHER_ID] } } });
        await db.raw.tmdbSearchCache.deleteMany({ where: { cacheKey: buildMovieSearchCacheKey(SEARCHED.title, SEARCHED.year) } });
    };

    type Person = { id: string; cookie: string };
    /** A person with an account and one browser signed in to it. */
    async function signedIn(label: string): Promise<Person> {
        const user = await db.newUser(label);
        return { id: user.id, cookie: (await signIn(user)).cookie };
    }

    // What the pages send.
    const add      = (who: Person, id: string, more: object = {}) => answer(send("POST", "/api/movies", who.cookie, addToLibrary, { id, ...more }));
    const list     = (who: Person) => answer<Array<{ id: string }>>(send("GET", "/api/movies?summary=1", who.cookie, readLibrary));
    const read     = (who: Person, id: string) => answer(send("GET", `/api/movies/${id}`, who.cookie, (request) => readTitle(request, at(id))));
    const change   = (who: Person, id: string, body: object) => answer(send("PATCH", `/api/movies/${id}`, who.cookie, (request) => changeTitle(request, at(id)), body));
    const remove   = (who: Person, id: string) => answer(send("DELETE", `/api/movies/${id}`, who.cookie, (request) => removeTitle(request, at(id))));
    const moveMany = (who: Person, body: object) => answer(send("POST", "/api/movies/move/bulk", who.cookie, moveTitles, body));
    const markMany = (who: Person, body: object) => answer(send("POST", "/api/movies/watchlist/sync", who.cookie, markSome, body));
    const markPage = (who: Person, body: object) => answer(send("PATCH", "/api/movies/watchlist", who.cookie, markAll, body));

    // What the database holds.
    const libraryOf = (who: { id: string }) => db.raw.userMedia.count({ where: { userId: who.id } });
    /** A person's library: every column of every row, by library id. */
    async function rowsOf(who: { id: string }): Promise<Record<string, UserMedia>> {
        const rows = await db.raw.userMedia.findMany({ where: { userId: who.id }, include: { mediaItem: { select: { tmdbId: true, mediaType: true } } } });
        return Object.fromEntries(rows.map(({ mediaItem, ...row }) => [`tmdb-${mediaItem.mediaType}-${mediaItem.tmdbId}`, row] as const));
    }
    const planned = (rows: Record<string, UserMedia>) => Object.keys(rows).filter((id) => rows[id].inWishList).sort();
    const byId = (list: Array<{ id: string }>) => [...list].sort((a, b) => a.id.localeCompare(b.id));

    /**
     * A library row written straight into the database (its title: `db.newTitle`), for a test that is not about TMDb
     * or about the add. In Nest, marked as watched and with no time - unless `row` says otherwise.
     */
    const has = (who: { id: string }, title: { id: string }, row: Partial<Pick<UserMedia, "id" | "inWatchList" | "inWishList" | "bucketEnteredAt">> = {}) =>
        db.raw.userMedia.create({ data: { userId: who.id, mediaItemId: title.id, ...row } });

    /**
     * The same first write, asked for by several callers at once. Writes to
     * the table wait while the lock is held (reads pass), so every caller has
     * looked, found no row and sent its insert before any insert is carried out.
     */
    async function atTheSameMoment<T>(table: "MediaItem" | "MovieCollection" | "TmdbSearchCache" | "UserMedia", callers: Array<() => Promise<T>>): Promise<T[]> {
        let sent!: Promise<T[]>;
        await db.inTransaction(async (lock) => {
            await lock.$executeRawUnsafe(`LOCK TABLE "${table}" IN EXCLUSIVE MODE`);
            sent = Promise.all(callers.map((call) => call()));
            // Awaited below. A caller that fails earlier fails there, not as an unhandled rejection.
            sent.catch(() => {});
            expect(await eventually(async () => (await waitingForALock(lock)) === callers.length)).toBe(true);
        });
        return sent;
    }

    beforeAll(async () => {
        db = await openTestDatabase("library");
        await removeCatalogue();
        stopBrowserRequests = startBrowserRequests();
        vi.stubEnv("TMDB_API_TOKEN", "not-a-real-token");
        vi.stubGlobal("fetch", vi.fn(tmdb));
        errors = vi.spyOn(console, "error").mockImplementation(() => {});
    }, 180_000);

    afterEach(async () => {
        changedAnswers = {};
        await removeCatalogue();
        errors.mockClear();
    });

    afterAll(async () => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        errors?.mockRestore();
        stopBrowserRequests?.();
        if (db) {
            await removeCatalogue().catch(() => {});
            await db.removeUsers().catch(() => {});
            await db.close();
        }
    });

    // ── one title, one row ───────────────────────────────────────────────────

    it("twelve first requests for one title at the same moment make one row, and every one of them gets it", async () => {
        const answered = await Promise.all(Array.from({ length: 12 }, () => getOrCreateMediaItem(ID, "movie")));

        const rows = await titles();
        expect(rows).toHaveLength(1);
        expect(new Set(answered.map((row) => row.id))).toEqual(new Set([rows[0].id]));
        expect(errors).not.toHaveBeenCalled();
    });

    it("a title the catalogue does not have yet, added by three people at the same moment: one title, 200 to each, and each has it in their library", async () => {
        const people = [await signedIn("first-ann"), await signedIn("first-bob"), await signedIn("first-cat")];

        const answers = await atTheSameMoment("MediaItem", people.map((who) => () => add(who, FILM)));

        for (const answer of answers) expect(answer).toMatchObject({ status: 200, body: { id: FILM, title: "Few Options", created: true } });
        expect(await titles()).toHaveLength(1);
        for (const who of people) expect(await libraryOf(who)).toBe(1);
        // The people of the title are there once, and no insert was reported as a failure.
        expect(await db.raw.personCredit.count({ where: { mediaId: ID, mediaType: "movie" } })).toBe(2);
        expect(errors).not.toHaveBeenCalled();
    });

    it("a franchise and a search result written for the first time by several requests at the same moment: one row each, and no request fails", async () => {
        const franchises = await atTheSameMoment("MovieCollection", Array.from({ length: 3 }, () => () => getCollectionWithRefresh(FRANCHISE_ID)));
        await atTheSameMoment("TmdbSearchCache", Array.from({ length: 3 }, () => () => setMovieSearchCache(SEARCHED.title, SEARCHED.year, null)));

        for (const franchise of franchises) expect(franchise).toMatchObject({ kind: "live", row: { id: FRANCHISE_ID, name: "Few Options Collection" } });
        expect(await db.raw.movieCollection.count({ where: { id: FRANCHISE_ID } })).toBe(1);
        expect(await db.raw.tmdbSearchCache.count({ where: { cacheKey: buildMovieSearchCacheKey(SEARCHED.title, SEARCHED.year) } })).toBe(1);
        expect(errors).not.toHaveBeenCalled();
    });

    it("a film and a series with the same TMDb number are two titles, in the catalogue and in a library - and the database refuses a second row for either", async () => {
        const ann = await signedIn("two-titles");

        const film   = await add(ann, FILM);
        const series = await add(ann, SERIES);

        expect([film, series].map((answer) => `${answer.status} ${answer.body.id} ${answer.body.title}`))
            .toEqual([`200 ${FILM} Few Options`, `200 ${SERIES} Chernobyl`]);
        // Both rows came through the app's own TMDb client and mappers.
        expect(await titles()).toMatchObject([
            { mediaType: "movie", title: "Few Options", year: "2011", runtime: "93 min", director: "Dana Director", actors: "Lee Lead", trailerKey: "few-options-trailer" },
            { mediaType: "tv", title: "Chernobyl", year: "2019", runtime: "65 min", director: "Chris Creator", actors: "Sam Second", numberOfSeasons: 1 },
        ]);
        expect(await libraryOf(ann)).toBe(2);
        for (const mediaType of ["movie", "tv"]) {
            await expect(db.raw.mediaItem.create({ data: { tmdbId: ID, mediaType, title: "a second row" } }))
                .rejects.toMatchObject({ code: "P2002" });
        }
        expect(errors).not.toHaveBeenCalled();
    });

    // ── a refresh of the catalogue ───────────────────────────────────────────

    it("a refresh keeps the images a person chose; an answer that cannot be read keeps the title and the franchise too, and one that says 'none' is stored", async () => {
        const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
        const ann = await signedIn("chosen-images");
        await add(ann, FILM);
        await change(ann, FILM, { posterPathOverride: "/chosen.jpg", backdropPathOverride: "/chosen-frame.jpg" });
        const refresh = async () => {
            expect(await refreshMediaItem(ID, "movie")).toBe("updated");
            return getCollectionWithRefresh(FRANCHISE_ID, { forceRefresh: true });
        };
        const catalogue = async () => ({
            // The rest of the title is written each time, and moves `updatedAt`.
            title:     { ...(await titles())[0], updatedAt: null },
            franchise: await db.raw.movieCollection.findUniqueOrThrow({ where: { id: FRANCHISE_ID } }),
        });
        await refresh();
        await db.raw.userMovieCollection.create({ data: { userId: ann.id, collectionId: FRANCHISE_ID, posterPathOverride: "/chosen-franchise.jpg" } });
        const chosen = async () => ({
            title:     (await rowsOf(ann))[FILM],
            franchise: await db.raw.userMovieCollection.findMany({ where: { userId: ann.id } }),
        });
        const chosenBefore = await chosen();
        const before = await catalogue();
        expect(chosenBefore.title).toMatchObject({ posterPathOverride: "/chosen.jpg", backdropPathOverride: "/chosen-frame.jpg" });
        expect(before.title).toMatchObject({ posterPath: "/few-options.jpg", tmdbRating: 5.6, tmdbVoteCount: 21, postersJson: [{ filePath: "/few-options.jpg" }] });
        expect(before.franchise).toMatchObject({ weightedRating: 5.6, totalVoteCount: 21, partsJson: [{ tmdbId: ID }], postersJson: [{ filePath: "/few-options-collection.jpg" }] });

        changedAnswers = {
            [`/3/movie/${ID}`]:                { ...FILM_DETAILS, poster_path: undefined, vote_count: -1 },
            [`/3/movie/${ID}/images`]:         { ...FILM_IMAGES, posters: [...FILM_IMAGES.posters, null] },
            [`/3/collection/${FRANCHISE_ID}`]: { ...FRANCHISE, parts: [...FRANCHISE.parts, { id: OTHER_ID }] },
        };
        expect(await refresh()).toMatchObject({ kind: "live", outcome: "kept", row: before.franchise });
        expect(await catalogue()).toEqual(before);
        expect(await chosen()).toEqual(chosenBefore);

        changedAnswers = {
            [`/3/movie/${ID}`]:                { ...FILM_DETAILS, poster_path: null, vote_average: 0, vote_count: 0 },
            [`/3/movie/${ID}/images`]:         { ...FILM_IMAGES, posters: [] },
            [`/3/collection/${FRANCHISE_ID}`]: { ...FRANCHISE, poster_path: null, parts: [], images: { posters: [] } },
        };
        expect(await refresh()).toMatchObject({ kind: "live", outcome: "updated" });
        const after = await catalogue();
        expect(after.title).toMatchObject({ posterPath: null, tmdbRating: 0, tmdbVoteCount: 0, postersJson: [] });
        expect(after.franchise).toMatchObject({ posterPath: null, weightedRating: null, totalVoteCount: null, partsJson: [], postersJson: [] });
        expect(after.title.tmdbSyncedAt!.getTime()).toBeGreaterThan(before.title.tmdbSyncedAt!.getTime());
        expect(after.franchise.syncedAt.getTime()).toBeGreaterThan(before.franchise.syncedAt.getTime());
        expect(await chosen()).toEqual(chosenBefore);

        warnings.mockRestore();
        expect(errors).not.toHaveBeenCalled();
    });

    // ── POST /api/movies ─────────────────────────────────────────────────────

    it("a title the catalogue has, added twice at the same moment by one person: one library row, both answers are 200 with that title, and one of them says `created`", async () => {
        await getOrCreateMediaItem(ID, "movie");
        const ann = await signedIn("twice");

        const answers = await atTheSameMoment("UserMedia", [() => add(ann, FILM), () => add(ann, FILM)]);

        expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
        for (const answer of answers) expect(answer.body).toMatchObject({ id: FILM, title: "Few Options", inWatchList: true, inWishList: false });
        expect(answers.filter((answer) => answer.body.created === true)).toHaveLength(1);
        expect(await libraryOf(ann)).toBe(1);
        // The insert the database refused was answered, not reported as a failure.
        expect(errors).not.toHaveBeenCalled();

        // Later, once more: the row that is there, and no `created`.
        const again = await add(ann, FILM);
        expect(again.status).toBe(200);
        expect(again.body).toMatchObject({ id: FILM, title: "Few Options" });
        expect(again.body.created).toBeUndefined();
        expect(await libraryOf(ann)).toBe(1);
    });

    it("TMDb does not know the title: the request fails, and nothing is written", async () => {
        const ann = await signedIn("unknown-title");

        const answer = await add(ann, `tmdb-movie-${UNKNOWN_ID}`);

        expect(answer.status).toBeGreaterThanOrEqual(400);
        expect(await db.raw.mediaItem.count({ where: { tmdbId: UNKNOWN_ID } })).toBe(0);
        expect(await libraryOf(ann)).toBe(0);
    });

    // ── GET /api/movies ──────────────────────────────────────────────────────

    it("the library a person gets: the ids of their own titles of both lists, and of each what the page shows - and nothing of another person's", async () => {
        const ann = await signedIn("list-ann");
        const bob = await signedIn("list-bob");
        const newcomer = await signedIn("list-newcomer");
        await add(ann, FILM);                                // Ann: the film in Nest, the series in Planned
        await add(ann, SERIES, { inWishList: true });
        await add(bob, FILM, { inWishList: true });          // Bob: the same film in Planned, and a title only he has
        await has(bob, await db.newTitle(OTHER_ID, "movie", "Only Theirs"));

        const anns = await list(ann);
        const bobs = await list(bob);

        expect([anns.status, bobs.status]).toEqual([200, 200]);
        expect(byId(anns.body)).toEqual([{ id: FILM, inWishList: false }, { id: SERIES, inWishList: true }]);
        expect(byId(bobs.body)).toEqual([{ id: FILM, inWishList: true }, { id: OTHER_FILM, inWishList: false }]);
        expect(await list(newcomer)).toEqual({ status: 200, body: [] });
        // The people of the film and of the series with the same number are not mixed either.
        expect([(await read(ann, FILM)).body, (await read(ann, SERIES)).body]).toMatchObject([
            {
                id: FILM, title: "Few Options", type: "movie", year: "2011", tmdbRating: 5.6, poster: expect.stringMatching(/\/few-options\.jpg$/),
                inWishList: false, inWatchList: true, bucketEnteredAt: expect.any(String),
                people: { directors: [{ name: "Dana Director" }], cast: [{ name: "Lee Lead", character: "Frank" }], creators: [] },
            },
            {
                id: SERIES, title: "Chernobyl", type: "series", year: "2019", tmdbRating: 8.7, poster: expect.stringMatching(/\/chernobyl\.jpg$/),
                inWishList: true, inWatchList: true, bucketEnteredAt: expect.any(String),
                people: { directors: [], cast: [{ name: "Sam Second", character: "Valery" }], creators: [{ name: "Chris Creator" }] },
            },
        ]);
        expect([(await read(bob, FILM)).body, (await read(bob, OTHER_FILM)).body]).toMatchObject([
            { id: FILM, title: "Few Options", inWishList: true },
            { id: OTHER_FILM, title: "Only Theirs", inWishList: false },
        ]);
        expect(await read(ann, OTHER_FILM)).toEqual(NOT_THERE);
        expect(errors).not.toHaveBeenCalled();
    });

    // ── DELETE /api/movies/[id] ──────────────────────────────────────────────

    it("a delete removes that person's row of that title and nothing else: the catalogue keeps the title, the series with the same TMDb number and another person's row of the film stay - and a second delete finds nothing", async () => {
        const film = await db.newTitle(ID, "movie", "Few Options");
        const series = await db.newTitle(ID, "tv", "Chernobyl");
        const ann = await signedIn("delete-ann");
        const bob = await signedIn("delete-bob");
        await has(ann, film);
        await has(ann, series);
        await has(bob, film);
        const bobsBefore = await rowsOf(bob);

        expect(await remove(ann, FILM)).toEqual({ status: 200, body: { ok: true } });
        // Once more: the answer of a title that was never there.
        expect(await remove(ann, FILM)).toEqual(NOT_THERE);
        expect(await remove(ann, NOBODYS)).toEqual(NOT_THERE);

        expect(Object.keys(await rowsOf(ann))).toEqual([SERIES]);
        expect(await rowsOf(bob)).toEqual(bobsBefore);
        expect(await titles()).toHaveLength(2);
        expect(errors).not.toHaveBeenCalled();
    });

    it.todo("a title deleted by two requests at the same moment, or deleted while a change of it is under way: the request that comes second is answered like one for a title that is not there (404)");

    // ── a title that TMDb marks as adult ─────────────────────────────────────

    const markFilm = (adult: boolean) =>
        db.raw.mediaItem.update({ where: { tmdbId_mediaType: { tmdbId: ID, mediaType: "movie" } }, data: { adult } });

    it("a title marked as adult: its record is on no list, cannot be read, changed, moved or deleted, and stays as it was - the series with the same number is not touched, and with the mark gone everything is back", async () => {
        const ann = await signedIn("adult-title");
        await has(ann, await db.newTitle(ID, "movie", "Few Options"), { inWatchList: true, bucketEnteredAt: LONG_AGO });
        await has(ann, await db.newTitle(ID, "tv", "Chernobyl"), { inWatchList: true, bucketEnteredAt: LONG_AGO });
        const before = await rowsOf(ann);
        await markFilm(true);

        expect((await list(ann)).body.map(({ id }) => id)).toEqual([SERIES]);
        expect(await read(ann, FILM)).toEqual(NOT_THERE);
        expect(await change(ann, FILM, { inWishList: true })).toEqual(NOT_THERE);
        expect(await remove(ann, FILM)).toEqual(NOT_THERE);
        expect(await moveMany(ann, { fromWishList: false, ids: [FILM] })).toEqual({ status: 200, body: { moved: 0 } });
        expect(await add(ann, FILM)).toEqual({ status: 404, body: { error: "Title is not available" } });
        expect(await markMany(ann, { inWishList: false, add: [], remove: [FILM] })).toEqual({ status: 200, body: { added: 0, removed: 0 } });
        expect(await markPage(ann, { inWishList: false, inWatchList: false })).toEqual({ status: 200, body: { count: 1 } });
        expect((await rowsOf(ann))[FILM]).toEqual(before[FILM]);

        await markFilm(false);
        expect((await list(ann)).body.map(({ id }) => id).sort()).toEqual([FILM, SERIES]);
        expect((await read(ann, FILM)).status).toBe(200);
        expect(errors).not.toHaveBeenCalled();
    });

    it("a title marked as adult is in no top, and a place in a top on it does not count for its people", async () => {
        await getOrCreateMediaItem(ID, "movie");
        await db.raw.mediaItem.update({
            where: { tmdbId_mediaType: { tmdbId: ID, mediaType: "movie" } },
            data:  { tmdbRating: 9, tmdbVoteCount: 100_000, revenue: 1_000_000n },
        });
        await db.raw.topMovieRanking.createMany({
            data: (["rating", "revenue"] as const).map((sort) => ({ year: 2011, sort, rank: 1, tmdbId: ID, mediaType: "movie" })),
        });
        // The top people are kept in memory for an hour by role and limit, so every look takes a limit of its own.
        const seen = async (limit: number) => ({
            byYear:    (await getTopMoviesByYear({ year: 2011, mediaType: "movie", sort: "rating", limit: 100 }))?.length,
            byRating:  (await getTopMoviesAllTime({ mediaType: "movie", sort: "rating" })).length,
            byRevenue: (await getTopMoviesAllTime({ mediaType: "movie", sort: "revenue" })).length,
            directors: (await getTopPeople("director", limit)).map(({ name }) => name),
            actors:    (await getTopPeople("actor", limit)).map(({ name }) => name),
        });
        const shown = { byYear: 1, byRating: 1, byRevenue: 1, directors: ["Dana Director"], actors: ["Lee Lead"] };
        expect(await seen(5)).toEqual(shown);

        await markFilm(true);
        expect(await seen(6)).toEqual({ byYear: 0, byRating: 0, byRevenue: 0, directors: [], actors: [] });

        await markFilm(false);
        expect(await seen(7)).toEqual(shown);
    });

    it("TMDb marks a title that is asked for the first time: no row, no person - and the works stored on it are marked", async () => {
        changedAnswers = { [`/3/movie/${ID}`]: { ...FILM_DETAILS, adult: true } };
        const worker = await db.raw.person.create({ data: { tmdbPersonId: PEOPLE[0], name: "Dana Director" } });
        await db.raw.personCredit.createMany({
            data: (["movie", "tv"] as const).map((mediaType) => ({ personId: worker.id, tmdbCreditId: `adult-${mediaType}`, mediaId: ID, mediaType })),
        });

        await expect(getOrCreateMediaItem(ID, "movie")).rejects.toMatchObject({ name: "AdultTitleError" });

        expect(await titles()).toHaveLength(0);
        expect(await db.raw.person.count({ where: { tmdbPersonId: { in: PEOPLE } } })).toBe(1);
        const works = await db.raw.personCredit.findMany({ where: { personId: worker.id }, orderBy: { mediaType: "asc" }, select: { mediaType: true, adult: true } });
        expect(works).toEqual([{ mediaType: "movie", adult: true }, { mediaType: "tv", adult: false }]);
    });

    // ── a title that only another person has ─────────────────────────────────

    it("a title only another person has: reading, changing, moving and deleting it are answered like a title nobody has, and that person's row stays as it was", async () => {
        const film = await db.newTitle(ID, "movie", "Few Options");
        const ann = await signedIn("owner");
        const mallory = await signedIn("not-the-owner");
        await has(ann, film, { bucketEnteredAt: LONG_AGO });
        const before = await rowsOf(ann);
        // Naming the owner in the request changes nothing.
        const wanted = { inWishList: true, inWatchList: false, posterPathOverride: "/another.jpg", bucketEnteredAt: null, userId: ann.id };

        for (const id of [FILM, NOBODYS]) {
            expect(await read(mallory, id), id).toEqual(NOT_THERE);
            expect(await change(mallory, id, wanted), id).toEqual(NOT_THERE);
            expect(await remove(mallory, id), id).toEqual(NOT_THERE);
            expect(await moveMany(mallory, { fromWishList: false, ids: [id], userId: ann.id }), id).toEqual({ status: 200, body: { moved: 0 } });
            expect(await markMany(mallory, { inWishList: false, add: [], remove: [id], userId: ann.id }), id).toEqual({ status: 200, body: { added: 0, removed: 0 } });
        }

        expect(await rowsOf(ann)).toEqual(before);
        expect(await libraryOf(mallory)).toBe(0);
        // ...while the owner's own change of that row goes through.
        expect((await change(ann, FILM, { inWatchList: false })).status).toBe(200);
        expect((await rowsOf(ann))[FILM].inWatchList).toBe(false);
        expect(errors).not.toHaveBeenCalled();
    });

    // ── what "Undo" sends ────────────────────────────────────────────────────

    it("a move to the other list and its Undo: the row is back in its old list with the time it had entered it - or with none, for a row that never had one", async () => {
        const ann = await signedIn("undo-move");
        await has(ann, await db.newTitle(ID, "movie", "Few Options"), { inWatchList: false, bucketEnteredAt: LONG_AGO });
        await has(ann, await db.newTitle(ID, "tv", "Chernobyl"), { inWishList: true, bucketEnteredAt: null });
        const before = await rowsOf(ann);

        for (const id of [FILM, SERIES]) {
            const { inWishList, bucketEnteredAt } = before[id];
            const started = Date.now();

            const moved = await change(ann, id, { inWishList: !inWishList });

            // The answer carries the time the row had, for the page to send back.
            expect(moved, id).toMatchObject({ status: 200, body: { id, inWishList: !inWishList, previousBucketEnteredAt: bucketEnteredAt?.toISOString() ?? null } });
            const there = (await rowsOf(ann))[id];
            expect(there.inWishList, id).toBe(!inWishList);
            expect(there.bucketEnteredAt!.getTime(), id).toBeGreaterThanOrEqual(started);     // in the other list it is new

            const undone = await change(ann, id, { inWishList, bucketEnteredAt: moved.body.previousBucketEnteredAt });

            expect(undone, id).toMatchObject({ status: 200, body: { id, inWishList } });
        }

        // Every column but the time of the last write is what it was: the list, the time, the mark.
        const after = await rowsOf(ann);
        for (const id of [FILM, SERIES]) expect({ ...after[id], updatedAt: before[id].updatedAt }, id).toEqual(before[id]);
        expect(errors).not.toHaveBeenCalled();
    });

    it("an Undo with no time, with something that is not a time or with a time still to come moves the row back all the same, and dates it now", async () => {
        const ann = await signedIn("undo-odd-time");
        await has(ann, await db.newTitle(ID, "movie", "Few Options"), { inWishList: true, bucketEnteredAt: LONG_AGO });
        const odd = {
            "no time":              undefined,
            "not a time":           "yesterday",
            "a number":             LONG_AGO.getTime(),
            "a time still to come": new Date(Date.now() + DAY).toISOString(),
        };

        let inWishList = true;
        for (const [name, bucketEnteredAt] of Object.entries(odd)) {
            inWishList = !inWishList;
            const started = Date.now();

            const answer = await change(ann, FILM, { inWishList, bucketEnteredAt });

            const row = (await rowsOf(ann))[FILM];
            expect(answer.status, name).toBe(200);
            expect(row.inWishList, name).toBe(inWishList);
            expect(row.bucketEnteredAt!.getTime(), name).toBeGreaterThanOrEqual(started);
            expect(row.bucketEnteredAt!.getTime(), name).toBeLessThanOrEqual(Date.now());
        }
    });

    it("a time sent without a move re-dates nothing: the row keeps its list and the time it had", async () => {
        const ann = await signedIn("no-move");
        await has(ann, await db.newTitle(ID, "movie", "Few Options"), { bucketEnteredAt: LONG_AGO });
        const yesterday = new Date(Date.now() - DAY).toISOString();

        const sameList = await change(ann, FILM, { inWishList: false, bucketEnteredAt: yesterday });
        const noList   = await change(ann, FILM, { bucketEnteredAt: yesterday });

        for (const answer of [sameList, noList]) {
            expect(answer).toMatchObject({ status: 200, body: { id: FILM, inWishList: false, bucketEnteredAt: LONG_AGO.toISOString() } });
            // Nothing moved, so the answer offers nothing to undo.
            expect(answer.body).not.toHaveProperty("previousBucketEnteredAt");
        }
        expect((await rowsOf(ann))[FILM]).toMatchObject({ inWishList: false, bucketEnteredAt: LONG_AGO });
    });

    it("a change or an add whose list or mark is not true or false is refused (400) and writes nothing: the row, the library and the catalogue stay as they were", async () => {
        const ann = await signedIn("odd-flags");
        await has(ann, await db.newTitle(ID, "movie", "Few Options"), { inWishList: true, bucketEnteredAt: LONG_AGO });
        const before = await rowsOf(ann);

        const answers = [
            // A good field beside a bad one is not written either.
            await change(ann, FILM, { inWishList: "yes", posterPathOverride: "/other.jpg" }),
            await change(ann, FILM, { inWatchList: null }),
            // The series is not in the catalogue, and a refused add does not bring it in.
            await add(ann, SERIES, { inWishList: "yes" }),
        ];

        expect(answers.map(({ status }) => status)).toEqual([400, 400, 400]);
        expect(await rowsOf(ann)).toEqual(before);
        expect((await titles()).map(({ mediaType }) => mediaType)).toEqual(["movie"]);
        expect(errors).not.toHaveBeenCalled();
    });

    it("an add that is undone leaves no row of that person - the catalogue keeps the title, and it can be added again", async () => {
        const ann = await signedIn("undo-add");
        const added = await add(ann, FILM, { inWishList: true });
        // `created` is what lets the page offer Undo; the Undo of an add is a delete.
        expect(added).toMatchObject({ status: 200, body: { id: FILM, inWishList: true, created: true } });

        expect(await remove(ann, FILM)).toEqual({ status: 200, body: { ok: true } });

        expect(await libraryOf(ann)).toBe(0);
        expect(await titles()).toHaveLength(1);
        // Added once more, to the other list: a new row, with nothing of the one that was undone.
        expect(await add(ann, FILM)).toMatchObject({ status: 200, body: { id: FILM, inWishList: false, created: true } });
        expect(planned(await rowsOf(ann))).toEqual([]);
        expect(await libraryOf(ann)).toBe(1);
        expect(errors).not.toHaveBeenCalled();
    });

    // ── POST /api/movies/move/bulk ───────────────────────────────────────────

    it("a bulk move takes exactly the titles named: not the film or the series with the same TMDb number, not a title that is in the other list already, not another person's row", async () => {
        const catalogue = [
            await db.newTitle(ID, "movie", "Few Options"),
            await db.newTitle(ID, "tv", "Chernobyl"),
            await db.newTitle(OTHER_ID, "movie", "Another Film"),
            await db.newTitle(OTHER_ID, "tv", "Another Series"),
        ];
        const ann = await signedIn("bulk-ann");
        const bob = await signedIn("bulk-bob");
        for (const title of catalogue) {
            await has(ann, title, { inWatchList: false, bucketEnteredAt: LONG_AGO });
            await has(bob, title, { bucketEnteredAt: LONG_AGO });
        }
        const annsBefore = await rowsOf(ann);
        const bobsBefore = await rowsOf(bob);
        // One film and one series, of different numbers - and two ids that name nothing of hers.
        const named = { fromWishList: false, ids: [FILM, OTHER_SERIES, NOBODYS, "not-an-id"] };
        const started = Date.now();

        expect(await moveMany(ann, named)).toEqual({ status: 200, body: { moved: 2 } });

        const anns = await rowsOf(ann);
        expect(planned(anns)).toEqual([FILM, OTHER_SERIES]);
        for (const id of [FILM, OTHER_SERIES]) {
            expect(anns[id].bucketEnteredAt!.getTime(), id).toBeGreaterThanOrEqual(started);
            expect(anns[id].inWatchList, id).toBe(false);     // a move leaves the mark alone
        }
        for (const id of [SERIES, OTHER_FILM]) expect(anns[id], id).toEqual(annsBefore[id]);
        expect(await rowsOf(bob)).toEqual(bobsBefore);

        // The same request once more, as from a tab that still shows them in Nest: nothing is left to move.
        expect(await moveMany(ann, named)).toEqual({ status: 200, body: { moved: 0 } });
        expect(await rowsOf(ann)).toEqual(anns);
        expect(errors).not.toHaveBeenCalled();
    });

    // ── POST /api/movies/watchlist/sync ──────────────────────────────────────

    it("a change of marks takes exactly the titles named and counts the marks that changed: not the film or the series with the same TMDb number, not a title in the other list, not another person's row", async () => {
        const catalogue = [
            await db.newTitle(ID, "movie", "Few Options"),
            await db.newTitle(ID, "tv", "Chernobyl"),
            await db.newTitle(OTHER_ID, "movie", "Another Film"),
            await db.newTitle(OTHER_ID, "tv", "Another Series"),
        ];
        const ann = await signedIn("marks-ann");
        const bob = await signedIn("marks-bob");
        for (const [i, title] of catalogue.entries()) {
            await has(ann, title, { inWatchList: i > 1, bucketEnteredAt: LONG_AGO });
            await has(bob, title, { inWatchList: i > 1, bucketEnteredAt: LONG_AGO });
        }
        const annsBefore = await rowsOf(ann);
        const bobsBefore = await rowsOf(bob);
        // Named twice, nobody's, no id at all, and a number that is not written as the app writes it: one mark to set, one to take.
        const named = { add: [FILM, FILM, NOBODYS, "not-an-id", `tmdb-tv-0${ID}`], remove: [OTHER_SERIES] };
        const started = Date.now();

        expect(await markMany(ann, { ...named, inWishList: true })).toEqual({ status: 200, body: { added: 0, removed: 0 } });
        expect(await rowsOf(ann)).toEqual(annsBefore);
        expect(await markMany(ann, { ...named, inWishList: false })).toEqual({ status: 200, body: { added: 1, removed: 1 } });

        const anns = await rowsOf(ann);
        for (const [id, inWatchList] of [[FILM, true], [OTHER_SERIES, false]] as const) {
            expect(anns[id], id).toEqual({ ...annsBefore[id], inWatchList, updatedAt: anns[id].updatedAt });
            expect(anns[id].updatedAt.getTime(), id).toBeGreaterThanOrEqual(started);
        }
        for (const id of [SERIES, OTHER_FILM]) expect(anns[id], id).toEqual(annsBefore[id]);
        expect(await rowsOf(bob)).toEqual(bobsBefore);

        // The same request once more: every mark is there already, and no row is written.
        expect(await markMany(ann, { ...named, inWishList: false })).toEqual({ status: 200, body: { added: 0, removed: 0 } });
        expect(await rowsOf(ann)).toEqual(anns);
        expect(errors).not.toHaveBeenCalled();
    });

    // ── PATCH /api/movies/watchlist ──────────────────────────────────────────

    it("the mark for a whole page changes the rows of that list that have the other mark, and nothing else of them - not the other list, not another person's row", async () => {
        const catalogue = [
            await db.newTitle(ID, "movie", "Few Options"),
            await db.newTitle(ID, "tv", "Chernobyl"),
            await db.newTitle(OTHER_ID, "movie", "Another Film"),
        ];
        const ann = await signedIn("page-ann");
        const bob = await signedIn("page-bob");
        for (const [i, title] of catalogue.entries()) {
            for (const who of [ann, bob]) await has(who, title, { inWatchList: i === 1, inWishList: i === 2, bucketEnteredAt: LONG_AGO });
        }
        const before = await rowsOf(ann);
        const bobsBefore = await rowsOf(bob);
        const started = Date.now();

        expect(await markPage(ann, { inWishList: false, inWatchList: true, userId: bob.id })).toEqual({ status: 200, body: { count: 1 } });

        const after = await rowsOf(ann);
        expect(after).toEqual({ ...before, [FILM]: { ...before[FILM], inWatchList: true, updatedAt: after[FILM].updatedAt } });
        expect(after[FILM].updatedAt.getTime()).toBeGreaterThanOrEqual(started);
        expect(await rowsOf(bob)).toEqual(bobsBefore);
        expect(await markPage(ann, { inWishList: false, inWatchList: true })).toEqual({ status: 200, body: { count: 0 } });
        expect(await rowsOf(ann)).toEqual(after);
        expect(errors).not.toHaveBeenCalled();
    });

    // ── long lists, and several requests at the same moment ──────────────────

    it("a list of 50,000 ids, as long as the routes allow, is carried out", async () => {
        const ann = await signedIn("long-lists");
        await has(ann, await db.newTitle(ID, "movie", "Few Options"), { bucketEnteredAt: LONG_AGO });
        const nobodys = Array.from({ length: 49_999 }, (_, i) => `tmdb-${i % 2 ? "movie" : "tv"}-${1_000_000 + i}`);

        expect(await markMany(ann, { inWishList: false, add: nobodys, remove: [FILM] })).toEqual({ status: 200, body: { added: 0, removed: 1 } });
        expect(await moveMany(ann, { fromWishList: false, ids: [...nobodys, FILM] })).toEqual({ status: 200, body: { moved: 1 } });

        expect((await rowsOf(ann))[FILM]).toMatchObject({ inWatchList: false, inWishList: true });
        expect(errors).not.toHaveBeenCalled();
    });

    // Of two requests that each hold a row the other waits for, PostgreSQL ends one. So the three routes take
    // the rows in one order, by their id, whatever the order of the titles, of the lists or of the table.
    it.each([
        ["a bulk move",             { fromWishList: false, ids: [OTHER_SERIES, OTHER_FILM, SERIES, FILM] },         { moved: 3 }],
        ["a change of marks",       { inWishList: false, add: [OTHER_SERIES, OTHER_FILM], remove: [SERIES, FILM] }, { added: 2, removed: 1 }],
        ["the mark for a page",     { inWishList: false, inWatchList: false },                                      { count: 1 }],
    ])("%s holds no row while it waits for the first one, and leaves that row as the other request made it", async (what, body, done) => {
        const ann = await signedIn("lock-order");
        // The table has them the other way round: the last id first.
        for (const [id, number, type] of [["d", OTHER_ID, "tv"], ["c", OTHER_ID, "movie"], ["b", ID, "tv"], ["a", ID, "movie"]] as const) {
            await has(ann, await db.newTitle(number, type, id), { id: `${ann.id}-${id}`, inWatchList: number === ID, bucketEnteredAt: LONG_AGO });
        }
        const before = await rowsOf(ann);

        let sent!: ReturnType<typeof moveMany>;
        await db.inTransaction(async (other) => {
            await other.$executeRaw`UPDATE "UserMedia" SET "inWishList" = true WHERE id = ${before[FILM].id}`;
            sent = { "a bulk move": moveMany, "a change of marks": markMany, "the mark for a page": markPage }[what]!(ann, body);
            sent.catch(() => {});
            expect(await eventually(async () => (await waitingForALock(other)) === 1)).toBe(true);
            expect(await other.$queryRaw`SELECT id FROM "UserMedia" WHERE "userId" = ${ann.id} AND id <> ${before[FILM].id} FOR UPDATE SKIP LOCKED`).toHaveLength(3);
        });

        // It is in the other list by now: not moved again, not dated again, its mark not taken, and not counted.
        expect(await sent).toEqual({ status: 200, body: done });
        expect((await rowsOf(ann))[FILM]).toEqual({ ...before[FILM], inWishList: true });
        expect(errors).not.toHaveBeenCalled();
    });
});
