/**
 * Is Google the authority for the email address in this Google profile?
 *
 * A Google account is identified by its `sub`, and that is what a returning
 * user is matched on. The email claim is only used once: to decide whether
 * a first-time Google sign-in may join an account that already exists for
 * that address. `email_verified` alone is not enough for that — for an
 * address Google does not host it only says the address was confirmed at
 * some point, and the mailbox may have changed hands since.
 *
 * Google is authoritative when it hosts the mailbox itself:
 *   - `@gmail.com` / `@googlemail.com`, or
 *   - a Google Workspace / Cloud Identity account, where the `hd` claim
 *     names the hosted domain and matches the address.
 *
 * Anyone else proves the address the direct way — with the emailed code.
 */
export function isGoogleAuthoritativeForEmail(profile: unknown): boolean {
    if (!profile || typeof profile !== "object") return false;
    const { email, email_verified, hd } = profile as {
        email?: unknown;
        email_verified?: unknown;
        hd?: unknown;
    };

    if (email_verified !== true && email_verified !== "true") return false;
    if (typeof email !== "string") return false;

    const at = email.lastIndexOf("@");
    if (at <= 0) return false;
    const domain = email.slice(at + 1).toLowerCase();

    if (domain === "gmail.com" || domain === "googlemail.com") return true;
    return typeof hd === "string" && hd.length > 0 && hd.toLowerCase() === domain;
}
