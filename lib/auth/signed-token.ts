import { createHmac, timingSafeEqual } from "crypto";

/**
 * Stateless signed tokens (the account-deletion link, the pending Google
 * sign-in), so key derivation, MAC layout, constant-time comparison and
 * expiry live in one place.
 *
 * A token is `base64url(JSON [subject, issuedAt]) + "." + HMAC-SHA256`.
 * The MAC covers the purpose, the subject (a user id), every `binding`
 * value, and the issue time. Bindings are facts about the account that
 * must still be true when the token is used (its email, ...); they are
 * never carried inside the token.
 *
 * There is no server-side state: a token cannot be revoked and is not
 * single-use. Callers bound that with a TTL and with bindings that change
 * once the token has served its purpose.
 */
export type SignedTokenFailure = "invalid" | "wrong_subject" | "expired";

export type SignedTokenResult =
    | { valid: true }
    | { valid: false; reason: SignedTokenFailure };

/**
 * Purpose-bound key derived from NEXTAUTH_SECRET. Nothing signed with the
 * raw secret (NextAuth JWTs) verifies under it, and
 * a token of one purpose never verifies under another.
 */
function signingKey(purpose: string): Buffer {
    const secret = process.env.NEXTAUTH_SECRET;
    if (!secret) throw new Error("[signed-token] NEXTAUTH_SECRET is not set");
    return createHmac("sha256", secret).update(`movie-nest:${purpose}:v1`).digest();
}

function mac(purpose: string, subject: string, binding: readonly string[], issuedAt: number): string {
    return createHmac("sha256", signingKey(purpose))
        .update(JSON.stringify([purpose, subject, ...binding, issuedAt]))
        .digest("base64url");
}

function parseBody(token: string): { subject: string; issuedAt: number; signature: string } | null {
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;

    const [subject, issuedAt] = parsed as unknown[];
    if (typeof subject !== "string" || typeof issuedAt !== "number" || !Number.isFinite(issuedAt)) {
        return null;
    }
    return { subject, issuedAt, signature: parts[1] };
}

export function signToken(purpose: string, subject: string, binding: readonly string[]): string {
    const issuedAt = Date.now();
    const body = Buffer.from(JSON.stringify([subject, issuedAt])).toString("base64url");
    return `${body}.${mac(purpose, subject, binding, issuedAt)}`;
}

/**
 * The subject a token CLAIMS to be for — not verified. Use it only to look
 * up the account whose facts are then passed to `verifyToken`.
 */
export function readTokenSubject(token: string): string | null {
    return parseBody(token)?.subject ?? null;
}

export function verifyToken(
    purpose: string,
    token: string,
    expected: { subject: string; binding: readonly string[]; ttlMs: number },
): SignedTokenResult {
    const invalid: SignedTokenResult = { valid: false, reason: "invalid" };

    const body = parseBody(token);
    if (!body) return invalid;

    // Checked before the signature on purpose: the MAC covers facts of the
    // account the token was issued for, which are unknown for any other
    // subject. This only picks the error — both outcomes are rejections.
    if (body.subject !== expected.subject) return { valid: false, reason: "wrong_subject" };

    const given  = Buffer.from(body.signature, "base64url");
    const wanted = Buffer.from(mac(purpose, body.subject, expected.binding, body.issuedAt), "base64url");
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return invalid;

    if (Date.now() - body.issuedAt > expected.ttlMs) return { valid: false, reason: "expired" };

    return { valid: true };
}
