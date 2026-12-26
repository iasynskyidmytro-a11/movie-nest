import { NextResponse } from "next/server";
import { appOrigin } from "@/lib/app-url";

/**
 * Does the request come from the app's own pages? Its `Origin` has to be the
 * app's address. A browser sends `Origin` with every request that is not a GET
 * or a HEAD, so a request without one is refused as well. The header is compared
 * as it is: a browser knows one spelling of an address only.
 */
export function isSameOrigin(request: Request): boolean {
    return request.headers.get("origin") === appOrigin();
}

export function forbiddenResponse(): NextResponse {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}
