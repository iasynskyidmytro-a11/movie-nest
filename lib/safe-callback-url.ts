/**
 * A post-sign-in destination is only followed when it is a path on this
 * site. Rejected: absolute URLs, protocol-relative `//host`, and the
 * `/\host` spelling that browsers also read as protocol-relative.
 *
 * Safe on both server and client (no Node APIs).
 */
export function safeCallbackUrl(raw: unknown): string | null {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
    if (!raw.startsWith("/")) return null;
    if (raw.startsWith("//") || raw.includes("\\")) return null;
    // No control characters (a newline could split a header or a log line).
    // eslint-disable-next-line no-control-regex -- finding control characters is the purpose of this check
    if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
    return raw;
}
