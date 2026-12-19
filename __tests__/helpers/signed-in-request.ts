import { AsyncLocalStorage } from "async_hooks";
import { createRequire } from "module";
import { NextRequest } from "next/server";
import { encode } from "next-auth/jwt";
import { createSession } from "@/lib/auth/sessions";

/**
 * Requests of a signed-in browser, for route handlers that ask NextAuth who
 * is signed in (`getServerSession(authOptions)`) - with nothing of the
 * sign-in replaced. The session cookie is made with NextAuth's own encoder,
 * NextAuth decodes it, and the app's `session` callback asks the session
 * registry in the database whether that session is still good.
 *
 * One thing has to be stood in for. NextAuth reads the cookies of "the
 * current request" from `next/headers`, which works only inside a running
 * Next.js server. While `startBrowserRequests` is in force that module is
 * replaced - in Node's module cache, where the library's own `require` finds
 * it - by one that hands out the request the test is sending.
 *
 * `signIn` writes to the session registry, so a file that uses it replaces
 * `@/lib/prisma` with the test database (`__tests__/helpers/test-database.ts`).
 */

export const ORIGIN = "http://localhost:3000";
const SECRET = "test-secret-32-chars-long-enough!";
const ENVIRONMENT = { NEXTAUTH_SECRET: SECRET, NEXTAUTH_URL: ORIGIN, NEXT_PUBLIC_APP_URL: ORIGIN };
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0";

// Each request carries itself: two sent at the same moment do not mix.
const current = new AsyncLocalStorage<NextRequest>();
const nextHeaders = {
    headers: async () => current.getStore()?.headers ?? new Headers(),
    cookies: async () => ({ getAll: () => current.getStore()?.cookies.getAll() ?? [] }),
};

const nodeRequire = createRequire(import.meta.url);
const NEXT_HEADERS_FILE = nodeRequire.resolve("next/headers");

/** Call in `beforeAll`; the function it returns puts everything back (`afterAll`). */
export function startBrowserRequests(): () => void {
    const moduleBefore = nodeRequire.cache[NEXT_HEADERS_FILE];
    nodeRequire.cache[NEXT_HEADERS_FILE] = { id: NEXT_HEADERS_FILE, filename: NEXT_HEADERS_FILE, loaded: true, exports: nextHeaders } as unknown as NodeJS.Module;

    const environmentBefore: Record<string, string | undefined> = {};
    for (const [name, value] of Object.entries(ENVIRONMENT)) {
        environmentBefore[name] = process.env[name];
        process.env[name] = value;
    }

    return () => {
        if (moduleBefore) nodeRequire.cache[NEXT_HEADERS_FILE] = moduleBefore;
        else delete nodeRequire.cache[NEXT_HEADERS_FILE];
        for (const [name, value] of Object.entries(environmentBefore)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    };
}

/**
 * The cookie a browser holds for that session of that user - made with
 * NextAuth's own encoder. Without a `sessionId`: a token from before the
 * session registry, which names no session.
 */
export const sessionCookie = async (user: { id: string; email?: string }, sessionId?: string) =>
    `next-auth.session-token=${await encode({ token: { id: user.id, sub: user.id, email: user.email, ...(sessionId ? { sid: sessionId } : {}) }, secret: SECRET })}`;

/** Signs that user in on one more browser: a session in the registry, and the cookie the browser then holds. */
export async function signIn(user: { id: string; email?: string }, userAgent = USER_AGENT): Promise<{ id: string; cookie: string }> {
    const { id } = await createSession(user.id, userAgent);
    return { id, cookie: await sessionCookie(user, id) };
}

/**
 * A request from that browser, from the app's own pages. `call` hands it to
 * the route handler - also to one that takes the `[id]` of its address as a
 * second argument: `(request) => handler(request, at(id))`. With a `body`
 * it is a JSON request. A GET carries no Origin, as in a browser.
 */
export function send(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    cookie: string,
    call: (request: NextRequest) => Promise<Response>,
    body?: unknown,
): Promise<Response> {
    const request = new NextRequest(`${ORIGIN}${path}`, {
        method,
        headers: {
            cookie,
            ...(method === "GET" ? {} : { origin: ORIGIN }),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return current.run(request, () => call(request));
}

/** What a route handler takes as its second argument when its address ends in an `[id]`. */
export const at = (id: string) => ({ params: Promise.resolve({ id }) });

/** The status and the JSON body of what was answered. `Body` is what the test expects to read there. */
export async function answer<Body = Record<string, unknown>>(sent: Promise<Response>): Promise<{ status: number; body: Body }> {
    const res = await sent;
    return { status: res.status, body: await res.json() };
}
