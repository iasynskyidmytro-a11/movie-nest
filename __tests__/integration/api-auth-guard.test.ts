import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Structural security checks over EVERY API route handler in app/api.
 *
 * The routes are discovered from the file system, so a route added later is
 * covered without touching this file:
 *
 *   1. A protected route answers 401 by itself when there is no session -
 *      it does not count on the middleware having stopped the request - and
 *      it touches neither the database nor the network before answering.
 *   2. A state-changing route refuses a request from another origin (403).
 *
 * Originally `/api/search` had no session check of its own and relied on the
 * middleware alone; that is what this file is here to prevent from coming
 * back.
 */

// ── what must NOT be reached without a session ──────────────────────────────
const touched: string[] = [];
const { getServerSession, isSameOrigin } = vi.hoisted(() => ({
    getServerSession: vi.fn(),
    isSameOrigin:     vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/request-security", () => ({
    isSameOrigin,
    forbiddenResponse: () =>
        new Response('{"error":"Forbidden"}', { status: 403, headers: { "Content-Type": "application/json" } }),
}));
vi.mock("@/lib/rate-limit", () => ({
    allow:               vi.fn(async () => true),
    limitRefusal:        vi.fn(async () => null),
    RateLimitUnavailableError: class extends Error {},
    rateLimitedResponse: () => new Response('{"error":"Too many requests"}', { status: 429 }),
}));
// The caller's network address is not what these tests are about.
vi.mock("@/lib/client-ip", () => ({
    ipLimitKey:    (scope: string) => ({ scope, id: "203.0.113.7" }),
    clientAddress: () => "203.0.113.7",
}));
// Any use of the database is recorded and fails loudly.
vi.mock("@/lib/prisma", () => ({
    prisma: new Proxy({}, {
        get: (_target, model) =>
            new Proxy(function () {}, {
                get: (_t, method) => () => {
                    touched.push(`prisma.${String(model)}.${String(method)}`);
                    throw new Error("database touched");
                },
                apply: () => {
                    touched.push(`prisma.${String(model)}()`);
                    throw new Error("database touched");
                },
            }),
    }),
}));

// ── route discovery ─────────────────────────────────────────────────────────
const modules = import.meta.glob("../../app/api/**/route.ts");
const routeOf = (file: string) => file.replace("../../app", "").replace(/\/route\.ts$/, "");

// Public on purpose: NextAuth's own endpoints and the "send me a sign-in
// code" request (it is how a visitor without a session gets one).
const PUBLIC = new Set(["/api/auth/[...nextauth]", "/api/email-signin/request"]);

// POST is used only to carry a query in the body; nothing is written, so no
// origin check is needed. Anything added here must really be read-only.
const READ_ONLY_POST = new Set(["/api/people/search", "/api/people/search-tmdb"]);

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const protectedRoutes = Object.keys(modules).map(routeOf).filter((r) => !PUBLIC.has(r)).sort();

function makeRequest(route: string, method: string, origin?: string) {
    const url = "http://localhost:3000" + route
        .replace("[mediaType]", "movie").replace("[tmdbId]", "603").replace("[id]", "tmdb-movie-603")
        + "?query=matrix&year=1999&sort=rating&limit=10&role=actor&decade=1990";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (origin) headers.origin = origin;
    return new NextRequest(url, {
        method,
        headers,
        body: method === "GET" ? undefined : JSON.stringify({ query: "matrix", userId: "someone-else" }),
    });
}
const context = { params: Promise.resolve({ id: "tmdb-movie-603", mediaType: "movie", tmdbId: "603" }) };

async function handlersOf(route: string) {
    const file = Object.keys(modules).find((f) => routeOf(f) === route)!;
    const mod = (await modules[file]()) as Record<string, unknown>;
    return METHODS.filter((m) => typeof mod[m] === "function").map((m) => [m, mod[m] as Function] as const);
}

const fetchSpy = vi.fn(() => { touched.push("fetch"); throw new Error("network touched"); });

beforeEach(() => {
    touched.length = 0;
    getServerSession.mockReset();
    isSameOrigin.mockReset().mockReturnValue(true);
    vi.stubGlobal("fetch", fetchSpy);
    fetchSpy.mockClear();
});

describe("API routes: discovery", () => {
    it("finds the route files (a broken glob must not make the checks below pass vacuously)", () => {
        expect(protectedRoutes.length).toBeGreaterThanOrEqual(29);
        expect(protectedRoutes).toContain("/api/search");
        expect(protectedRoutes).toContain("/api/movies/[id]");
        expect(protectedRoutes).toContain("/api/account/delete");
    });

    it("the only routes open without a session are the two meant to be", () => {
        const open = Object.keys(modules).map(routeOf).filter((r) => PUBLIC.has(r)).sort();
        expect(open).toEqual(["/api/auth/[...nextauth]", "/api/email-signin/request"]);
    });
});

describe("API routes: no session -> 401 from the route itself", () => {
    it.each(protectedRoutes)("%s", async (route) => {
        const handlers = await handlersOf(route);
        expect(handlers.length).toBeGreaterThan(0);

        for (const [method, handler] of handlers) {
            touched.length = 0;
            getServerSession.mockResolvedValue(null);

            const res: Response = await handler(makeRequest(route, method), context);

            expect(res.status, `${method} ${route}`).toBe(401);
            expect(touched, `${method} ${route} reached data before checking the session`).toEqual([]);
            // the answer says nothing beyond "not signed in"
            const body = await res.json();
            expect(Object.keys(body), `${method} ${route}`).toEqual(["error"]);
            expect(String(body.error)).toMatch(/^(Not authenticated|Unauthorized)$/);
        }
    });

    it.each(protectedRoutes)("%s - a session without a user id is not a session", async (route) => {
        for (const [method, handler] of await handlersOf(route)) {
            touched.length = 0;
            getServerSession.mockResolvedValue({ user: { email: "ghost@example.com" } });

            const res: Response = await handler(makeRequest(route, method), context);

            expect(res.status, `${method} ${route}`).toBe(401);
            expect(touched, `${method} ${route}`).toEqual([]);
        }
    });
});

describe("API routes: state-changing handlers refuse another origin", () => {
    const mutatingRoutes = protectedRoutes.filter((r) => !READ_ONLY_POST.has(r));

    it.each(mutatingRoutes)("%s", async (route) => {
        const handlers = (await handlersOf(route)).filter(([m]) => MUTATING.has(m));

        for (const [method, handler] of handlers) {
            touched.length = 0;
            getServerSession.mockResolvedValue({ user: { id: "user_1" } });
            isSameOrigin.mockReturnValue(false);

            const res: Response = await handler(makeRequest(route, method, "https://evil.example"), context);

            expect(res.status, `${method} ${route}`).toBe(403);
            expect(touched, `${method} ${route} reached data before checking the origin`).toEqual([]);
        }
    });

    it("the routes exempt from the origin check are exactly the read-only searches", () => {
        // A reminder to whoever edits READ_ONLY_POST: these two only read.
        expect([...READ_ONLY_POST].sort()).toEqual(["/api/people/search", "/api/people/search-tmdb"]);
    });
});
