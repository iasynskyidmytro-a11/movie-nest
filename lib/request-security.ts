import { NextResponse } from "next/server";

/**
 * Returns true when the request origin is same-origin or absent.
 * Absent Origin means a non-browser or server-side request — allowed by default.
 * Trusted origin is read from NEXT_PUBLIC_APP_URL (canonical browser-facing URL).
 */
export function isSameOrigin(request: Request): boolean {
    const origin = request.headers.get("origin");
    if (!origin) return true;

    const trusted = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
    if (!trusted) return true; // not configured — allow (dev only; prod validated by env.ts)

    return origin === trusted;
}

export function forbiddenResponse(): NextResponse {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}
