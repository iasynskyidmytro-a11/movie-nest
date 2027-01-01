import { mailDailyLimit } from "@/lib/env";
import { sendEmail, describeMailFailure, type MailOptions } from "@/lib/mailer";
import { countEvent, reportMailProblem } from "@/lib/monitoring";
import { consumeReturnable } from "@/lib/rate-limit";

/**
 * The limit on emails for the site as a whole, and the only way to send one:
 * every email first takes a place here. The limit is `MAIL_DAILY_LIMIT`
 * (`lib/env.ts`), counted by the request limiter under one key for everybody.
 *
 *  - The window is the limiter's: 24 hours from the first email in it, not a
 *    calendar day. Two windows can meet inside 24 hours, so up to TWICE the
 *    limit can be counted in them.
 *  - What is counted is the place, not the delivery. An email leaves after its
 *    place was taken - by up to the length of a send - so the mail provider
 *    can see more in its own 24 hours than was counted in them. The limit
 *    keeps a distance from the provider's quota; it does not guarantee it.
 *  - 0 stops all mail and asks no store.
 *  - A limit that cannot be asked throws `RateLimitUnavailableError`, like
 *    every other limit: the email is not sent.
 */

const SITE = { scope: "mail:site", id: "all" };
const WINDOW_MS = 24 * 60 * 60 * 1000;

/** The right to send ONE email. */
export type MailReservation = {
    /**
     * Sends the email; throws what `sendEmail` throws. The place is given back
     * only when the mail server was certainly never told the recipient. A
     * second call throws and sends nothing.
     */
    send(mail: MailOptions): Promise<void>;
    /** Gives the place back when nothing was sent with it; does nothing once `send` was called. Never throws. */
    release(): Promise<void>;
};

/** Takes a place for one email. `null`: the limit is used up, or is 0 - nothing may be sent. */
export async function reserveEmail(): Promise<MailReservation | null> {
    const limit = mailDailyLimit();
    if (limit === 0) {
        countEvent("mail.over_limit");
        return null;
    }

    const { verdict, count, windowEndsAt, giveBack } = await consumeReturnable(SITE, limit, WINDOW_MS);
    if (!verdict.allowed) {
        countEvent("mail.over_limit");
        reportMailProblem("all emails of the day are used (MAIL_DAILY_LIMIT)");
        sayUsedUp(limit, verdict.retryAfterMs ?? WINDOW_MS);
        return null;
    }
    if (count !== null && windowEndsAt !== null) sayHowMuchIsLeft(limit, count, windowEndsAt);

    let used = false;
    return {
        async send(mail) {
            if (used) throw new Error("[mail-budget] a reservation is good for one email");
            used = true;
            try {
                await sendEmail(mail);
                countEvent("mail.sent");
            } catch (err) {
                countEvent("mail.failed");
                const failure = describeMailFailure(err);
                if (!failure.recipientRefused) reportMailProblem(failure.text);
                if (failure.recipientNeverSent) await giveBack?.();
                throw err;
            }
        },
        async release() {
            if (used) return;
            used = true;
            await giveBack?.();
        },
    };
}

// One line near the limit and one at it, for each window and process: refused
// emails are as many as somebody cares to ask for, and write nothing.

let nearSaidFor = 0;
let usedUpQuietUntil = 0;

function sayHowMuchIsLeft(limit: number, count: number, windowEndsAt: Date): void {
    const end = windowEndsAt.getTime();
    if (count >= limit) {
        sayUsedUp(limit, end - Date.now());
    } else if (count * 5 >= limit * 4 && nearSaidFor !== end) {
        nearSaidFor = end;
        console.warn(`[mail-budget] ${count} of ${limit} emails are used; the window ends at ${windowEndsAt.toISOString()}`);
    }
}

function sayUsedUp(limit: number, leftMs: number): void {
    const now = Date.now();
    if (now < usedUpQuietUntil) return;
    usedUpQuietUntil = now + leftMs;
    console.error(`[mail-budget] all ${limit} emails are used; the window ends at ${new Date(usedUpQuietUntil).toISOString()}`);
}
