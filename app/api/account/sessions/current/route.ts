import { NextRequest, NextResponse } from "next/server";
import { isSameOrigin, forbiddenResponse } from "@/lib/request-security";
import { readSessionState } from "@/lib/auth/session-state";
import { revokeSession } from "@/lib/auth/sessions";
import { sessionUnauthorized, sessionUnavailable } from "@/lib/auth/session-responses";
import { logError } from "@/lib/log-error";
import { noStore } from "@/lib/no-store";

/**
 * Step 1 of "Log out": ends the caller's own current session on the server.
 * The browser clears its cookie (NextAuth's sign-out) only after this has
 * answered 200 - see `lib/log-out.ts`.
 *
 * NextAuth's own sign-out cannot be that step: when its `signOut` event
 * fails, it still answers as for a success and clears the cookie, while the
 * session row survives and a copy of the cookie keeps working.
 *
 * Which session is ended is not chosen by the caller: it is the one named
 * inside the caller's own session cookie. There is no id in the request.
 *
 *   200 - the session is over (ended now, or it already was)
 *   401 - no session cookie that decodes: there is nothing here to end
 *   503 - it could not be confirmed. The session may still be valid, so
 *         nothing may be reported as signed out.
 */
export const DELETE = noStore(async function DELETE(request: NextRequest) {
    if (!isSameOrigin(request)) return forbiddenResponse();

    const state = await readSessionState(request);
    if (state.status === "none") return sessionUnauthorized();
    if (state.status === "unavailable") return sessionUnavailable();

    if (state.status === "valid") {
        try {
            await revokeSession(state.userId, state.sessionId);
        } catch (err) {
            logError("[sessions] the end of the current session could not be confirmed", err);
            return sessionUnavailable();
        }
    }
    return NextResponse.json({ ok: true });
});
