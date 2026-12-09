import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";

// Next.js 16 calls the "middleware" file convention "proxy". A proxy runs on
// the Node.js runtime.

const isProd = process.env.NODE_ENV === "production";
const ALLOWED_ORIGIN = process.env.NEXT_PUBLIC_APP_URL ?? (
    isProd
        ? (() => { throw new Error("[proxy] NEXT_PUBLIC_APP_URL is not set in production"); })()
        : "http://localhost:3000"
);

// API routes that do not require authentication
const PUBLIC_API_ROUTES = [
    "/api/auth",          // NextAuth internals (/api/auth/*)
    "/api/email-signin",  // sign-in by emailed code/link: /api/email-signin/request
];

export async function proxy(req: NextRequest) {
    const { pathname, search, origin } = req.nextUrl

    if (pathname.startsWith('/api/')) {
        // CORS preflight — always allow
        if (req.method === 'OPTIONS') {
            return new NextResponse(null, {
                status: 204,
                headers: {
                    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
                    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
                }
            })
        }

        const isPublicApi = PUBLIC_API_ROUTES.some(p => pathname.startsWith(p));

        if (!isPublicApi) {
            const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
            if (!token) {
                return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
            }
        }

        const res = NextResponse.next()
        res.headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN)
        res.headers.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
        res.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        return res
    }

    // The /transfer page (Import/Export workspace) is not offered in the
    // interface yet, so every way of reaching it (direct URL, links, history,
    // bookmarks) redirects to the library (/nest).
    if (pathname === '/transfer' || pathname.startsWith('/transfer/')) {
        return NextResponse.redirect(new URL('/nest', origin))
    }

    // /login also covers /login/link (prefix match).
    const authOnlyPublicPaths = ['/', '/login']
    const isAuthOnlyPublic = authOnlyPublicPaths.some(p => pathname === p || pathname.startsWith(p + '/'))

    // /signup, /forgot-password, /reset-password, /verify-email and
    // /login/code never reach this point: next.config.js redirects them to
    // /login before this proxy runs.
    //
    // /session-expired is always let through, whatever the cookie. It is the
    // one place that removes a session cookie the server does not accept,
    // and needs no protection: a valid session is sent into the app, none to
    // /login. Gating it would keep exactly the cookies it exists for: one
    // that does not even decode (after a change of NEXTAUTH_SECRET) looks
    // like "no token" here, the visitor would bounce to /login with the
    // cookie in place - and a return from Google, refused while any session
    // cookie is around (lib/auth.ts), could never succeed.
    const allPublicPaths = ['/', '/login', '/terms', '/privacy', '/session-expired']
    const isPublic = allPublicPaths.some(p => pathname === p || pathname.startsWith(p + '/'))

    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET })

    // Redirect authenticated users away from homepage/login
    if (isAuthOnlyPublic && token) {
        return NextResponse.redirect(new URL('/auth/redirect', origin))
    }

    // Redirect unauthenticated users away from protected pages
    if (!isPublic && !token) {
        const loginUrl = new URL('/login', origin)
        loginUrl.searchParams.set('callbackUrl', pathname + search)
        return NextResponse.redirect(loginUrl)
    }

    return NextResponse.next()
}

export const config = {
    matcher: [
        '/api/:path*',
        '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    ],
}
