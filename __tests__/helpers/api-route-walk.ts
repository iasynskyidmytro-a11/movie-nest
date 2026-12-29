import { vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Every route file under `app/api`, found on the file system - for the
 * checks that must hold for all of them (`api-auth-guard.test.ts`,
 * `api-cache-guard.test.ts`) and for the routes of the closed folder import
 * (`folder-import-closed.test.ts`). A route added later is walked without
 * touching a test.
 *
 * The route modules are loaded for real. What they would reach is replaced
 * by the test file itself, in its own `vi.mock` lines; the lists of
 * exceptions stay in the test files too.
 */

const modules = import.meta.glob("../../app/api/**/route.ts");
const fileOf = new Map(Object.keys(modules).map((file) => [file.replace("../../app", "").replace(/\/route\.ts$/, ""), file]));

/** The routes by their address, sorted: "/api/movies/[id]". */
export const API_ROUTES = [...fileOf.keys()].sort();

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type RouteHandler = (request: NextRequest, context: unknown) => Promise<Response>;

/** The HTTP methods a route file exports, each with its handler. Loads the route module. */
export async function handlersOf(route: string): Promise<Array<readonly [string, RouteHandler]>> {
    const mod = (await modules[fileOf.get(route)!]()) as Record<string, unknown>;
    return METHODS.filter((method) => typeof mod[method] === "function").map((method) => [method, mod[method] as RouteHandler] as const);
}

/**
 * A request that fits any route: the placeholders of its address filled in,
 * a query string and (not for GET) a JSON body with what the handlers look
 * for - and a user id that is not the caller's, which none of them may use.
 */
export function requestTo(route: string, method: string, origin?: string): NextRequest {
    const url = "http://localhost:3000" + route
        .replace("[mediaType]", "movie").replace("[tmdbId]", "603").replace("[id]", "tmdb-movie-603")
        + "?query=matrix&year=1999&sort=rating&limit=10&role=actor&decade=1990";
    return new NextRequest(url, {
        method,
        headers: { "Content-Type": "application/json", ...(origin ? { origin } : {}) },
        body: method === "GET" ? undefined : JSON.stringify({ query: "matrix", userId: "someone-else" }),
    });
}

/** The second argument of a handler: the same placeholders as in `requestTo`. */
export const ROUTE_CONTEXT = { params: Promise.resolve({ id: "tmdb-movie-603", mediaType: "movie", tmdbId: "603" }) };

/** What a handler reached of the database or the network. A test empties it before a request. */
export const touched: string[] = [];

/** Stands in for the Prisma client: any use is written to `touched` and fails loudly. */
export const prismaOutOfReach = new Proxy({}, {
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
});

/** Stands in for `fetch` (`vi.stubGlobal("fetch", fetchOutOfReach)`): the same for the network. */
export const fetchOutOfReach = vi.fn(() => {
    touched.push("fetch");
    throw new Error("network touched");
});
