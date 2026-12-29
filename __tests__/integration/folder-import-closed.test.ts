import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { encode } from "next-auth/jwt";
import { ORIGIN, signedInAs, notSignedIn, jsonRequest } from "../helpers/route-call";
import { API_ROUTES, handlersOf, ROUTE_CONTEXT, touched, fetchOutOfReach } from "../helpers/api-route-walk";

/**
 * The folder import is switched off (`lib/folder-import.ts`), and the server
 * itself refuses it: a direct request of a signed-in person starts nothing
 * and writes nothing - neither the counter of the request limit nor the
 * activity of the session, which the session check records.
 *
 * The switch is the real one here. What the import does when it is open is
 * tested in `bulk-import.test.ts` and `bulk-import-preview.test.ts`.
 */

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/rate-limit", () => ({ limitRefusal: vi.fn(async () => null) }));
// Any use of the database is written to `touched` and fails loudly - and so
// is any use of the network (`fetchOutOfReach`, below).
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("../helpers/api-route-walk")).prismaOutOfReach }));

import { limitRefusal } from "@/lib/rate-limit";
import { proxy } from "@/proxy";

const SECRET = "test-secret-32-chars-long-enough!";
const EVIL = "https://evil.example";

// Found on the file system: a route added to the import later is walked too.
const importRoutes = API_ROUTES.filter((route) => route.startsWith("/api/movies/bulk-import"));

/** A request that both routes accept while the import is open. */
const importRequest = (method: string, route: string, headers: Record<string, string> = {}) =>
    jsonRequest(method, route, method === "GET" ? undefined : { items: [{ title: "The Matrix", year: 1999, destination: "nest" }] }, headers);

async function expectClosed(response: Response, request: NextRequest, key: string) {
    expect(response.status, key).toBe(404);
    expect(await response.json(), key).toEqual({ error: "Not found" });
    expect(response.headers.get("Cache-Control"), key).toBe("no-store, no-transform");

    expect(touched, `${key} reached the database or the network`).toEqual([]);
    expect(getServerSession, `${key} asked for the session`).not.toHaveBeenCalled();
    expect(limitRefusal, `${key} counted the request`).not.toHaveBeenCalled();
    expect(request.bodyUsed, `${key} read the body`).toBe(false);
}

beforeEach(() => {
    vi.clearAllMocks();
    touched.length = 0;
    vi.stubGlobal("fetch", fetchOutOfReach);
    vi.stubEnv("NEXTAUTH_SECRET", SECRET);
    vi.stubEnv("NEXTAUTH_URL", ORIGIN);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe("the folder import is closed on the server", () => {
    it("finds both routes and their handlers (a broken glob must not make the checks below pass vacuously)", async () => {
        expect(importRoutes).toEqual(expect.arrayContaining(["/api/movies/bulk-import", "/api/movies/bulk-import/preview"]));
        for (const route of importRoutes) expect((await handlersOf(route)).length, route).toBeGreaterThan(0);
    });

    describe.each(importRoutes)("%s", (route) => {
        it.each([
            ["a signed-in person, from the app's own page", () => signedInAs("user_1"), ORIGIN],
            ["a signed-in person, from another origin", () => signedInAs("user_1"), EVIL],
            ["nobody signed in", () => notSignedIn(), ORIGIN],
        ])("%s: 404, and nothing was asked, counted or read", async (_who, session, origin) => {
            for (const [method, handler] of await handlersOf(route)) {
                vi.clearAllMocks();
                session();
                const request = importRequest(method, route, { origin });

                await expectClosed(await handler(request, ROUTE_CONTEXT), request, `${method} ${route}`);
            }
        });

        it("a request with a good session cookie, through the real proxy: passed on, then the same 404", async () => {
            const token = await encode({ token: { id: "user_1", sub: "user_1", sid: "sess_1" }, secret: SECRET });

            for (const [method, handler] of await handlersOf(route)) {
                vi.clearAllMocks();
                signedInAs("user_1");
                const request = importRequest(method, route, { cookie: `next-auth.session-token=${token}` });

                const passed = await proxy(request);

                expect(passed.headers.get("x-middleware-next"), `${method} ${route}`).toBe("1");
                await expectClosed(await handler(request, ROUTE_CONTEXT), request, `${method} ${route}`);
            }
        });
    });
});
