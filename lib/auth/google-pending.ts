import { prisma } from "@/lib/prisma";
import { normalizeEmail } from "@/lib/utils";
import { signToken, readTokenSubject, verifyToken } from "@/lib/auth/signed-token";

/**
 * "Google signed this person in, but Google is not the authority for the
 * address" — see `google-authority.ts`. Before such a Google account (`sub`)
 * may create an account or join an existing one, the address is proven the
 * direct way: with the emailed sign-in code.
 *
 * Between the Google callback and the code there is no session, so the
 * pending Google identity travels in a signed, stateless token:
 * `sub` as the subject, bound to the normalized address, 15 minutes.
 *
 * Where the token lives matters:
 *
 *   - It stays in the BROWSER that went through Google (URL parameter →
 *     localStorage) and is handed over together with the code or the link
 *     token when the sign-in is redeemed.
 *   - It is never put into the email. If the emailed link carried it, the
 *     owner of the mailbox — pressing "Sign in" in an email they did not
 *     ask for — would link a stranger's Google account to their own.
 *
 * So linking takes both: the browser that holds the Google sign-in, and
 * proof of the mailbox. Either alone links nothing.
 */
export const GOOGLE_PENDING_TTL_MS = 15 * 60 * 1000;

const PURPOSE = "google-email-confirmation";

export function buildGooglePendingToken(sub: string, email: string): string {
    return signToken(PURPOSE, sub, [normalizeEmail(email)]);
}

/** The Google `sub` the token vouches for, if it is valid for this address. */
export function verifyGooglePendingToken(token: string, email: string): string | null {
    const sub = readTokenSubject(token);
    if (!sub) return null;
    const result = verifyToken(PURPOSE, token, {
        subject: sub,
        binding: [normalizeEmail(email)],
        ttlMs:   GOOGLE_PENDING_TTL_MS,
    });
    return result.valid ? sub : null;
}

export type GoogleLinkOutcome = "linked" | "already_linked" | "ignored";

/**
 * Called right after a mailbox was proven by code or link: links the
 * pending Google account to the signed-in user, if the token is genuine,
 * fresh, and was issued for this very mailbox.
 *
 * Never throws and never blocks the sign-in — the sign-in stands on the
 * code alone. If linking does not happen, the next "Sign in with Google"
 * simply asks for the confirmation again.
 */
export async function linkPendingGoogleAccount(
    user: { id: string; email: string },
    token: string | undefined | null,
): Promise<GoogleLinkOutcome> {
    if (!token) return "ignored";

    try {
        const sub = verifyGooglePendingToken(token, user.email);
        if (!sub) return "ignored";

        const existing = await prisma.account.findUnique({
            where:  { provider_providerAccountId: { provider: "google", providerAccountId: sub } },
            select: { userId: true },
        });
        if (existing) {
            // Linked in the meantime. To someone else: leave it alone — a
            // Google account belongs to exactly one user.
            return existing.userId === user.id ? "already_linked" : "ignored";
        }

        await prisma.account.create({
            data: { userId: user.id, type: "oauth", provider: "google", providerAccountId: sub },
        });
        return "linked";
    } catch (err) {
        console.error(
            "[google-pending] could not link the Google account:",
            err instanceof Error ? err.message : err,
        );
        return "ignored";
    }
}
