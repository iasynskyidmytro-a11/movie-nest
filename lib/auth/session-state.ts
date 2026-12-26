import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { getToken } from "next-auth/jwt";
import { checkSession } from "@/lib/auth/sessions";

/**
 * What the server makes of the session cookie of the current request, told
 * apart more finely than `getServerSession` can.
 *
 * `getServerSession` answers "nobody" both for a session that has ended and
 * for one that could not be checked because the database did not answer.
 * Those two must be treated differently in a few places - a session that
 * has ended loses its cookie, one that could not be checked keeps it - and
 * those places ask here:
 *
 *   none        - no session cookie, or it does not decode
 *   invalid     - it decodes, but the session has ended for good (revoked,
 *                 expired, the account is gone, or the token was issued
 *                 before the registry existed and names no session)
 *   unavailable - the registry could not be asked: access must be refused,
 *                 the cookie must be left alone
 *   valid       - with the ids
 *
 * This is also the only place that reads the session id out of the token.
 * It is decoded with NextAuth's own `getToken` - the cookie's content is
 * never trusted without that - and the id never goes onto the session
 * object, so it does not reach the browser.
 *
 * Everything else learns who is signed in through `getSessionUserId()` or
 * `requireUserId()` (`lib/auth/require-user.ts`), which ask the same
 * registry. Use this only where the difference matters.
 */
export type SessionState =
    | { status: "none" }
    | { status: "invalid" }
    | { status: "unavailable" }
    | { status: "valid"; userId: string; sessionId: string };

export async function readSessionState(request?: NextRequest): Promise<SessionState> {
    const all = request ? request.cookies.getAll() : (await cookies()).getAll();
    const jar: Record<string, string> = {};
    for (const cookie of all) jar[cookie.name] = cookie.value;

    // No headers are handed over: `getToken` would otherwise also accept a
    // token from an `Authorization: Bearer` header. `getServerSession` reads
    // the cookie only, and this must not be more generous.
    const token = await getToken({
        req:    { headers: {}, cookies: jar } as unknown as NextRequest,
        secret: process.env.NEXTAUTH_SECRET,
    });
    if (!token) return { status: "none" };

    const check = await checkSession(token.sid, token.id);
    if (check.status !== "valid") return { status: check.status };
    return { status: "valid", userId: token.id, sessionId: token.sid as string };
}
