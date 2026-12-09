import NextAuth from "next-auth";
import type { NextRequest } from "next/server";
import { authOptions } from "@/lib/auth";
import { gateSignOut } from "@/lib/auth/sign-out-gate";

const handler = NextAuth(authOptions);

type Context = { params: Promise<{ nextauth?: string[] }> };

export { handler as GET };

/**
 * Every NextAuth action goes straight through, with one exception: the
 * sign-out action first passes `gateSignOut` (see there for why). Sign-in,
 * the OAuth and credentials callbacks, the session and CSRF endpoints are
 * not looked at here at all.
 */
export async function POST(request: NextRequest, context: Context) {
    const { nextauth } = await context.params;
    if (nextauth?.[0] === "signout") {
        const refusal = await gateSignOut(request);
        if (refusal) return refusal;
    }
    return handler(request, context);
}
