/**
 * Browser-side holder for a Google sign-in that is waiting for the email
 * address to be confirmed (server side: `lib/auth/google-pending.ts`).
 *
 * The token arrives as a URL parameter on /login and is kept in
 * localStorage, not sessionStorage, because the emailed "Sign in" link
 * opens in a new tab of the same browser that must be able to hand the
 * token over too. It never leaves this browser any other way, and on its
 * own it opens nothing: the server links the Google account only together
 * with a redeemed code or link for the same mailbox.
 *
 * Storage can be unavailable (private mode, blocked site data); every
 * access is guarded and the sign-in works without it - Google is then just
 * not linked this time.
 */
const KEY = "movie-nest:pending-google-link";
const TTL_MS = 15 * 60 * 1000; // matches GOOGLE_PENDING_TTL_MS on the server

export function savePendingGoogleLink(token: string): void {
    try {
        window.localStorage.setItem(KEY, JSON.stringify({ token, expiresAt: Date.now() + TTL_MS }));
    } catch {
        // storage unavailable — nothing to do
    }
}

export function readPendingGoogleLink(): string | null {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { token?: unknown; expiresAt?: unknown };
        if (typeof parsed.token !== "string" || typeof parsed.expiresAt !== "number" || parsed.expiresAt < Date.now()) {
            window.localStorage.removeItem(KEY);
            return null;
        }
        return parsed.token;
    } catch {
        return null;
    }
}

export function clearPendingGoogleLink(): void {
    try {
        window.localStorage.removeItem(KEY);
    } catch {
        // storage unavailable — nothing to do
    }
}
