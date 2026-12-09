import { NextRequest, NextResponse } from "next/server";
import { readSessionState } from "@/lib/auth/session-state";
import { clearSessionCookies } from "@/lib/auth/session-cookie";

const UNAVAILABLE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Movie Nest - temporarily unavailable</title>
</head>
<body style="font-family:system-ui,sans-serif;background:#121212;color:#e4e4e7;max-width:32rem;margin:18vh auto;padding:0 1.25rem;line-height:1.5">
<h1 style="font-size:1.25rem;margin:0 0 .75rem">Movie Nest is temporarily unavailable</h1>
<p>We could not check your session just now. Please try again in a minute.</p>
<p><a href="/nest" style="color:#fbbf24">Try again</a></p>
</body>
</html>`;

/**
 * Where a request lands when it carries a session cookie the server did
 * not accept (`lib/auth/require-user.ts`, the `(app)` layout). Three
 * outcomes:
 *
 *   - the session has ended (revoked, expired, account deleted, or a token
 *     from before the session registry): the cookie is deleted and the
 *     visitor goes to /login. Needed because the proxy cannot tell - it only
 *     decodes the cookie - so without this stop such a visitor would bounce
 *     between /login ("you are signed in, go to the app") and the app ("you
 *     are not, go to /login");
 *   - the session could not be checked because the database did not answer:
 *     503 and nothing else. The cookie stays, so a session that is still
 *     valid works again once the database is back. The page does not say
 *     "you are still signed in": that is exactly what could not be found
 *     out;
 *   - the session is valid after all: back to the app. The URL therefore
 *     cannot be used to sign somebody out from another site.
 */
export async function GET(request: NextRequest) {
    const state = await readSessionState(request);
    if (state.status === "valid") {
        return redirectWithinSite("/auth/redirect");
    }
    if (state.status === "unavailable") {
        return new NextResponse(UNAVAILABLE_PAGE, {
            status:  503,
            headers: {
                "Content-Type":  "text/html; charset=utf-8",
                "Retry-After":   "30",
                "Cache-Control": "no-store",
            },
        });
    }

    const response = redirectWithinSite("/login");
    clearSessionCookies(request, response);
    return response;
}

/**
 * A redirect to a page of this site, written as a relative `Location`.
 *
 * Deliberately not an absolute address: `request.nextUrl.origin` is the
 * host and port the SERVER listens on, with a scheme taken from the
 * client's `X-Forwarded-Proto`. Behind a reverse proxy that is an internal
 * address the visitor cannot open (e.g. `http://localhost:<port>/login`),
 * and no header of the request (`Host`, `X-Forwarded-Host`,
 * `X-Forwarded-Proto`) may be trusted to supply a better one. The browser
 * resolves a relative `Location` against the address it really used,
 * whatever stands in front of the app.
 *
 * The two paths are constants. Nothing of the request - no header, no part
 * of its URL - reaches the answer, so this address cannot be made to send
 * anybody to another site.
 *
 * `NextResponse.redirect()` is not used: it accepts absolute URLs only.
 * The status is the one it would have sent (307).
 */
function redirectWithinSite(path: "/login" | "/auth/redirect"): NextResponse {
    return new NextResponse(null, { status: 307, headers: { Location: path } });
}
