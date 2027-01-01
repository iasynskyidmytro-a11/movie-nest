import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { rememberEvents } from "../helpers/counted-events";
import { signedInAs, jsonRequest } from "../helpers/route-call";

/**
 * What the routes answer while TMDb fails: what is stored, with its old date and
 * not for the browser to keep, and an error when nothing is stored.
 *
 * Real here: the routes, the services and the TMDb client with its repeats and
 * time limits, on a pretend clock. Replaced: the session, the request limit, the
 * database and the network. What a refusal of the request limit does is in
 * `tmdb-request-limits.test.ts`.
 */

const { db, writes } = vi.hoisted(() => {
    const writes = {
        mediaItem:       { createManyAndReturn: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        movieCollection: { upsert: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        person:          { upsert: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        personCredit:    { createMany: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
    };
    return {
        writes,
        db: {
            $queryRaw:           vi.fn(),
            $transaction:        vi.fn(),
            mediaItem:           { ...writes.mediaItem, findUnique: vi.fn(), findMany: vi.fn() },
            movieCollection:     { ...writes.movieCollection, findUnique: vi.fn() },
            person:              { ...writes.person, findUnique: vi.fn() },
            personCredit:        writes.personCredit,
            user:                { findUnique: vi.fn() },
            userMedia:           { findMany: vi.fn() },
            userMovieCollection: { findUnique: vi.fn() },
        },
    };
});

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: async () => null }));

import { GET as getFranchise } from "@/app/api/collections/[id]/route";
import { GET as getFrames } from "@/app/api/media/[mediaType]/[tmdbId]/backdrops/route";
import { GET as getPosters } from "@/app/api/media/[mediaType]/[tmdbId]/posters/route";
import { GET as getRecommendations } from "@/app/api/media/[mediaType]/[tmdbId]/recommendations/route";
import { GET as getWatchProviders } from "@/app/api/media/[mediaType]/[tmdbId]/watch-providers/route";
import { GET as getPerson } from "@/app/api/people/[id]/route";
import { POST as searchPeople } from "@/app/api/people/search/route";
import { GET as search } from "@/app/api/search/route";

const LONG_AGO = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
const A_DAY_IN_THE_BROWSER = "private, max-age=86400, must-revalidate";

const film = { params: Promise.resolve({ mediaType: "movie", tmdbId: "550" }) };
const byId = { params: Promise.resolve({ id: "42" }) };
const requests = {
    search:    () => search(jsonRequest("GET", "/api/search?query=club")),
    person:    () => getPerson(jsonRequest("GET", "/api/people/42"), byId),
    franchise: () => getFranchise(jsonRequest("GET", "/api/collections/42"), byId),
    alike:     () => getRecommendations(jsonRequest("GET", "/api/media/movie/550/recommendations"), film),
    frames:    () => getFrames(jsonRequest("GET", "/api/media/movie/550/backdrops"), film),
    watch:     () => getWatchProviders(jsonRequest("GET", "/api/media/movie/550/watch-providers"), film),
    posters:   () => getPosters(jsonRequest("GET", "/api/media/movie/550/posters"), film),
};
type Request = keyof typeof requests;

// ─── What the database holds ─────────────────────────────────────────────────

const IMAGE = { filePath: "/stored.jpg", iso639_1: null, width: 1, height: 1, voteAverage: 5, voteCount: 1 };
const WATCH = { link: "https://www.themoviedb.org/movie/550/watch" };
const ALIKE = { tmdbId: 7, mediaType: "movie", title: "Se7en", releaseDate: null, posterPath: null, voteAverage: 8, voteCount: 9 };
const WORK  = { mediaId: 550, mediaType: "movie", title: "Fight Club", character: "Someone", department: "Acting", releaseDate: null, adult: false };

const nothing = () => undefined;
const title = (over: object = {}) => db.mediaItem.findUnique.mockResolvedValue({ id: "m1", tmdbId: 550, mediaType: "movie", title: "Fight Club", adult: false, ...over });
const person = (over: object) => db.person.findUnique.mockResolvedValue({
    id: "p1", tmdbPersonId: 42, name: "A Person", profilePath: "/face.jpg", adult: false, popularity: 1, tmdbDeletedAt: null,
    birthday: null, deathday: null, detailsSyncedAt: new Date(), creditsSyncedAt: new Date(), personCredits: [WORK], ...over,
});
/** A person whom the import of a title brought in: a name, a photo and the works of that title. */
const personOfATitle = () => person({ detailsSyncedAt: null, creditsSyncedAt: null });
const franchise = (over: object = {}) => db.movieCollection.findUnique.mockResolvedValue({
    id: 42, name: "A Franchise", posterPath: "/a.jpg", postersJson: [], tmdbDeletedAt: null, syncedAt: LONG_AGO,
    partsJson: [{ tmdbId: 550, title: "Fight Club", releaseDate: "1999-10-15", posterPath: null, voteAverage: 8 }], ...over,
});

// ─── TMDb ────────────────────────────────────────────────────────────────────

const FAILURES: Record<string, typeof fetch> = {
    "answers 503":        async () => new Response("", { status: 503 }),
    "cannot be reached":  async () => { throw new TypeError("fetch failed"); },
    "does not answer":    (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error));
    }),
};

// One call of the client: the first attempt and three repeats.
const ATTEMPTS_OF_A_CALL = 4;

const monitoring = rememberEvents();
/** The names under which the reads of a kind of data are counted. */
const CACHE: Record<Request, string> = { search: "search", person: "person", franchise: "franchise", alike: "recommendations", frames: "backdrops", watch: "watch_providers", posters: "posters" };
const reads = (request: Request) => Object.fromEntries(Object.entries(monitoring.counted(`cache.${CACHE[request]}.`)).map(([name, n]) => [name.split(".")[2], n]));

/** The answer, after how many seconds it came, and how often TMDb was asked for the same thing, also after the answer. */
async function answerTo(request: Request) {
    const start = Date.now();
    const pending = requests[request]().then((res) => ({ res, seconds: (Date.now() - start) / 1000 }));
    await vi.advanceTimersByTimeAsync(60_000);
    const answer = await pending;
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    const askedForTheSame = Math.max(0, ...asked.map((url) => asked.filter((other) => other === url).length));
    return { ...answer, body: await answer.res.json() as unknown, askedForTheSame };
}
const written = () => [db.$transaction, ...Object.values(writes).flatMap((table) => Object.values(table))].filter((write) => write.mock.calls.length > 0).length;

beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.stubEnv("TMDB_API_TOKEN", "not-a-real-token");
    signedInAs("user_unavailable");
    for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
    for (const table of Object.values(db)) {
        if ("findUnique" in table) table.findUnique.mockResolvedValue(null);
        if ("findMany" in table) table.findMany.mockResolvedValue([]);
    }
    db.$queryRaw.mockResolvedValue([]);
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe.each(Object.entries(FAILURES))("TMDb %s", (_failure, fail) => {
    beforeEach(() => { vi.stubGlobal("fetch", vi.fn(fail)); });

    it.each<[string, Request, () => unknown, object]>([
        ["a search with a local hit",   "search",    () => db.$queryRaw.mockResolvedValue([{ tmdbId: 550, mediaType: "movie", title: "Fight Club", similarity: 1 }]), { incomplete: true, results: [{ tmdbId: 550 }] }],
        ["a person without details",    "person",    personOfATitle, { incomplete: true, person: { name: "A Person", profilePath: "/face.jpg" }, credits: { cast: [{ tmdbId: 550 }] } }],
        ["a person without works",      "person",    () => person({ personCredits: [] }), { incomplete: true, person: { name: "A Person" }, credits: { cast: [], crew: [] } }],
        ["a person out of date",        "person",    () => person({ detailsSyncedAt: LONG_AGO, creditsSyncedAt: LONG_AGO }), { person: { name: "A Person" }, credits: { cast: [{ tmdbId: 550 }] } }],
        ["a franchise out of date",     "franchise", franchise, { name: "A Franchise", parts: [{ tmdbId: 550 }] }],
        ["similar titles out of date",  "alike",     () => title({ recommendationsJson: [ALIKE], recommendationsSyncedAt: LONG_AGO }), { items: [{ tmdbId: 7 }] }],
        ["frames out of date",          "frames",    () => title({ backdropsJson: [IMAGE], backdropsSyncedAt: LONG_AGO }), { backdrops: [IMAGE] }],
        ["where to watch, out of date", "watch",     () => title({ watchProvidersJson: { results: { UA: WATCH } }, watchProvidersSyncedAt: LONG_AGO }), { providers: WATCH }],
        ["posters out of date",         "posters",   () => title({ postersJson: [IMAGE], postersSyncedAt: LONG_AGO }), { posters: [IMAGE] }],
    ])("%s: what is stored is shown, kept neither by the browser nor as a new answer, and TMDb is not asked a second time", async (what, request, given, stored) => {
        given();

        const { res, body, seconds, askedForTheSame } = await answerTo(request);

        expect(res.status).toBe(200);
        expect(body).toMatchObject(stored);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(written()).toBe(0);
        // The time that one call has, with all its repeats.
        expect(seconds).toBeLessThanOrEqual(15);
        expect(askedForTheSame).toBeGreaterThan(0);
        expect(askedForTheSame).toBeLessThanOrEqual(ATTEMPTS_OF_A_CALL);
        // One read, and what came of it.
        expect(reads(request)).toEqual({ [what.includes("out of date") ? "expired" : "missing"]: 1, old_served: 1 });
    });

    it.each<[string, Request, () => unknown]>([
        ["a person whom TMDb deleted",              "person",    () => person({ tmdbDeletedAt: LONG_AGO })],
        ["a hidden person, the works out of date",  "person",    () => person({ adult: true, creditsSyncedAt: LONG_AGO })],
        ["a franchise that is hidden",              "franchise", () => franchise({ hiddenReason: "a compilation" })],
        ["a franchise whose films are all hidden",  "franchise", () => { franchise(); db.mediaItem.findMany.mockResolvedValue([{ id: "m1", tmdbId: 550, adult: true, tmdbDeletedAt: null }]); }],
    ])("%s: 404, and what is stored does not count as given", async (_what, request, given) => {
        given();

        const { res } = await answerTo(request);

        expect(res.status).toBe(404);
        expect(fetch).toHaveBeenCalled();
        expect(reads(request)).toEqual({ expired: 1 });
    });

    it.each<[string, Request, () => unknown]>([
        ["a search without a local hit",   "search",    nothing],
        ["a person who is not stored",     "person",    nothing],
        ["a franchise that is not stored", "franchise", nothing],
        ["similar titles, never read",     "alike",     title],
        ["frames, never read",             "frames",    title],
        ["where to watch, never read",     "watch",     title],
        ["posters, never read",            "posters",   title],
    ])("%s: an error, and nothing is written", async (_what, request, given) => {
        given();

        const { res, body } = await answerTo(request);

        expect(res.status).toBe(502);
        expect(body).toEqual({ error: expect.any(String) });
        expect(written()).toBe(0);
        expect(reads(request)).toEqual({ missing: 1 });
    });
});

describe("TMDb answers", () => {
    it("404 for a stored person without details: not found, and not what is stored", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
        personOfATitle();
        // The mark that the refresh writes is there when the person is read again.
        writes.person.updateMany.mockImplementation(async () => { person({ detailsSyncedAt: null, tmdbDeletedAt: new Date() }); });

        const { res, body } = await answerTo("person");

        expect(res.status).toBe(404);
        expect(body).toEqual({ error: "Person not found" });
    });

    it("without a list to a search for a person: an error, and not that nobody was found", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({ page: 1 })));

        const res = await searchPeople(jsonRequest("POST", "/api/people/search", { query: "somebody" }));

        expect(res.status).toBe(502);
    });

    it.each<[string, Request, "posters" | "backdrops"]>([
        ["posters", "posters", "posters"],
        ["frames",  "frames",  "backdrops"],
    ])("with %s: the list is fresh again, and the browser keeps it for a day", async (_what, request, list) => {
        vi.stubGlobal("fetch", vi.fn(async (url: string) => new URL(url).hostname === "api.themoviedb.org"
            ? Response.json({ id: 550, [list]: [{ file_path: "/new.jpg", iso_639_1: null }] })
            : new Response("", { status: 404 })));
        title({ [`${list}Json`]: [IMAGE], [`${list}SyncedAt`]: LONG_AGO });

        const { res, body } = await answerTo(request);

        expect(body).toMatchObject({ [list]: [{ filePath: "/new.jpg" }] });
        expect(res.headers.get("cache-control")).toBe(A_DAY_IN_THE_BROWSER);
    });
});

describe.each<{
    what: string; request: Request; column: string; stored: object; shown: object;
    unreadable: unknown[]; none: object; storedThen: object; shownThen: object;
}>([
    {
        what: "similar titles", request: "alike", column: "recommendations",
        stored: [ALIKE], shown: { items: [{ tmdbId: 7 }] },
        unreadable: [null, { id: 550 }, { id: 550, results: {} }],
        none: { id: 550, results: [] }, storedThen: [], shownThen: { items: [] },
    },
    {
        what: "where to watch", request: "watch", column: "watchProviders",
        stored: { results: { UA: WATCH } }, shown: { providers: WATCH },
        unreadable: [null, { id: 550 }, { id: 550, results: null }, { id: 550, results: [] }],
        none: { id: 550, results: {} }, storedThen: { id: 550, results: {} }, shownThen: { providers: null },
    },
])("TMDb's answer about $what", ({ request, column, stored, shown, unreadable, none, storedThen, shownThen }) => {
    const outOfDate = () => title({ [`${column}Json`]: stored, [`${column}SyncedAt`]: LONG_AGO });
    const tmdbAnswers = (answer: unknown) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(answer)));

    it.each(unreadable.map((answer) => [JSON.stringify(answer), answer]))("%s: what is stored is shown and stays with its date; with nothing stored it is an error", async (_text, answer) => {
        tmdbAnswers(answer);

        outOfDate();
        const { res, body } = await answerTo(request);
        expect(res.status).toBe(200);
        expect(body).toMatchObject(shown);

        title();
        expect((await answerTo(request)).res.status).toBe(502);

        expect(written()).toBe(0);
    });

    it("that there is nothing: it takes the place of what was stored, with a new date", async () => {
        tmdbAnswers(none);
        outOfDate();
        const now = new Date();

        const { res, body } = await answerTo(request);

        expect(res.status).toBe(200);
        expect(body).toMatchObject(shownThen);
        expect(writes.mediaItem.update.mock.calls.map(([{ data }]) => data as unknown)).toEqual([{ [`${column}Json`]: storedThen, [`${column}SyncedAt`]: now }]);
    });
});
