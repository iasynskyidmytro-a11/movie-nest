import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { ORIGIN, signedInAs, jsonRequest } from "../helpers/route-call";

// What the library routes answer to a body they cannot use: 400, before the
// catalogue or the library is asked or written.

const { db, getOrCreateMediaItem } = vi.hoisted(() => ({
    db: {
        userMedia:    { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        $transaction: vi.fn(),
    },
    getOrCreateMediaItem: vi.fn(),
}));
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: async () => null }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/request-security", () => ({ isSameOrigin: () => true }));
vi.mock("@/lib/media-item-service", () => ({ getOrCreateMediaItem, fetchPeopleForMedia: vi.fn(), fetchPeopleForMediaBatch: vi.fn() }));
vi.mock("@/lib/format-user-media", () => ({ formatUserMedia: vi.fn() }));

import { POST as add } from "@/app/api/movies/route";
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
    for (const query of [...Object.values(db.userMedia), db.$transaction]) expect(query).not.toHaveBeenCalled();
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

describe("a list or a mark that is not true or false", () => {
    it.each(["yes", 1, null])("%j", async (value) => {
        await expectRefused(ROUTES["POST /api/movies"](jsonRequest("POST", "/api/movies", { id: ID, inWishList: value })));
        await expectRefused(ROUTES["PATCH /api/movies/[id]"](jsonRequest("PATCH", `/api/movies/${ID}`, { inWishList: value })));
        await expectRefused(ROUTES["PATCH /api/movies/[id]"](jsonRequest("PATCH", `/api/movies/${ID}`, { inWatchList: value })));
    });
});
