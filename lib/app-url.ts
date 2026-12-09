/**
 * Canonical browser-facing origin for links that leave the app (emails).
 * `NEXTAUTH_URL` / `NEXT_PUBLIC_APP_URL` are required in production
 * (`lib/env.ts`); the request origin is only a local-development fallback.
 */
export function appBaseUrl(fallbackOrigin: string): string {
    return (
        process.env.NEXTAUTH_URL ??
        process.env.NEXT_PUBLIC_APP_URL ??
        fallbackOrigin
    ).replace(/\/$/, "");
}
