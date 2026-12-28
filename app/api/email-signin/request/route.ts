import { NextResponse } from "next/server";
import { readEmailAddress } from "@/lib/email-address";
import { emailLimitKey } from "@/lib/email-limit-key";
import { errorKind } from "@/lib/error-kind";
import {
    consume,
    consumeReturnable,
    peek,
    latestRetryAfterMs,
    RateLimitUnavailableError,
    type RateLimitKey,
    type RateLimitVerdict,
} from "@/lib/rate-limit";
import { ipLimitKey } from "@/lib/client-ip";
import { isSameOrigin, forbiddenResponse } from "@/lib/request-security";
import { requestEmailSignIn } from "@/lib/auth/email-signin";
import { appBaseUrl } from "@/lib/app-url";
import { safeCallbackUrl } from "@/lib/safe-callback-url";
import {
    retryAfterSeconds,
    signInEmailLimitMessage,
    SIGN_IN_UNAVAILABLE_MESSAGE,
    type SignInEmailLimitCode,
} from "@/lib/retry-after";

const HOUR_MS              = 60 * 60 * 1000;
const REQUESTS_PER_IP      = 10;
const REQUESTS_PER_ADDRESS = 5;

// A request refused by the per-IP limit is read only to learn which address
// it names (see POST) - and only when it is as small as a real one.
const MAX_REFUSED_BODY_BYTES = 4096;
// The most this route reads of any request: an address and a path on this
// site need far less.
const MAX_BODY_BYTES = 16 * 1024;

// The caller's network address is worked out by `lib/client-ip.ts` (the one
// place that does). It throws when no trustworthy address is there - which
// is answered like a limit that cannot be checked: 503, nothing sent.
const ipKey      = (request: Request): RateLimitKey => ipLimitKey("email-signin:request:ip", request.headers);
// Counted under the form of the address the limits use (`emailLimitKey`):
// for the providers that deliver `name+tag@` to `name@`, every such spelling
// is one mailbox - and one limit. This is NOT how an account is found.
const addressKey = (email: string): RateLimitKey => ({ scope: "email-signin:request:email", id: emailLimitKey(email) });

/**
 * 429 with the waiting time, when there is one: `Retry-After` (whole
 * seconds, rounded up) and the same number in the body for the form's
 * countdown. Without a known time: the plain text, no header, no number.
 *
 * The answer never depends on whether the address has an account - the
 * limits count requests, not accounts.
 */
function tooMany(code: SignInEmailLimitCode, retryAfterMs: number | null): NextResponse {
    const seconds = retryAfterSeconds(retryAfterMs);
    return NextResponse.json(
        {
            error: signInEmailLimitMessage(code, seconds),
            code,
            ...(seconds === null ? {} : { retryAfterSeconds: seconds }),
        },
        {
            status:  429,
            headers: seconds === null ? undefined : { "Retry-After": String(seconds) },
        },
    );
}

/**
 * 503: a limit could not be checked (its store did not answer), or the site
 * sends no more emails for now (`lib/mail-budget.ts`). Not 429 - the person
 * exceeded no limit - and never a pass: no email is sent without every limit
 * having counted the request. One answer for both: which it was is nobody's
 * business.
 */
function unavailable(): NextResponse {
    return NextResponse.json(
        { error: SIGN_IN_UNAVAILABLE_MESSAGE, code: "sign_in_unavailable" },
        { status: 503 },
    );
}

/**
 * `peek` for a refusal that is already decided: the other limit is asked
 * only to name the later of two times. If it cannot be asked, the refusal
 * stands and its time is honestly unknown (the answer then carries none).
 */
async function peekOrUnknown(key: RateLimitKey, limit: number): Promise<RateLimitVerdict> {
    try {
        return await peek(key, limit);
    } catch (err) {
        if (err instanceof RateLimitUnavailableError) return { allowed: false, retryAfterMs: null };
        throw err;
    }
}

/**
 * The body as JSON; throws when it is not JSON or larger than
 * `MAX_BODY_BYTES`. What arrives is counted, not what `Content-Length` says:
 * a body sent in chunks announces no size.
 */
async function readJson(request: Request): Promise<unknown> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of request.body ?? []) {
        size += chunk.byteLength;
        if (size > MAX_BODY_BYTES) throw new Error("The body is too large");
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** The address named by a request the per-IP limit has already refused, or null. Never throws. */
async function addressOfRefusedRequest(request: Request): Promise<string | null> {
    const length = Number(request.headers.get("content-length"));
    if (!Number.isFinite(length) || length <= 0 || length > MAX_REFUSED_BODY_BYTES) return null;
    try {
        return readEmailAddress(((await readJson(request)) as { email?: unknown } | null)?.email);
    } catch {
        return null;
    }
}

/**
 * Step 1 of passwordless sign-in: emails a 6-digit code and a link to the
 * address. Signs nobody in — that happens when the code or the link is
 * redeemed through the NextAuth `email-code` provider.
 *
 * The answer does not depend on whether the address has an account: a new
 * address simply becomes an account on its first successful sign-in.
 *
 * Refusals name ONE waiting time: the moment a request for this address
 * from this network address really goes through. A request can be closed by
 * both request limits at once, so each refusal also looks at the other
 * limit - with `peek`, which counts nothing and reads only the limiter's
 * own counter.
 *
 * The two limits, in this order, and what each counts:
 *
 *  1. per IP - EVERY request, also one with an unusable body and one that
 *     the per-address limit then refuses: it stands between one caller and
 *     requests for many different addresses, so it has to see them all
 *     (the one deliberate exception to "a refused request counts nowhere").
 *  2. per address - only a request the per-IP limit has let through and
 *     that names ONE plain address (`readEmailAddress`; anything else is
 *     answered 400 before it is normalized, looked up or mailed). A
 *     request refused by the per-IP limit never uses up the address it
 *     names (it is only looked at, with `peek`).
 *
 * An email is sent only after BOTH have counted the request, and after it
 * got a place in the limit of the whole site (`requestEmailSignIn`). If the
 * store of the limits fails anywhere on the way the answer is 503 and nothing
 * is sent; what was counted before stays counted (stricter, never looser).
 *
 * One thing is taken off again: a request the per-address limit counted,
 * when the send then failed at a point where the mail server was never
 * told the address (`recipientNeverSent`, `lib/mailer.ts`), or was not tried
 * because the site sends no more emails. Nothing was sent and nothing can
 * arrive, so the address does not pay for it. The per-IP limit keeps the
 * request in every case - it counts attempts.
 */
export async function POST(request: Request) {
    if (!isSameOrigin(request)) return forbiddenResponse();

    let ip: RateLimitKey;
    let perIp: RateLimitVerdict;
    try {
        ip    = ipKey(request);
        perIp = await consume(ip, REQUESTS_PER_IP, HOUR_MS);
    } catch (err) {
        if (err instanceof RateLimitUnavailableError) return unavailable();
        throw err;
    }
    if (!perIp.allowed) {
        // Refused before the request is looked at. Its body is read only to
        // find out whether the address is closed as well - the address's
        // own counter is not touched, the database is not asked, nothing is
        // sent.
        const address    = await addressOfRefusedRequest(request);
        const perAddress = address ? await peekOrUnknown(addressKey(address), REQUESTS_PER_ADDRESS) : null;
        return tooMany("too_many_emails", latestRetryAfterMs(perAddress ? [perIp, perAddress] : [perIp]));
    }

    let body: unknown;
    try {
        body = await readJson(request);
    } catch {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const email = readEmailAddress((body as { email?: unknown } | null)?.email);
    if (!email) {
        return NextResponse.json({ error: "Invalid email" }, { status: 400 });
    }
    const callbackUrl = safeCallbackUrl((body as { callbackUrl?: unknown })?.callbackUrl);

    try {
        // Caps how many emails one address can be sent, whoever asks.
        const { verdict: perAddress, giveBack } = await consumeReturnable(addressKey(email), REQUESTS_PER_ADDRESS, HOUR_MS);
        if (!perAddress.allowed) {
            // The per-IP limit has just counted this request, possibly as
            // its last one: the later of the two is the honest time.
            return tooMany(
                "too_many_emails",
                latestRetryAfterMs([perAddress, await peekOrUnknown(ip, REQUESTS_PER_IP)]),
            );
        }

        const result = await requestEmailSignIn(
            email,
            appBaseUrl(),
            callbackUrl,
        );

        if (!result.ok && result.reason === "locked") {
            // Too many wrong codes: no new code until the counting window
            // passes. The two request limits are looked at as well - this
            // request was counted by both and may have used one of them up.
            // (The other way round is not done: a request refused by a
            // request limit does not ask the database about this lock.)
            const lockMs = result.retryAt ? result.retryAt.getTime() - Date.now() : null;
            const waitMs = lockMs === null || lockMs <= 0
                ? null
                : latestRetryAfterMs([
                    { allowed: false, retryAfterMs: lockMs },
                    await peekOrUnknown(ip, REQUESTS_PER_IP),
                    await peekOrUnknown(addressKey(email), REQUESTS_PER_ADDRESS),
                ]);
            return tooMany("too_many_wrong_codes", waitMs);
        }
        if (!result.ok && result.reason === "mail_closed") {
            await giveBack?.();
            return unavailable();
        }
        if (!result.ok) {
            // The address gets its request back only when the mail server
            // was certainly never told the address. Not when the recipient
            // was refused, not when the result is unknown, and never the
            // per-IP limit. It cannot fail and is not tried twice; the
            // answer below is the same with and without it.
            if (result.outcome === "not_accepted" && result.recipientNeverSent) await giveBack?.();
            // One answer for every kind of failure - the mail server did
            // not take the message, or nobody knows whether it did
            // (`result.outcome`). Nothing is sent a second time here.
            return NextResponse.json(
                { error: "We couldn't send the email. Please try again in a few minutes." },
                { status: 502 },
            );
        }

        return NextResponse.json({ ok: true });
    } catch (err) {
        // The per-address limit could not be checked: nothing was sent.
        if (err instanceof RateLimitUnavailableError) return unavailable();
        // The kind of the error only: its message can carry the address.
        console.error("Email sign-in request error:", errorKind(err));
        return NextResponse.json({ error: "Server error. Please try again later." }, { status: 500 });
    }
}
