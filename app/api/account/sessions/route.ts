import { NextRequest, NextResponse } from "next/server";
import { isSameOrigin, forbiddenResponse } from "@/lib/request-security";
import { readSessionState } from "@/lib/auth/session-state";
import { listActiveSessions, revokeAllSessions, storeErrorKind } from "@/lib/auth/sessions";
import { sessionUnauthorized, sessionUnavailable } from "@/lib/auth/session-responses";
import { noStore } from "@/lib/no-store";

/**
 * The caller's own active sessions.
 *
 *   200 { count, sessions: [{ id, os, browser, createdAt, lastActiveAt, isCurrent }] }
 *   401 - no valid session
 *   503 - the registry could not be asked
 *
 * Whose sessions, and which of them is the current one, come from the
 * caller's own session cookie (decoded by NextAuth, checked against the
 * registry) - never from anything the request says. Sessions past the 30
 * days or the 14 days are left out whether or not their rows were cleaned
 * up yet. `count` is the length of the list: one query, not two.
 *
 * An `id` is only a handle for ending that session
 * (`DELETE /api/account/sessions/[id]`). It opens nothing by itself: it
 * means something only inside the encrypted session token.
 */
export const GET = noStore(async function GET(request: NextRequest) {
    const state = await readSessionState(request);
    if (state.status === "unavailable") return sessionUnavailable();
    if (state.status !== "valid") return sessionUnauthorized();

    let sessions;
    try {
        sessions = await listActiveSessions(state.userId, state.sessionId);
    } catch (err) {
        console.error(`[sessions] the sessions of an account could not be listed (${storeErrorKind(err)})`);
        return sessionUnavailable();
    }

    return NextResponse.json(
        {
            count:    sessions.length,
            sessions: sessions.map((session) => ({
                id:           session.id,
                os:           session.os,
                browser:      session.browser,
                createdAt:    session.createdAt.toISOString(),
                lastActiveAt: session.lastActiveAt.toISOString(),
                isCurrent:    session.current,
            })),
        },
        { headers: { "Cache-Control": "no-store" } },
    );
});

/**
 * "Sign out from all devices": ends every session of the caller, the
 * current one included.
 *
 *   200 { ok: true } - all of them are over
 *   401 - no valid session; 403 - another origin
 *   503 - it could not be confirmed. Nothing is reported as done.
 *
 * It does not touch the cookie. After a 200 the caller's own cookie names a
 * session that no longer exists; the browser then clears it through
 * NextAuth's sign-out, which lets an ended session through
 * (`lib/auth/sign-out-gate.ts`).
 */
export const DELETE = noStore(async function DELETE(request: NextRequest) {
    if (!isSameOrigin(request)) return forbiddenResponse();

    const state = await readSessionState(request);
    if (state.status === "unavailable") return sessionUnavailable();
    if (state.status !== "valid") return sessionUnauthorized();

    try {
        await revokeAllSessions(state.userId);
    } catch (err) {
        console.error(`[sessions] the end of all sessions of an account could not be confirmed (${storeErrorKind(err)})`);
        return sessionUnavailable();
    }
    return NextResponse.json({ ok: true });
});
