/**
 * How a waiting time travels from a refused request to the screen:
 * milliseconds inside the server -> whole seconds in the `Retry-After`
 * header and in the JSON body -> whole minutes in the text. Every step
 * rounds UP, so the time named is never earlier than the moment the limit
 * really opens.
 *
 * "Unknown" is `null` all the way: a text without a number is shown then,
 * never a guessed one.
 *
 * No server-only import here - the sign-in form uses the same functions for
 * its countdown.
 */

/**
 * When a limit could not be checked at all (its store did not answer): the
 * request is refused - never let through unchecked - and these two
 * sentences say so without naming a time or a cause. The first is for
 * sign-in by email (the request for the email and the code or the link),
 * the second for every other limited request.
 */
export const SIGN_IN_UNAVAILABLE_MESSAGE = "Sign-in by email is temporarily unavailable. Please try again later.";
export const UNAVAILABLE_MESSAGE         = "Temporarily unavailable. Please try again later.";

/** Longer than any limit here lasts; a larger value in a reply is not believed. */
const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60;

/** Milliseconds -> whole seconds, rounded up. `null` when there is no usable time. */
export function retryAfterSeconds(ms: number | null | undefined): number | null {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
    return Math.ceil(ms / 1000);
}

/** Seconds -> the "in N minutes" of a sentence, rounded up, never less than one minute. */
export function waitPhrase(seconds: number): string {
    const minutes = Math.max(1, Math.ceil(seconds / 60));
    return minutes === 1 ? "in 1 minute" : `in ${minutes} minutes`;
}

/**
 * The waiting time a refused request came back with - from the JSON body
 * (a number) or from the `Retry-After` header (digits). `null` for anything
 * else: missing, not a whole number of seconds, zero, absurdly large.
 */
export function readRetryAfterSeconds(value: unknown): number | null {
    const n = typeof value === "string" && /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : value;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_RETRY_AFTER_SECONDS) return null;
    return n;
}

/**
 * Why a sign-in email was not sent although the request was fine:
 *  - `too_many_emails`: one of the request limits (per address, per network
 *    address). Deliberately one text for both - which of them it was is
 *    nobody's business, and "you requested" would often be untrue (the
 *    emails may have been asked for by somebody else);
 *  - `too_many_wrong_codes`: too many wrong codes were entered for the
 *    address; until the counting window passes no new code is issued.
 */
export type SignInEmailLimitCode = "too_many_emails" | "too_many_wrong_codes";

export function isSignInEmailLimitCode(value: unknown): value is SignInEmailLimitCode {
    return value === "too_many_emails" || value === "too_many_wrong_codes";
}

export function signInEmailLimitMessage(code: SignInEmailLimitCode, seconds: number | null): string {
    if (code === "too_many_wrong_codes") {
        return seconds === null
            ? "Too many wrong codes were entered for this address. Please try again later."
            : `Too many wrong codes were entered for this address. You can request a new code ${waitPhrase(seconds)}.`;
    }
    return seconds === null
        ? "Too many sign-in emails were requested. Please try again later."
        : `Too many sign-in emails were requested. You can request another one ${waitPhrase(seconds)}.`;
}
