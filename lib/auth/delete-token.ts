import { signToken, verifyToken } from "@/lib/auth/signed-token";

/**
 * Signed, stateless token behind the "confirm account deletion" email link.
 * This is how every account confirms deletion.
 *
 * The token carries `userId` + `issuedAt` and a MAC that additionally covers
 * the account's current email, so it stops verifying when the email changes.
 * The email itself is never part of the token (no PII in the URL).
 *
 * Known limitation, accepted for this flow: there is no server-side state,
 * so a sent link cannot be revoked and is not strictly single-use. It is
 * bounded by the 30-minute TTL, by requiring an active session of the same
 * user at confirmation time, and by the fact that a deleted account cannot
 * be deleted twice.
 *
 * Key derivation, MAC layout and comparison live in `signed-token.ts`.
 */
export const DELETE_TOKEN_TTL_MS = 30 * 60 * 1000;

const PURPOSE = "account-deletion";

export type DeleteTokenFailure = "invalid" | "wrong_user" | "expired";

export type DeleteTokenResult =
    | { valid: true }
    | { valid: false; reason: DeleteTokenFailure };

export function buildDeleteToken(userId: string, email: string): string {
    return signToken(PURPOSE, userId, [email]);
}

export function verifyDeleteToken(
    token: string,
    expected: { userId: string; email: string },
): DeleteTokenResult {
    const result = verifyToken(PURPOSE, token, {
        subject: expected.userId,
        binding: [expected.email],
        ttlMs:   DELETE_TOKEN_TTL_MS,
    });
    if (result.valid) return result;
    return { valid: false, reason: result.reason === "wrong_subject" ? "wrong_user" : result.reason };
}
