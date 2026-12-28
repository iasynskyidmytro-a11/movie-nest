import { signOut } from "next-auth/react";

/**
 * The one way the app signs a person out. Runs in the browser.
 *
 *   1. The server ends the session - or, for "sign out from all devices",
 *      every session of the account. If that fails (the database does not
 *      answer, the network is down) nothing is cleared, and the caller
 *      tells the person what is known.
 *   2. Only after it confirmed that, NextAuth clears the cookie and the
 *      browser leaves the page.
 *
 * The order is the point: NextAuth's `signOut()` alone clears the cookie
 * whether or not the session was ended on the server, and a session that
 * was not ended keeps working for anyone holding a copy of the cookie. So
 * nothing else in the app may call `signOut()` (a test keeps it that way:
 * `__tests__/integration/log-out-paths.test.ts`), and the server's sign-out
 * gate refuses a session that is still valid (`lib/auth/sign-out-gate.ts`).
 * Deleting the account does not come through here: its own answer already
 * removes the cookie.
 */
export type LogOutResult =
    | { ok: true }
    | { ok: false; reason: "unavailable" | "network" };

/**
 *   ok            - every session is over; the browser is on its way to /login
 *   session-ended - the caller's own session turned out to be over already.
 *                   Nothing could be done in its name, so this is NOT "all
 *                   devices signed out"; the browser is on its way to /login
 *                   through the place that removes a dead cookie
 *   unconfirmed   - a 503, anything unexpected, or no answer at all. The
 *                   outcome is NOT known: the request may have been carried
 *                   out, or may still be carried out a moment later. Nothing
 *                   was cleared. The caller re-reads the state before saying
 *                   anything about it.
 */
export type LogOutEverywhereResult =
    | { ok: true }
    | { ok: false; reason: "session-ended" | "unconfirmed" };

const END_SESSION_URL      = "/api/account/sessions/current";
const END_ALL_SESSIONS_URL = "/api/account/sessions";

// Where a session that the server no longer accepts gets its cookie removed.
const SESSION_EXPIRED_PATH = "/session-expired";

// "Sign out from all devices" always ends on the sign-in page.
const AFTER_SIGN_OUT_EVERYWHERE = "/login";

/**
 * Sends the browser to the route for a session the server did not accept.
 * That route decides by itself: an ended session loses its cookie and lands
 * on /login, one that merely could not be checked keeps it - so going there
 * never signs anybody out by mistake. It answers with a Set-Cookie and a
 * redirect, so this must be a real page load, not a client-side navigation.
 */
export function leaveThroughSessionExpired(): void {
    window.location.assign(new URL(SESSION_EXPIRED_PATH, window.location.origin).href);
}

/**
 * What a page says about a `401` when it stays open and offers the way above
 * as a "Sign in" button. It does not say that the session has ended: the same
 * `401` comes while the database is down.
 */
export const SESSION_REFUSED_MESSAGE = "We couldn't verify your session. Sign in again to continue.";

export async function logOut(callbackUrl: string): Promise<LogOutResult> {
    let response: Response;
    try {
        response = await fetch(END_SESSION_URL, { method: "DELETE" });
    } catch {
        return { ok: false, reason: "network" };
    }

    // 401 = the server sees no session in this browser at all: there is
    // nothing to end, only a leftover cookie to clear. Everything else that
    // is not a success (503 above all) means the session may still be valid.
    if (!response.ok && response.status !== 401) {
        return { ok: false, reason: "unavailable" };
    }

    try {
        await signOut({ callbackUrl });
    } catch {
        // The session is over on the server; only the cookie is left, and
        // it opens nothing.
        leaveThroughSessionExpired();
    }
    return { ok: true };
}

/**
 * "Sign out from all devices": every session of the account, this one
 * included, then the sign-in page.
 */
export async function logOutEverywhere(): Promise<LogOutEverywhereResult> {
    let response: Response;
    try {
        response = await fetch(END_ALL_SESSIONS_URL, { method: "DELETE" });
    } catch {
        // The request may or may not have reached the server.
        return { ok: false, reason: "unconfirmed" };
    }

    if (response.status === 401) {
        leaveThroughSessionExpired();
        return { ok: false, reason: "session-ended" };
    }
    if (!response.ok) {
        return { ok: false, reason: "unconfirmed" };
    }

    try {
        await signOut({ callbackUrl: AFTER_SIGN_OUT_EVERYWHERE });
    } catch {
        leaveThroughSessionExpired();
    }
    return { ok: true };
}
