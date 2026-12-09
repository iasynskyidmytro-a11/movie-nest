import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { isNoStore } from "@/lib/no-store";

/**
 * Who may keep a copy of an API answer - decided for EVERY exported HTTP
 * method of EVERY route file in app/api.
 *
 * An answer that says something about one account (its library, its marks
 * on catalog rows, its settings, its sessions) must leave with
 * `Cache-Control: no-store`: the handler is wrapped in `noStore`
 * (`lib/no-store.ts`). An answer built from the shared catalog alone is
 * listed in SHARED below, with the reason. A method that is neither - a new
 * route, or a new method added to an old file - fails here until somebody
 * has looked at what it answers and made the choice.
 *
 * The choice is per method, not per file: in one file GET can answer with
 * catalog data and PATCH with the account's. One wrapped function does not
 * cover its neighbours.
 *
 * Originally only the session list set the header; every other per-user
 * answer was sent with no `Cache-Control` at all.
 */

// ── Shared: nothing of the account in the answer ────────────────────────────
// Needing a session does not make an answer personal - its content does.
// Before adding an entry, read what the handler really answers.
const SHARED: Record<string, string> = {
    "GET /api/media/[mediaType]/[tmdbId]":
        "the catalog card of a title: built from MediaItem and TMDb, no field of the account",
    "GET /api/media/[mediaType]/[tmdbId]/posters":
        "the posters TMDb has for a title; it declares its own caching (private, one day)",
    "GET /api/media/[mediaType]/[tmdbId]/backdrops":
        "the frames TMDb has for a title; it declares its own caching (private, one day)",
    "GET /api/collections/[id]/posters":
        "the posters TMDb has for a franchise; the account's own choice is answered by GET /api/collections/[id]",
    "GET /api/search":
        "title search over the shared catalog and TMDb, called without the account; it declares its own caching (private, 30 seconds)",
    "GET /api/trending":
        "the trending list of TMDb, one for everybody",
    "GET /api/people/top":
        "the people leaderboard, computed from the shared catalog",
    "POST /api/people/search":
        "people search over the shared catalog",
    "POST /api/people/search-tmdb":
        "people search at TMDb",
    "POST /api/people/import":
        "adds a person to the shared catalog and answers with that catalog row",
    "POST /api/email-signin/request":
        "public: the same answer whoever asks, whether or not the address has an account",
    "GET /api/auth/[...nextauth]":
        "NextAuth's own endpoints; it sets its own headers (the session object leaves as private, no-cache, no-store)",
    "POST /api/auth/[...nextauth]":
        "NextAuth's own endpoints; it sets its own headers",
};

// The two handlers that stream progress lines: a proxy must not buffer or
// re-encode those, so their answers - the early JSON ones too - also say
// no-transform.
const STREAMED = new Set(["POST /api/movies/bulk-import", "POST /api/movies/bulk-import/preview"]);

// ── the routes are loaded for real; what they would reach is not ────────────
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock("next-auth", () => ({
    getServerSession,
    default: () => async () => new Response(null, { status: 404 }),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/request-security", () => ({
    isSameOrigin:      () => true,
    forbiddenResponse: () => new Response('{"error":"Forbidden"}', { status: 403 }),
}));
vi.mock("@/lib/rate-limit", () => ({
    allow:               vi.fn(async () => true),
    limitRefusal:        vi.fn(async () => null),
    RateLimitUnavailableError: class extends Error {},
    consume:             vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })),
    peek:                vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })),
    latestRetryAfterMs:  () => 0,
    rateLimitedResponse: () => new Response('{"error":"Too many requests"}', { status: 429 }),
}));
// The caller's network address is not what these tests are about.
vi.mock("@/lib/client-ip", () => ({
    ipLimitKey:    (scope: string) => ({ scope, id: "203.0.113.7" }),
    clientAddress: () => "203.0.113.7",
}));
vi.mock("@/lib/auth/email-signin", () => ({ requestEmailSignIn: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/prisma", () => ({
    prisma: new Proxy({}, {
        get: () => new Proxy(function () {}, {
            get:   () => () => { throw new Error("database touched"); },
            apply: () => { throw new Error("database touched"); },
        }),
    }),
}));

const modules = import.meta.glob("../../app/api/**/route.ts");
const routeOf = (file: string) => file.replace("../../app", "").replace(/\/route\.ts$/, "");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

type Exported = { key: string; route: string; method: string; handler: (...args: unknown[]) => Promise<Response> };
const exported: Exported[] = [];

beforeAll(async () => {
    for (const file of Object.keys(modules).sort()) {
        const mod = (await modules[file]()) as Record<string, unknown>;
        for (const method of METHODS) {
            if (typeof mod[method] !== "function") continue;
            const route = routeOf(file);
            exported.push({ key: `${method} ${route}`, route, method, handler: mod[method] as Exported["handler"] });
        }
    }
});

beforeEach(() => {
    getServerSession.mockReset().mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network touched"); }));
});

function makeRequest(route: string, method: string) {
    const url = "http://localhost:3000" + route
        .replace("[mediaType]", "movie").replace("[tmdbId]", "603").replace("[id]", "tmdb-movie-603")
        + "?query=matrix&year=1999&sort=rating&limit=10&role=actor&decade=1990";
    return new NextRequest(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body:    method === "GET" ? undefined : JSON.stringify({ query: "matrix" }),
    });
}
const context = { params: Promise.resolve({ id: "tmdb-movie-603", mediaType: "movie", tmdbId: "603" }) };

describe("API answers: who may keep a copy", () => {
    it("finds the route files and their methods (a broken glob must not make the checks below pass vacuously)", () => {
        expect(Object.keys(modules).length).toBeGreaterThanOrEqual(34);
        expect(exported.length).toBeGreaterThanOrEqual(39);
    });

    it("every exported method has been decided: wrapped in noStore, or listed as shared with a reason", () => {
        const undecided = exported
            .filter(({ key, handler }) => !isNoStore(handler) && !(key in SHARED))
            .map(({ key }) => key);

        // A method named here answers without `no-store` and nobody has said
        // that this is right. Read what it answers: the account's data ->
        // wrap it in noStore(); the shared catalog only -> add it to SHARED.
        expect(undecided).toEqual([]);
    });

    it("a method is never both: what is listed as shared is not wrapped", () => {
        const both = exported.filter(({ key, handler }) => isNoStore(handler) && key in SHARED).map(({ key }) => key);

        expect(both).toEqual([]);
    });

    it("the shared list names only methods that exist, each with a reason", () => {
        const known = new Set(exported.map(({ key }) => key));

        expect(Object.keys(SHARED).filter((key) => !known.has(key))).toEqual([]);
        for (const reason of Object.values(SHARED)) expect(reason.length).toBeGreaterThan(20);
    });

    it("the decision is per method: one wrapped method does not cover the others of its file", () => {
        // /api/account/sessions exports GET and DELETE, /api/movies/[id] three
        // methods - each of them is looked at on its own.
        const byRoute = new Map<string, Exported[]>();
        for (const e of exported) byRoute.set(e.route, [...(byRoute.get(e.route) ?? []), e]);
        const several = [...byRoute.values()].filter((list) => list.length > 1);

        expect(several.length).toBeGreaterThanOrEqual(4);
        for (const list of several) {
            for (const e of list) expect(isNoStore(e.handler) || e.key in SHARED, e.key).toBe(true);
        }
        // The file of NextAuth shows the point: two methods, both decided
        // one by one, neither through the other.
        expect(byRoute.get("/api/auth/[...nextauth]")!.map((e) => e.method).sort()).toEqual(["GET", "POST"]);
    });

    it("the per-user answers of today are wrapped - taking one out needs an entry in the shared list, with its reason", () => {
        expect(exported.filter(({ handler }) => isNoStore(handler)).map(({ key }) => key).sort()).toEqual([
            "DELETE /api/account/sessions",
            "DELETE /api/account/sessions/[id]",
            "DELETE /api/account/sessions/current",
            "DELETE /api/movies/[id]",
            "GET /api/account/sessions",
            "GET /api/collections/[id]",
            "GET /api/media/[mediaType]/[tmdbId]/recommendations",
            "GET /api/media/[mediaType]/[tmdbId]/watch-providers",
            "GET /api/movies",
            "GET /api/movies/[id]",
            "GET /api/movies/top-all-time",
            "GET /api/movies/top-by-year",
            "GET /api/people/[id]",
            "GET /api/series/top-all-time",
            "GET /api/series/top-by-decade",
            "PATCH /api/account/nickname",
            "PATCH /api/account/region",
            "PATCH /api/collections/[id]/poster-override",
            "PATCH /api/movies/[id]",
            "PATCH /api/movies/watchlist",
            "POST /api/account/delete",
            "POST /api/account/delete/request",
            "POST /api/movies",
            "POST /api/movies/bulk-import",
            "POST /api/movies/bulk-import/preview",
            "POST /api/movies/move/bulk",
            "POST /api/movies/watchlist/sync",
        ]);
    });
});

describe("API answers: the header is on the early answers too", () => {
    it("every wrapped handler, asked without a session, refuses with the header on the refusal", async () => {
        const wrapped = exported.filter(({ handler }) => isNoStore(handler));
        expect(wrapped.length).toBe(27);

        for (const { key, route, method, handler } of wrapped) {
            const response = await handler(makeRequest(route, method), context);

            // The answer that comes before anything is read - where a
            // header set only on the success branch would be missing.
            expect(response.status, key).toBe(401);
            expect(response.headers.get("Cache-Control"), key)
                .toBe(STREAMED.has(key) ? "no-store, no-transform" : "no-store");
        }
    });

    it("the streamed imports say no-transform on those early answers as well, and nothing else does", () => {
        expect([...STREAMED].filter((key) => !exported.some((e) => e.key === key && isNoStore(e.handler)))).toEqual([]);
    });

    it("a shared answer is not given the header by accident: its refusal has none", async () => {
        for (const { key, route, method, handler } of exported) {
            if (!(key in SHARED) || route === "/api/auth/[...nextauth]" || route === "/api/email-signin/request") continue;

            const response = await handler(makeRequest(route, method), context);

            expect(response.status, key).toBe(401);
            expect(response.headers.get("Cache-Control"), key).toBeNull();
        }
    });
});
