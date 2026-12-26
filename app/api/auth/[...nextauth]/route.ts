import NextAuth from "next-auth";
import type { NextRequest } from "next/server";
import { authOptions } from "@/lib/auth";
import { gateSignOut } from "@/lib/auth/sign-out-gate";

type Context = { params: Promise<{ nextauth?: string[] }> };

// NextAuth declares its handler as `any`: one function serves the Pages Router
// and the App Router. Called with a route's context it answers a `Response`.
const handler = NextAuth(authOptions) as (request: NextRequest, context: Context) => Promise<Response>;

export { handler as GET };

/**
 * Every NextAuth action goes straight through, with two exceptions: the
 * sign-out action first passes `gateSignOut` (see there for why), and
 * `_log` is answered here. Sign-in, the OAuth and credentials callbacks, the
 * session and CSRF endpoints are not looked at here at all.
 */
export async function POST(request: NextRequest, context: Context) {
    const { nextauth } = await context.params;
    // NextAuth's browser code reports its errors to `_log`, and NextAuth
    // writes what it is sent into the server's log. The endpoint asks for no
    // session, so the text is anybody's: it is accepted and dropped.
    if (nextauth?.[0] === "_log") return new Response();
    if (nextauth?.[0] === "signout") {
        const refusal = await gateSignOut(request);
        if (refusal) return refusal;
    }
    return handler(request, context);
}
