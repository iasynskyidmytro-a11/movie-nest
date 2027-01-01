import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { rememberEvents } from "../helpers/counted-events";
import { signedInAs, jsonRequest } from "../helpers/route-call";

/**
 * The request limits of the routes that ask TMDb (`lib/tmdb-request-limit.ts`).
 *
 * Real here: the routes, the services, the TMDb client and the limiter with its
 * memory store. Replaced: the session, the database and the network, so a call to
 * TMDb is a call of `fetch`. That the counting holds under parallel requests in
 * PostgreSQL is shown by `__tests__/postgres/rate-limit-postgres.test.ts`.
 */

const { db, writes, limiter } = vi.hoisted(() => {
    const write = () => vi.fn();
    const writes = {
        mediaItem:       { createManyAndReturn: write(), update: write(), updateMany: write() },
        movieCollection: { upsert: write(), update: write(), updateMany: write() },
        person:          { upsert: write(), update: write(), updateMany: write() },
        personCredit:    { createMany: write(), deleteMany: write(), updateMany: write() },
        userMedia:       { create: write() },
    };
    const read = () => vi.fn();
    return {
        writes,
        limiter: { works: true },
        db: {
            $queryRaw:           read(),
            $transaction:        write(),
            mediaItem:           { ...writes.mediaItem, findUnique: read(), findMany: read() },
            movieCollection:     { ...writes.movieCollection, findUnique: read() },
            person:              { ...writes.person, findUnique: read() },
            personCredit:        { ...writes.personCredit, findMany: read() },
            topMovieRanking:     { findMany: read() },
            user:                { findUnique: read() },
            userMedia:           { ...writes.userMedia, findUnique: read(), findMany: read() },
            userMovieCollection: { findUnique: read() },
        },
    };
});

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/env", () => ({
    rateLimitConfig: () => {
        if (!limiter.works) throw new Error("the store cannot be asked");
        return { store: "memory", keySecret: null };
    },
}));

import { GET as getFranchise } from "@/app/api/collections/[id]/route";
import { GET as getFranchisePosters } from "@/app/api/collections/[id]/posters/route";
import { GET as getTitle } from "@/app/api/media/[mediaType]/[tmdbId]/route";
import { GET as getFrames } from "@/app/api/media/[mediaType]/[tmdbId]/backdrops/route";
import { GET as getPosters } from "@/app/api/media/[mediaType]/[tmdbId]/posters/route";
import { GET as getRecommendations } from "@/app/api/media/[mediaType]/[tmdbId]/recommendations/route";
import { GET as getWatchProviders } from "@/app/api/media/[mediaType]/[tmdbId]/watch-providers/route";
import { POST as addToLibrary } from "@/app/api/movies/route";
import { GET as getTopOfYear } from "@/app/api/movies/top-by-year/route";
import { GET as getPerson } from "@/app/api/people/[id]/route";
import { POST as importPerson } from "@/app/api/people/import/route";
import { POST as searchPeople } from "@/app/api/people/search/route";
import { POST as searchPeopleAtTmdb } from "@/app/api/people/search-tmdb/route";
import { GET as search } from "@/app/api/search/route";
import { GET as getTrending } from "@/app/api/trending/route";
import { tmdbActionLimit, tmdbReadLimit } from "@/lib/tmdb-request-limit";
import { __resetTrendingCacheForTests } from "@/lib/trending-cache";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();
const LONG_AGO = new Date(NOW.getTime() - 200 * DAY);
const FRAME = { filePath: "/frame.jpg", iso639_1: null, width: 1920, height: 1080, voteAverage: 5, voteCount: 1, hash: "0f", rgb: "0f" };
const WATCH = { id: 550, results: { UA: { link: "https://www.themoviedb.org/movie/550/watch" } } };

const LIMIT = { actions: 20, reads: 40 };
type Counter = keyof typeof LIMIT;

const monitoring = rememberEvents();

// Every test has a user of its own, so none starts with places that are taken.
let userNumber = 0;
let user = "";
const asNewUser = () => signedInAs(user = `user_limits_${++userNumber}`);
/** Takes places until one is refused, and says how many there were. */
async function useUp(counter: Counter): Promise<number> {
    for (let taken = 0; ; taken++) {
        try {
            await (counter === "actions" ? tmdbActionLimit : tmdbReadLimit)(user)();
        } catch {
            return taken;
        }
    }
}

// ─── The requests, and what the database holds for them ──────────────────────

const film  = { params: Promise.resolve({ mediaType: "movie", tmdbId: "550" }) };
const byId  = { params: Promise.resolve({ id: "42" }) };
const requests = {
    search:         () => search(jsonRequest("GET", "/api/search?query=club")),
    people:         () => searchPeople(jsonRequest("POST", "/api/people/search", { query: "someone" })),
    peopleAtTmdb:   () => searchPeopleAtTmdb(jsonRequest("POST", "/api/people/search-tmdb", { query: "someone" })),
    person:         () => getPerson(jsonRequest("GET", "/api/people/42"), byId),
    importPerson:   () => importPerson(jsonRequest("POST", "/api/people/import", { tmdbPersonId: 42 })),
    trending:       () => getTrending(),
    title:          () => getTitle(jsonRequest("GET", "/api/media/movie/550"), film),
    add:            () => addToLibrary(jsonRequest("POST", "/api/movies", { id: "tmdb-movie-550" })),
    posters:        () => getPosters(jsonRequest("GET", "/api/media/movie/550/posters"), film),
    frames:         () => getFrames(jsonRequest("GET", "/api/media/movie/550/backdrops"), film),
    watch:          () => getWatchProviders(jsonRequest("GET", "/api/media/movie/550/watch-providers"), film),
    alike:          () => getRecommendations(jsonRequest("GET", "/api/media/movie/550/recommendations"), film),
    franchise:      () => getFranchise(jsonRequest("GET", "/api/collections/42"), byId),
    franchisePosters: () => getFranchisePosters(jsonRequest("GET", "/api/collections/42/posters"), byId),
    topOfYear:      () => getTopOfYear(jsonRequest("GET", "/api/movies/top-by-year?year=2027&sort=rating&limit=100")),
};
type Request = keyof typeof requests;

const title = (over: object = {}) => db.mediaItem.findUnique.mockResolvedValue({ id: "m1", tmdbId: 550, mediaType: "movie", title: "Fight Club", adult: false, ...over });
const person = (over: object = {}) => db.person.findUnique.mockResolvedValue({
    id: "p1", tmdbPersonId: 42, name: "A Person", adult: false, popularity: 1, tmdbDeletedAt: null, birthday: null, deathday: null,
    detailsSyncedAt: NOW, creditsSyncedAt: NOW,
    personCredits: [{ mediaId: 550, mediaType: "movie", title: "Fight Club", character: "Someone", releaseDate: null, adult: false }], ...over,
});
const franchise = (over: object = {}) => db.movieCollection.findUnique.mockResolvedValue({
    id: 42, name: "A Franchise", posterPath: "/a.jpg", postersJson: [], tmdbDeletedAt: null, syncedAt: NOW,
    partsJson: [{ tmdbId: 550, title: "Fight Club", releaseDate: "1999-10-15", posterPath: null, voteAverage: 8 }], ...over,
});
const nothing = () => undefined;

beforeEach(() => {
    vi.clearAllMocks();
    limiter.works = true;
    asNewUser();
    __resetTrendingCacheForTests();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("TMDB_API_TOKEN", "not-a-real-token");
    // TMDb knows nothing: an answer that no test here is about, and no retry.
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 404 })));
    for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
    for (const table of Object.values(db)) {
        if ("findUnique" in table) table.findUnique.mockResolvedValue(null);
        if ("findMany" in table) table.findMany.mockResolvedValue([]);
    }
    db.$queryRaw.mockResolvedValue([]);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

const written = () => [db.$transaction, ...Object.values(writes).flatMap((table) => Object.values(table))].filter((write) => write.mock.calls.length > 0).length;
/** What a route logged; the limiter's own lines are not its. */
const loggedByRoute = () => vi.mocked(console.error).mock.calls.filter(([line]) => !String(line).startsWith("[rate-limit]"));

// ─── Tests ───────────────────────────────────────────────────────────────────

/** Every way to TMDb that an account has, and the counter that it takes a place in. */
const WAYS: Array<[string, Counter, Request, () => unknown]> = [
    ["a search with too few local hits",            "actions", "search",           nothing],
    ["a search for people that finds nobody",       "actions", "people",           nothing],
    ["a search for people at TMDb",                 "actions", "peopleAtTmdb",     nothing],
    ["a person who is not stored",                  "actions", "person",           nothing],
    ["a person stored without details",             "actions", "person",           () => person({ detailsSyncedAt: null })],
    ["a person stored without a filmography",       "actions", "person",           () => person({ personCredits: [] })],
    ["a hidden person with a stale filmography",    "actions", "person",           () => person({ adult: true, creditsSyncedAt: LONG_AGO })],
    ["an import of a person who is not stored",     "actions", "importPerson",     nothing],
    ["an import of a hidden person",                "actions", "importPerson",     () => person({ adult: true, creditsSyncedAt: LONG_AGO })],
    ["trends, not in memory",                       "actions", "trending",         nothing],
    ["a title without a row",                       "actions", "title",            nothing],
    ["an add of a title without a row",             "actions", "add",              nothing],
    ["posters of a title without a row",            "actions", "posters",          nothing],
    ["posters that were never read",                "actions", "posters",          title],
    ["posters that are out of date",                "actions", "posters",          () => title({ postersJson: [FRAME], postersSyncedAt: LONG_AGO })],
    ["frames of a title without a row",             "actions", "frames",           nothing],
    ["frames that were never read",                 "reads",   "frames",           title],
    ["where to watch, a title without a row",       "actions", "watch",            nothing],
    ["where to watch, never read",                  "reads",   "watch",            title],
    ["similar titles of a title without a row",     "actions", "alike",            nothing],
    ["a franchise that is not stored",              "reads",   "franchise",        nothing],
    ["a franchise that TMDb had deleted long ago",  "reads",   "franchise",        () => franchise({ tmdbDeletedAt: LONG_AGO })],
    ["posters of a franchise that were never read", "actions", "franchisePosters", () => franchise({ postersJson: null })],
];

describe.each(WAYS)("%s", (_name, counter, request, given) => {
    beforeEach(() => { given(); });

    it("asks TMDb while there is a place", async () => {
        await requests[request]();

        expect(fetch).toHaveBeenCalled();
    });

    it(`is refused with 429 once the ${counter} are used up: TMDb is not asked, nothing is written or logged`, async () => {
        expect(await useUp(counter)).toBe(LIMIT[counter]);
        monitoring.forget();

        const res = await requests[request]();

        expect(res.status).toBe(429);
        expect(await res.json()).toEqual({ error: "Too many requests. Please try again later." });
        expect(monitoring.counted("refused.", "tmdb.")).toEqual({ [`refused.${counter}`]: 1 });
        expect(fetch).not.toHaveBeenCalled();
        expect(written()).toBe(0);
        expect(loggedByRoute()).toEqual([]);
    });

    it("is refused with 503 when the limit cannot be checked: TMDb is not asked, nothing is written", async () => {
        limiter.works = false;

        const res = await requests[request]();

        expect(res.status).toBe(503);
        expect(monitoring.counted("refused.")).toEqual({});
        expect(fetch).not.toHaveBeenCalled();
        expect(written()).toBe(0);
        expect(loggedByRoute()).toEqual([]);
    });
});

describe("a monitoring that throws at every call", () => {
    it.each([["actions", "title"], ["reads", "franchise"]] as const)("the limit of %s has the same places and refuses with 429, and what is stored is answered", async (counter, request) => {
        monitoring.answer.fails = true;
        expect(await useUp(counter)).toBe(LIMIT[counter]);

        const refused = await requests[request]();
        expect([refused.status, await refused.json()]).toEqual([429, { error: "Too many requests. Please try again later." }]);
        expect(fetch).not.toHaveBeenCalled();

        title();
        franchise();
        expect((await requests[request]()).status).toBe(200);
    });
});

describe("with every place taken", () => {
    beforeEach(async () => {
        await useUp("actions");
        await useUp("reads");
        monitoring.forget();
    });

    it.each<[string, Request, () => unknown, kind?: string]>([
        ["a search with enough local hits", "search",           () => db.$queryRaw.mockResolvedValue(Array.from({ length: 10 }, (_, i) => ({ tmdbId: i + 1, mediaType: "movie", title: "Club", similarity: 1 }))), "search"],
        ["a person found in the catalogue", "people",           () => db.$queryRaw.mockResolvedValue([{ id: "p1", tmdbPersonId: 42, name: "Someone" }])],
        ["a stored person",                 "person",           person, "person"],
        ["an import of a stored person",    "importPerson",     person],
        ["a stored title",                  "title",            title, "title"],
        ["an add of a stored title",        "add",              () => { title(); db.userMedia.findUnique.mockResolvedValue({ id: "u1", mediaItem: { tmdbId: 550, mediaType: "movie", title: "Fight Club" } }); }],
        ["stored posters",                  "posters",          () => title({ postersJson: [FRAME], postersSyncedAt: NOW }), "posters"],
        ["stored frames",                   "frames",           () => title({ backdropsJson: [FRAME], backdropsSyncedAt: NOW }), "backdrops"],
        ["stored where to watch",           "watch",            () => title({ watchProvidersJson: WATCH, watchProvidersSyncedAt: NOW }), "watch_providers"],
        ["stored similar titles",           "alike",            () => title({ recommendationsJson: [], recommendationsSyncedAt: NOW }), "recommendations"],
        ["a stored franchise",              "franchise",        franchise, "franchise"],
        ["stored posters of a franchise",   "franchisePosters", franchise],
    ])("%s is answered as usual", async (_name, request, given, kind) => {
        given();

        expect((await requests[request]()).status).toBe(200);
        expect(fetch).not.toHaveBeenCalled();
        expect(monitoring.counted("refused.", "tmdb.")).toEqual({});
        if (kind) expect(monitoring.counted(`cache.${kind}.`)).toEqual({ [`cache.${kind}.stored`]: 1 });
    });

    // The date stays as it is, so a later request asks TMDb again.
    it.each<[string, Request, () => unknown, object, kind: string, Counter]>([
        ["frames",         "frames",    () => title({ backdropsJson: [FRAME], backdropsSyncedAt: LONG_AGO }),          { backdrops: [FRAME] }, "backdrops", "reads"],
        ["where to watch", "watch",     () => title({ watchProvidersJson: WATCH, watchProvidersSyncedAt: LONG_AGO }), { providers: WATCH.results.UA }, "watch_providers", "reads"],
        ["a franchise",    "franchise", () => franchise({ syncedAt: LONG_AGO }),                                      { name: "A Franchise", parts: [{ tmdbId: 550 }] }, "franchise", "reads"],
        ["a person",       "person",    () => person({ detailsSyncedAt: LONG_AGO, creditsSyncedAt: LONG_AGO }),       { source: "db", person: { name: "A Person" }, credits: { cast: [{ tmdbId: 550 }] } }, "person", "actions"],
    ])("%s that is out of date is answered from the database, and nothing is written; the refusal is counted though nobody saw it", async (_name, request, given, body, kind, counter) => {
        given();
        const res = await requests[request]();

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject(body);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(fetch).not.toHaveBeenCalled();
        expect(written()).toBe(0);
        expect(loggedByRoute()).toEqual([]);
        await vi.waitFor(() => expect(monitoring.counted("refused.")).toEqual({ [`refused.${counter}`]: 1 }));
        await vi.waitFor(() => expect(monitoring.counted(`cache.${kind}.`)).toEqual({ [`cache.${kind}.expired`]: 1, [`cache.${kind}.old_served`]: 1 }));
    });

    it("a person whom TMDb deleted: 404, and the refusal of the refresh does not count as old data given", async () => {
        person({ tmdbDeletedAt: LONG_AGO });

        expect((await requests.person()).status).toBe(404);
        await vi.waitFor(() => expect(monitoring.counted("refused.")).toEqual({ "refused.actions": 1 }));
        await new Promise((resolve) => { setTimeout(resolve, 20); });
        expect(monitoring.counted("cache.person.")).toEqual({ "cache.person.expired": 1 });
    });

    it("trends that another account has just loaded are answered from memory", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{ id: 550, media_type: "movie", title: "Fight Club" }] })));
        const refused = user;
        asNewUser();
        expect((await requests.trending()).status).toBe(200);
        vi.mocked(fetch).mockClear();

        signedInAs(refused);

        expect((await requests.trending()).status).toBe(200);
        expect(fetch).not.toHaveBeenCalled();
        expect(monitoring.counted("cache.trending.")).toEqual({ "cache.trending.missing": 1, "cache.trending.stored": 1 });
    });

    it("the limit on similar titles is another one: its refusals raise its own number alone", async () => {
        title({ recommendationsJson: [], recommendationsSyncedAt: NOW });
        let answered = 0;
        while ((await requests.alike()).status === 200) answered++;

        expect(answered).toBeGreaterThan(0);
        expect(monitoring.counted("refused.")).toEqual({ "refused.recommendations": 1 });
    });
});

describe("the places", () => {
    it("30 different requests at the same moment: 20 reach TMDb, and neither the reads nor another account lose a place", async () => {
        const kinds: Request[] = ["search", "people", "peopleAtTmdb", "person", "title", "add"];

        const statuses = await Promise.all(Array.from({ length: 30 }, async (_, i) => (await requests[kinds[i % kinds.length]]()).status));

        expect(statuses.filter((status) => status === 429)).toHaveLength(10);
        expect(await useUp("reads")).toBe(LIMIT.reads);
        asNewUser();
        expect(await useUp("actions")).toBe(LIMIT.actions);
    });

    it.each<[string, Request, number, number, () => unknown]>([
        ["a new title: one, for its details and its videos",                            "title",   1, 0, nothing],
        ["posters of a title without a row: one, for its details and the list",         "posters", 1, 0, nothing],
        ["frames of a title without a row: an action for its details and a read",       "frames",  1, 1, nothing],
        ["a person without a filmography: one, for the page and the refresh behind it", "person",  1, 0, () => { person({ personCredits: [] }); vi.mocked(fetch).mockImplementation(async () => Response.json({ id: 42, cast: [], crew: [] })); }],
    ])("%s", async (_name, request, actions, reads, given) => {
        given();
        await requests[request]();
        await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThanOrEqual(2));

        expect(await useUp("actions")).toBe(LIMIT.actions - actions);
        expect(await useUp("reads")).toBe(LIMIT.reads - reads);
    });
});

describe("the top of a year that has no ranking stored", () => {
    it("is an empty list, and TMDb is not asked", async () => {
        const res = await requests.topOfYear();

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ year: "2027", sort: "rating", items: [] });
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("the length of a search for people", () => {
    it.each([["/api/people/search", searchPeople], ["/api/people/search-tmdb", searchPeopleAtTmdb]])("%s: one character too many is a 400 that asks nobody and takes no place; the longest allowed is asked", async (path, route) => {
        const ask = (length: number) => route(jsonRequest("POST", path, { query: ` ${"a".repeat(length)} ` }));

        const res = await ask(201);

        expect([res.status, await res.json()]).toEqual([400, { error: "The query is too long - at most 200 characters" }]);
        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
        expect(loggedByRoute()).toEqual([]);

        await ask(200);

        expect(fetch).toHaveBeenCalled();
        expect(await useUp("actions")).toBe(LIMIT.actions - 1);
    });
});
