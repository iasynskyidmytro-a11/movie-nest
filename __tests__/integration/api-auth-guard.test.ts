import { describe, it, expect, vi, beforeEach } from "vitest";
import { API_ROUTES, handlersOf, requestTo, ROUTE_CONTEXT, touched, fetchOutOfReach } from "../helpers/api-route-walk";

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
 */

// ── what must NOT be reached without a session ──────────────────────────────
const { getServerSession, isSameOrigin } = vi.hoisted(() => ({
    getServerSession: vi.fn(),
    isSameOrigin:     vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
// Open here, so that the checks below also hold for the routes of the folder
// import once it is opened. Closed, as they are in the app, they answer 404 to
// everybody (`folder-import-closed.test.ts`).
vi.mock("@/lib/folder-import", () => ({ FOLDER_IMPORT_OPEN: true }));
vi.mock("@/lib/request-security", () => ({
    isSameOrigin,
    forbiddenResponse: () =>
        new Response('{"error":"Forbidden"}', { status: 403, headers: { "Content-Type": "application/json" } }),
}));
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: async () => null }));
vi.mock("@/lib/mail-budget", () => ({ reserveEmail: async () => null }));
// The caller's network address is not what these tests are about.
vi.mock("@/lib/client-ip", () => ({ ipLimitKey: (scope: string) => ({ scope, id: "203.0.113.7" }) }));
// Any use of the database is written to `touched` and fails loudly - and so
// is any use of the network (`fetchOutOfReach`, below).
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("../helpers/api-route-walk")).prismaOutOfReach }));

// Public on purpose: NextAuth's own endpoints, the "send me a sign-in code"
// request (it is how a visitor without a session gets one) and the health check
// (a host and a monitor have no session; it says only whether the database answers).
const PUBLIC = new Set(["/api/auth/[...nextauth]", "/api/email-signin/request", "/api/health"]);

// POST is used only to carry a query in the body; nothing is written, so no
// origin check is needed. Anything added here must really be read-only.
const READ_ONLY_POST = new Set(["/api/people/search", "/api/people/search-tmdb"]);

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const protectedRoutes = API_ROUTES.filter((r) => !PUBLIC.has(r));

beforeEach(() => {
    touched.length = 0;
    getServerSession.mockReset();
    isSameOrigin.mockReset().mockReturnValue(true);
    vi.stubGlobal("fetch", fetchOutOfReach);
});

describe("API routes: discovery", () => {
    it("finds the route files (a broken glob must not make the checks below pass vacuously)", () => {
        expect(protectedRoutes.length).toBeGreaterThanOrEqual(29);
        expect(protectedRoutes).toContain("/api/search");
        expect(protectedRoutes).toContain("/api/movies/[id]");
        expect(protectedRoutes).toContain("/api/account/delete");
    });

    it("the only routes open without a session are the three meant to be", () => {
        const open = API_ROUTES.filter((r) => PUBLIC.has(r));
        expect(open).toEqual(["/api/auth/[...nextauth]", "/api/email-signin/request", "/api/health"]);
    });
});

describe("API routes: no session -> 401 from the route itself", () => {
    it.each(protectedRoutes)("%s", async (route) => {
        const handlers = await handlersOf(route);
        expect(handlers.length).toBeGreaterThan(0);

        for (const [method, handler] of handlers) {
            touched.length = 0;
            getServerSession.mockResolvedValue(null);

            const res = await handler(requestTo(route, method), ROUTE_CONTEXT);

            expect(res.status, `${method} ${route}`).toBe(401);
            expect(touched, `${method} ${route} reached data before checking the session`).toEqual([]);
            // the answer says nothing beyond "not signed in"
            const body = (await res.json()) as { error?: unknown };
            expect(Object.keys(body), `${method} ${route}`).toEqual(["error"]);
            expect(String(body.error)).toMatch(/^(Not authenticated|Unauthorized)$/);
        }
    });

    it.each(protectedRoutes)("%s - a session without a user id is not a session", async (route) => {
        for (const [method, handler] of await handlersOf(route)) {
            touched.length = 0;
            getServerSession.mockResolvedValue({ user: { email: "ghost@example.com" } });

            const res = await handler(requestTo(route, method), ROUTE_CONTEXT);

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

            const res = await handler(requestTo(route, method, "https://evil.example"), ROUTE_CONTEXT);

            expect(res.status, `${method} ${route}`).toBe(403);
            expect(touched, `${method} ${route} reached data before checking the origin`).toEqual([]);
        }
    });

    it("the routes exempt from the origin check are exactly the read-only searches", () => {
        // A reminder to whoever edits READ_ONLY_POST: these two only read.
        expect([...READ_ONLY_POST].sort()).toEqual(["/api/people/search", "/api/people/search-tmdb"]);
    });
});
