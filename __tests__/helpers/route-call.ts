import { vi } from "vitest";
import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";

/**
 * For tests that call a route handler directly, with NextAuth's session
 * lookup replaced. The test file says so itself, in its own two lines:
 *
 *     vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
 *     vi.mock("@/lib/auth", () => ({ authOptions: {} }));
 *
 * and then says here who is asking. (Requests that go through the real
 * NextAuth, against a real database: `signed-in-request.ts`.)
 */

export const ORIGIN = "http://localhost:3000";

/** From now on the session lookup answers: this user is signed in. `more` is added to the session's user. */
export const signedInAs = (id: string, more: Record<string, unknown> = {}) =>
    vi.mocked(getServerSession).mockResolvedValue({ user: { id, ...more } } as never);

/** From now on the session lookup answers: nobody is signed in. */
export const notSignedIn = () => vi.mocked(getServerSession).mockResolvedValue(null as never);

/**
 * A request to a route of the app, from its own page: like a browser's, it
 * names its Origin unless it is a GET. With a `body` it carries it as JSON.
 */
export function jsonRequest(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): NextRequest {
    return new NextRequest(`${ORIGIN}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(method === "GET" ? {} : { origin: ORIGIN }), ...headers },
        body:    body === undefined ? undefined : JSON.stringify(body),
    });
}
