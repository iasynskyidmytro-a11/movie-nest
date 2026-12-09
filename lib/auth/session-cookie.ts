import type { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";

/**
 * Is this one of the cookies NextAuth reads its session token from?
 *
 * NextAuth does not look for one cookie by its exact name. Its
 * `SessionStore` (`next-auth/core/lib/cookie.js`) collects EVERY cookie
 * whose name STARTS WITH the session cookie's name and joins their values -
 * that is how a token split into `.0`, `.1`, ... chunks is put together.
 * So to NextAuth `next-auth.session-token.x` or `next-auth.session-token-old`
 * is (part of) the session token just as much as the plain name is, and it
 * has to be the same thing here: a narrower test would let a token in a
 * renamed cookie past the checks below while NextAuth still used it, and
 * would leave such a cookie behind when the others are removed.
 *
 * Two starts: plain over http, `__Secure-` prefixed over https. Both are
 * tested whichever of them this deployment uses. NextAuth's other cookies
 * (`...csrf-token`, `...callback-url`, `...state`, `...pkce.code_verifier`,
 * `...nonce`) do not start with either.
 */
const SESSION_COOKIE_STARTS = ["next-auth.session-token", "__Secure-next-auth.session-token"];

export const isSessionCookie = (name: string): boolean =>
    SESSION_COOKIE_STARTS.some((start) => name.startsWith(start));

/**
 * Tells the browser to drop every session cookie this request carried.
 *
 * Only for a response that follows a CONFIRMED end of the session on the
 * server (it was found ended, or the account was just deleted). Clearing the
 * cookie of a session that is still valid would look like a sign-out while a
 * copy of the cookie keeps working.
 */
export function clearSessionCookies(request: NextRequest, response: NextResponse): void {
    for (const cookie of request.cookies.getAll()) {
        if (!isSessionCookie(cookie.name)) continue;
        response.cookies.set({
            name:     cookie.name,
            value:    "",
            path:     "/",
            maxAge:   0,
            httpOnly: true,
            sameSite: "lax",
            // Browsers refuse to touch a `__Secure-` cookie unless the
            // instruction itself is marked Secure.
            secure:   cookie.name.startsWith("__Secure-"),
        });
    }
}

/**
 * Does the current request carry a session cookie - any cookie NextAuth
 * would read its session token from (`isSessionCookie`), whatever is inside
 * it?
 *
 * Deliberately not "a session": nothing is decoded and the registry is not
 * asked. It is for the one place that must not go ahead while such a cookie
 * is around at all (the return from Google, see `lib/auth.ts`); what the
 * cookie is worth is then decided where it always is, in /session-expired.
 *
 * Reads the request through `next/headers`, so it works only inside a
 * request. Outside of one it throws - on purpose: not being able to look
 * must not read as "there is none".
 */
export async function requestCarriesSessionCookie(): Promise<boolean> {
    return (await cookies()).getAll().some((cookie) => isSessionCookie(cookie.name) && cookie.value !== "");
}
