import { NextRequest, NextResponse } from "next/server";
import { readSessionState } from "@/lib/auth/session-state";

/**
 * Stands in front of NextAuth's own sign-out action
 * (`POST /api/auth/signout`), which clears the session cookie whether or
 * not the session was ended on the server: when its `signOut` event fails,
 * NextAuth swallows the failure and answers as for a success. With the
 * database down the session would survive and a copy of the cookie would
 * keep working.
 *
 * The gate only reads, so a forged request cannot set anything off, and
 * NextAuth's own CSRF check still runs before NextAuth does anything:
 *
 *   - the registry cannot be asked: 503. NextAuth is not called, the cookie
 *     stays, the person is still signed in;
 *   - the session is still valid: 409. A valid session ends in one place
 *     only, `DELETE /api/account/sessions/current`, which "Log out" calls
 *     first (`lib/log-out.ts`);
 *   - the session has already ended, or there is none: `null` - NextAuth
 *     checks its CSRF token and clears a cookie that opens nothing any more.
 *
 * So NextAuth's sign-out never ends a session, in any state of the
 * database - it only cleans up after one that has ended.
 */
export async function gateSignOut(request: NextRequest): Promise<NextResponse | null> {
    const state = await readSessionState(request);

    if (state.status === "unavailable") {
        return NextResponse.json(
            { error: "Service temporarily unavailable" },
            { status: 503, headers: { "Retry-After": "30" } },
        );
    }
    if (state.status === "valid") {
        return NextResponse.json(
            { error: "This session is still active. Use Log out in the app." },
            { status: 409 },
        );
    }
    return null;
}
