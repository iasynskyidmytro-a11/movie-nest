import { NextResponse } from "next/server";

/**
 * The two refusals every session-management route gives, in one place so
 * they cannot drift apart:
 *
 *   401 - there is no valid session: no cookie, or the session has ended;
 *   503 - the session registry could not be asked (or could not confirm a
 *         change). Nothing was changed, nothing has ended, and the caller
 *         may simply try again. Never a 401 for this case: a client must be
 *         able to tell "signed out" from "try again in a minute".
 */
export const sessionUnauthorized = () =>
    NextResponse.json({ error: "Unauthorized" }, { status: 401 });

export const sessionUnavailable = () =>
    NextResponse.json(
        { error: "Service temporarily unavailable" },
        { status: 503, headers: { "Retry-After": "30" } },
    );
