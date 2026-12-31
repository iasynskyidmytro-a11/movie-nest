import { NextRequest, NextResponse } from "next/server";
import { isSameOrigin, forbiddenResponse } from "@/lib/request-security";
import { readSessionState } from "@/lib/auth/session-state";
import { revokeSession } from "@/lib/auth/sessions";
import { sessionUnauthorized, sessionUnavailable } from "@/lib/auth/session-responses";
import { logError } from "@/lib/log-error";
import { noStore } from "@/lib/no-store";

// Longer than any id this app issues; anything beyond it is not one.
const MAX_ID_LENGTH = 64;

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/**
 * Ends one chosen session of the caller - one of their OTHER sessions.
 *
 *   200 { ok: true } - that session is over
 *   404 - no such session of this user. Somebody else's id and an id that
 *         does not exist get the very same answer: the lookup is always by
 *         id AND owner, so there is nothing to tell them apart with.
 *   409 - the id is the caller's current session. That one ends through
 *         Log out (`DELETE /api/account/sessions/current`, then the cookie
 *         is cleared); ending it here would leave a dead cookie behind.
 *   401 - no valid session; 403 - another origin
 *   503 - it could not be confirmed. Nothing is reported as done.
 *
 * The owner is the caller, taken from their own session cookie. A user id
 * in the request is not read.
 */
export const DELETE = noStore(async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
    if (!isSameOrigin(request)) return forbiddenResponse();

    const state = await readSessionState(request);
    if (state.status === "unavailable") return sessionUnavailable();
    if (state.status !== "valid") return sessionUnauthorized();

    const { id } = await context.params;
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LENGTH) return notFound();

    if (id === state.sessionId) {
        return NextResponse.json(
            { error: "This is your current session. Use Log out to end it." },
            { status: 409 },
        );
    }

    let ended: boolean;
    try {
        ended = await revokeSession(state.userId, id);
    } catch (err) {
        logError("[sessions] the end of a chosen session could not be confirmed", err);
        return sessionUnavailable();
    }
    return ended ? NextResponse.json({ ok: true }) : notFound();
});
