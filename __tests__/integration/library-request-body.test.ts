import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { ORIGIN, signedInAs, notSignedIn, jsonRequest } from "../helpers/route-call";

// What the library routes answer to a request they cannot use: 400, before the
// catalogue or the library is asked or written.

const { db, getOrCreateMediaItem } = vi.hoisted(() => ({
    db: {
        userMedia:    { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        $transaction: vi.fn(), $queryRaw: vi.fn(), $executeRaw: vi.fn(),
    },
    getOrCreateMediaItem: vi.fn(),
}));
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: async () => null }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/request-security", () => ({ isSameOrigin: () => true }));
vi.mock("@/lib/media-item-service", () => ({ getOrCreateMediaItem, fetchPeopleForMedia: vi.fn() }));
vi.mock("@/lib/format-user-media", () => ({ formatUserMedia: vi.fn() }));

import { GET as list, POST as add } from "@/app/api/movies/route";
import { PATCH as change } from "@/app/api/movies/[id]/route";
import { POST as moveBulk } from "@/app/api/movies/move/bulk/route";
import { PATCH as watchlist } from "@/app/api/movies/watchlist/route";
import { POST as watchlistSync } from "@/app/api/movies/watchlist/sync/route";

const ID = "tmdb-movie-603";
const ROUTES = {
    "POST /api/movies":                (request: NextRequest) => add(request),
    "PATCH /api/movies/[id]":          (request: NextRequest) => change(request, { params: Promise.resolve({ id: ID }) }),
    "POST /api/movies/move/bulk":      (request: NextRequest) => moveBulk(request),
    "PATCH /api/movies/watchlist":     (request: NextRequest) => watchlist(request),
    "POST /api/movies/watchlist/sync": (request: NextRequest) => watchlistSync(request),
};
type Route = keyof typeof ROUTES;

async function expectRefused(answer: Promise<Response>) {
    const res = await answer;

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/^Invalid /) });
    expect(getOrCreateMediaItem).not.toHaveBeenCalled();
    expectNoQuery();
}
function expectNoQuery() {
    for (const query of [...Object.values(db.userMedia), db.$transaction, db.$queryRaw, db.$executeRaw]) expect(query).not.toHaveBeenCalled();
}

beforeEach(() => {
    vi.clearAllMocks();
    signedInAs("user_1");
});

describe("a body that cannot be read", () => {
    it.each(Object.keys(ROUTES) as Route[])("%s: null, and what is not JSON", async (route) => {
        await expectRefused(ROUTES[route](jsonRequest("POST", "/api/movies", null)));
        await expectRefused(ROUTES[route](new NextRequest(`${ORIGIN}/api/movies`, { method: "POST", body: "{not json" })));
    });
});

describe("a body that is JSON but not an object", () => {
    it.each([
        ["a number",                  5],
        ["a text",                    "inWishList"],
        ["true",                      true],
        ["an empty array",            []],
        ["an array with an object",   [{ inWishList: true }]],
    ])("PATCH /api/movies/[id]: %s", async (_name, body) => {
        await expectRefused(ROUTES["PATCH /api/movies/[id]"](jsonRequest("PATCH", `/api/movies/${ID}`, body)));
    });
});

describe("a watchlist change with one title in both lists", () => {
    it("is refused, wherever the title stands in them", async () => {
        const others = (from: number) => Array.from({ length: 50 }, (_, i) => `tmdb-movie-${from + i}`);

        const res = await ROUTES["POST /api/movies/watchlist/sync"](jsonRequest("POST", "/api/movies/watchlist/sync", {
            inWishList: false, add: [...others(1000), ID], remove: [ID, ...others(2000)],
        }));

        expect([res.status, await res.json()]).toEqual([400, { error: "add and remove must be disjoint sets" }]);
        expectNoQuery();
    });
});

// A library has no limit of size. Every field of all its titles in one answer took
// more memory than the server has, so there is no request for that.
describe("GET /api/movies", () => {
    it.each(["", "?summary", "?summary=", "?summary=0", "?summary=true", "?summary=11", "?summary=%201", "?SUMMARY=1", "?full=1", "?summary=0&summary=1", "?limit=10"])(
        "'%s' is refused and the library is not read", async (query) => {
            await expectRefused(list(jsonRequest("GET", `/api/movies${query}`)));
        });

    it("?summary=1 reads of each title its id and its list alone", async () => {
        db.$queryRaw.mockResolvedValue([{ tmdbId: 603, mediaType: "movie", inWishList: true }]);

        const res = await list(jsonRequest("GET", "/api/movies?summary=1&full=1"));

        expect([res.status, await res.json()]).toEqual([200, [{ id: ID, inWishList: true }]]);
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
        const [text, ...values] = db.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
        expect(/SELECT ([^]*?)\s+FROM/.exec(text.join("?"))![1]).toBe('m."tmdbId", m."mediaType", um."inWishList"');
        expect([text[0].endsWith('WHERE um."userId" = '), values]).toEqual([true, ["user_1"]]);
    });

    it.each(["", "?summary=1"])("'%s' without a session is a 401, before anything else", async (query) => {
        notSignedIn();

        const res = await list(jsonRequest("GET", `/api/movies${query}`));

        expect([res.status, await res.json()]).toEqual([401, { error: "Not authenticated" }]);
        expectNoQuery();
    });
});

describe("a list or a mark that is not true or false", () => {
    it.each(["yes", 1, null])("%j", async (value) => {
        await expectRefused(ROUTES["POST /api/movies"](jsonRequest("POST", "/api/movies", { id: ID, inWishList: value })));
        await expectRefused(ROUTES["PATCH /api/movies/[id]"](jsonRequest("PATCH", `/api/movies/${ID}`, { inWishList: value })));
        await expectRefused(ROUTES["PATCH /api/movies/[id]"](jsonRequest("PATCH", `/api/movies/${ID}`, { inWatchList: value })));
    });
});
