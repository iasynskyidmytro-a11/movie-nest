import type { SessionInvalidReason } from "@/lib/auth/sessions";

/**
 * Thrown by the `session` callback (`lib/auth.ts`) to turn away a session
 * that has ended for good.
 *
 * The session token is a JWT and cannot be deleted from a browser by the
 * server. What the server keeps is a registry of sessions
 * (`lib/auth/sessions.ts`): every read of the session asks it, and when the
 * session is not good any more - revoked, expired, idle too long, the
 * account deleted, or a token that names no session at all - the callback
 * throws this. NextAuth answers a throw there with "no session" and, where
 * it can write cookies (`/api/auth/session`), deletes the session cookie.
 *
 * It must NOT be thrown when the registry merely could not be asked:
 * NextAuth would delete the cookie of a perfectly valid session. That case
 * returns an empty session instead (see the callback).
 */
export class SessionRevokedError extends Error {
    constructor(reason: SessionInvalidReason) {
        super(`Session revoked: ${reason}`);
        this.name = "SessionRevokedError";
    }
}
