import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "crypto";
import fs from "fs";
import path from "path";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { readEmailAddress } from "@/lib/email-address";
import { normalizeEmail } from "@/lib/utils";
import { reserveEmail, type MailReservation } from "@/lib/mail-budget";
import { describeMailFailure, type MailFailure } from "@/lib/mailer";
import { errorKind } from "@/lib/error-kind";

/**
 * Passwordless sign-in by email: a 6-digit code and a link, both delivered
 * in one message, both redeeming the same `EmailSignIn` row.
 *
 * Guarantees this module is responsible for:
 *
 *  - One attempt, two ways in. The code and the link point at one row;
 *    redeeming either deletes the row, so the other stops working.
 *  - Single use, even under concurrency. Redemption is a conditional
 *    DELETE — of any number of simultaneous requests exactly one deletes
 *    the row, and only that one signs in.
 *  - At most MAX_ATTEMPTS_PER_CODE tries per code, even under concurrency.
 *    A try first reserves a slot with a conditional UPDATE (`attempts <
 *    max`), and only then is the code compared. Postgres serializes
 *    updates of one row, so no burst of parallel requests gets extra tries.
 *  - Re-sending does not buy new guesses. `windowAttempts` keeps counting
 *    across re-issued codes; at MAX_ATTEMPTS_PER_WINDOW the address is
 *    locked — no redemption and no new code — until the window passes.
 *  - Nothing usable is stored: see `hashCode` / `hashToken`.
 *  - Redeeming and finding-or-creating the user is one transaction: if the
 *    user step fails, the row is back and the same code can be retried.
 *
 * Creating a session is NOT done here. The NextAuth `email-code` provider
 * (`lib/auth.ts`) calls the redeem functions from its `authorize`, which
 * only ever runs on a POST — opening the emailed link (a GET) cannot sign
 * anyone in.
 */

export const EMAIL_SIGNIN_TTL_MS      = 10 * 60 * 1000;
export const MAX_ATTEMPTS_PER_CODE    = 5;
export const MAX_ATTEMPTS_PER_WINDOW  = 15;
export const ATTEMPT_WINDOW_MS        = 60 * 60 * 1000;

/** Expired rows older than this are swept when a new code is issued. */
const STALE_ROW_MS = 24 * 60 * 60 * 1000;

const CODE_PATTERN = /^\d{6}$/;

function codeKey(): Buffer {
    const secret = process.env.NEXTAUTH_SECRET;
    if (!secret) throw new Error("[email-signin] NEXTAUTH_SECRET is not set");
    return createHmac("sha256", secret).update("movie-nest:email-signin-code:v1").digest();
}

/**
 * A 6-digit code has only a million values, so a plain hash of it could be
 * reversed instantly by anyone holding a copy of the table. It is stored as
 * an HMAC under a key derived from the server secret (and salted with the
 * address), which is useless without that secret.
 */
function hashCode(emailNormalized: string, code: string): string {
    return createHmac("sha256", codeKey()).update(`${emailNormalized}:${code}`).digest("hex");
}

/** The link token is 256 random bits; a plain SHA-256 cannot be brute-forced. */
function hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

function sameHash(a: string, b: string): boolean {
    const x = Buffer.from(a, "hex");
    const y = Buffer.from(b, "hex");
    return x.length === y.length && timingSafeEqual(x, y);
}

function isUniqueViolation(err: unknown): boolean {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export type IssueResult =
    | { ok: true; email: string; code: string; token: string; expiresAt: Date }
    // `retryAt`: the first moment a new code can be had again.
    | { ok: false; reason: "locked"; retryAt: Date };

/**
 * The filter for one address in any letter case. Prisma compares with ILIKE
 * here and escapes nothing, so without this the `_` and `%` of an address
 * would stand for any characters and find somebody else's account.
 */
const sameAddress = (address: string) => ({
    equals: address.replace(/[\\%_]/g, "\\$&"),
    mode:   "insensitive" as const,
});

/**
 * Stores a fresh code + link token for the address and returns them in the
 * clear — once, for the email. Replaces whatever was pending for the same
 * mailbox, so an earlier email stops working.
 */
export async function issueEmailSignIn(rawEmail: string): Promise<IssueResult> {
    const emailNormalized = normalizeEmail(rawEmail);
    const cleanedEmail    = rawEmail.trim().toLowerCase();
    const now             = new Date();

    // Send to the address the account already has, when there is one: the
    // typed spelling may differ (Gmail dots / +tags) while naming the same
    // mailbox, and the account's own address is the one that was proven.
    //
    // BOTH lookups run for EVERY address, and the second one reads all its
    // matches instead of stopping at the first: the database does the same
    // work whether the address has an account or not, so the time of the
    // answer says nothing about it. The second lookup has no index, so a
    // short-circuit makes the difference measurable. Do not "optimise" this
    // into `??` or `findFirst`.
    const [byNormalized, byAddress] = await Promise.all([
        prisma.user.findUnique({ where: { emailNormalized }, select: { email: true } }),
        prisma.user.findMany({
            where:  { email: sameAddress(cleanedEmail) },
            select: { email: true },
        }),
    ]);
    const account = byNormalized ?? byAddress[0] ?? null;
    const email = account?.email ?? cleanedEmail;

    // Housekeeping: rows are otherwise only removed by a successful sign-in.
    try {
        await prisma.emailSignIn.deleteMany({
            where: { expiresAt: { lt: new Date(now.getTime() - STALE_ROW_MS) } },
        });
    } catch (err) {
        // The kind of the error only: its message can carry the query.
        console.error("[email-signin] stale-row sweep failed:", errorKind(err));
    }

    // Start a new counting window if the old one has run out…
    await prisma.emailSignIn.updateMany({
        where: { emailNormalized, windowStartedAt: { lt: new Date(now.getTime() - ATTEMPT_WINDOW_MS) } },
        data:  { windowAttempts: 0, windowStartedAt: now },
    });
    // …and refuse a new code while the current window is used up. Without
    // this, asking for another code would reset the guess budget.
    const pending = await prisma.emailSignIn.findUnique({
        where:  { emailNormalized },
        select: { windowAttempts: true, windowStartedAt: true },
    });
    if (pending && pending.windowAttempts >= MAX_ATTEMPTS_PER_WINDOW) {
        // The window is restarted above once it is OLDER than
        // ATTEMPT_WINDOW_MS, so a new code can be had from one millisecond
        // after it ends. Known from the row that was read anyway - telling
        // the caller costs no extra query.
        return {
            ok:      false,
            reason:  "locked",
            retryAt: new Date(pending.windowStartedAt.getTime() + ATTEMPT_WINDOW_MS + 1),
        };
    }

    const code      = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const token     = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + EMAIL_SIGNIN_TTL_MS);
    const fresh = {
        email,
        codeHash:  hashCode(emailNormalized, code),
        tokenHash: hashToken(token),
        attempts:  0,
        expiresAt,
        createdAt: now,
    };

    // The window counters are deliberately absent from `update`: they carry
    // over from the previous code for this address.
    await prisma.emailSignIn.upsert({
        where:  { emailNormalized },
        create: { emailNormalized, ...fresh },
        update: fresh,
    });

    return { ok: true, email, code, token, expiresAt };
}

export type RedeemFailure = "invalid" | "expired" | "locked";

export type RedeemResult =
    | { ok: true; user: { id: string; email: string } }
    | { ok: false; reason: RedeemFailure };

type PendingRow = {
    id: string;
    emailNormalized: string;
    email: string;
    codeHash: string;
    tokenHash: string;
    attempts: number;
    windowAttempts: number;
    expiresAt: Date;
};

/**
 * Finds the account for a proven mailbox, or creates it. Runs inside the
 * redeeming transaction.
 */
async function resolveUser(
    tx: Prisma.TransactionClient,
    row: PendingRow,
    now: Date,
): Promise<{ id: string; email: string }> {
    const select = { id: true, email: true, emailNormalized: true, emailVerified: true } as const;

    const byNormalized = await tx.user.findUnique({
        where: { emailNormalized: row.emailNormalized },
        select,
    });
    const existing =
        byNormalized ??
        (await tx.user.findFirst({
            where: { email: sameAddress(row.email) },
            select,
        }));

    if (!existing) {
        return tx.user.create({
            data:   { email: row.email, emailNormalized: row.emailNormalized, emailVerified: now },
            select: { id: true, email: true },
        });
    }

    const data: Prisma.UserUpdateInput = {};
    if (existing.emailVerified === null) {
        // Control of the mailbox has just been proven. Only legacy rows
        // (sign-ups never confirmed before sign-in became passwordless) lack it.
        data.emailVerified = now;
    }
    // Found through the raw address, and nobody owns the normalized form
    // (the first lookup was empty) — safe to fill it in.
    if (!byNormalized && existing.emailNormalized === null) {
        data.emailNormalized = row.emailNormalized;
    }
    if (Object.keys(data).length > 0) {
        await tx.user.update({ where: { id: existing.id }, data });
    }
    return { id: existing.id, email: existing.email };
}

/**
 * Deletes the row if `match` still describes it and it has not expired, and
 * resolves the user — atomically. `null` means another request (or the
 * other way in) got there first, or the row expired a moment ago.
 */
async function consume(
    row: PendingRow,
    match: { codeHash: string } | { tokenHash: string },
    now: Date,
): Promise<{ id: string; email: string } | null> {
    const run = () =>
        prisma.$transaction(async (tx) => {
            const deleted = await tx.emailSignIn.deleteMany({
                where: { id: row.id, ...match, expiresAt: { gt: now } },
            });
            if (deleted.count !== 1) return null;
            return resolveUser(tx, row, now);
        });

    try {
        return await run();
    } catch (err) {
        // A sign-up for the same mailbox through Google landed between our
        // lookup and our insert. The transaction rolled back (the row is
        // still there); on the second pass the account exists.
        if (isUniqueViolation(err)) return run();
        throw err;
    }
}

function whyUnavailable(row: PendingRow, now: Date): RedeemFailure {
    if (row.expiresAt.getTime() <= now.getTime()) return "expired";
    if (row.attempts >= MAX_ATTEMPTS_PER_CODE || row.windowAttempts >= MAX_ATTEMPTS_PER_WINDOW) return "locked";
    // Replaced by a newer code, or redeemed, between the read and the write.
    return "invalid";
}

export async function redeemEmailSignInByCode(rawEmail: string, rawCode: string): Promise<RedeemResult> {
    const code = rawCode.replace(/\s+/g, "");
    // Read as in the request for the email, so that every spelling accepted there finds its row here.
    const email = readEmailAddress(rawEmail);
    if (!email || !CODE_PATTERN.test(code)) return { ok: false, reason: "invalid" };

    const emailNormalized = normalizeEmail(email);
    const now = new Date();

    const row = await prisma.emailSignIn.findUnique({ where: { emailNormalized } });
    // No pending sign-in for this address: indistinguishable from a wrong code.
    if (!row) return { ok: false, reason: "invalid" };

    // 1. Reserve one of the tries. `codeHash` in the filter pins the try to
    //    the code that was read — a code re-issued in between is not charged.
    const reserved = await prisma.emailSignIn.updateMany({
        where: {
            id:             row.id,
            codeHash:       row.codeHash,
            expiresAt:      { gt: now },
            attempts:       { lt: MAX_ATTEMPTS_PER_CODE },
            windowAttempts: { lt: MAX_ATTEMPTS_PER_WINDOW },
        },
        data: { attempts: { increment: 1 }, windowAttempts: { increment: 1 } },
    });
    if (reserved.count !== 1) return { ok: false, reason: whyUnavailable(row, now) };

    // 2. Only now look at the code.
    if (!sameHash(hashCode(emailNormalized, code), row.codeHash)) {
        // If that was the last try, say so now instead of after one more
        // attempt that could not succeed anyway.
        const usedUp =
            row.attempts + 1 >= MAX_ATTEMPTS_PER_CODE ||
            row.windowAttempts + 1 >= MAX_ATTEMPTS_PER_WINDOW;
        return { ok: false, reason: usedUp ? "locked" : "invalid" };
    }

    // 3. Redeem. Of several simultaneous correct submissions one wins.
    const user = await consume(row, { codeHash: row.codeHash }, now);
    return user ? { ok: true, user } : { ok: false, reason: "invalid" };
}

export async function redeemEmailSignInByToken(rawToken: string): Promise<RedeemResult> {
    if (!rawToken || rawToken.length > 512) return { ok: false, reason: "invalid" };

    const tokenHash = hashToken(rawToken);
    const now = new Date();

    const row = await prisma.emailSignIn.findUnique({ where: { tokenHash } });
    if (!row) return { ok: false, reason: "invalid" };
    if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };

    // No try is charged and no lock applies here: the limits exist because
    // six digits can be guessed, and a 256-bit token cannot. This also
    // means somebody burning the code's tries does not lock the owner out —
    // the link in the same email still works.
    const user = await consume(row, { tokenHash }, now);
    return user ? { ok: true, user } : { ok: false, reason: "invalid" };
}

/** Sends the code and the link. Throws a `MailSendError` when the mail was not sent, or may not have been. */
export async function sendSignInEmail(
    reservation: MailReservation,
    issued: { email: string; code: string; token: string },
    baseUrl: string,
    callbackUrl: string | null,
): Promise<void> {
    const params = new URLSearchParams({ token: issued.token });
    if (callbackUrl) params.set("callbackUrl", callbackUrl);
    const link = `${baseUrl}/login/link?${params}`;

    const templatePath = path.join(process.cwd(), "emails", "sign-in-code.html");
    const html = fs.readFileSync(templatePath, "utf8")
        .replace(/\[sign-in-code\]/g, issued.code)
        .replace(/\[sign-in-link\]/g, link)
        .replace(/\[footer-year\]/g, new Date().getFullYear().toString());

    await reservation.send({
        to:      issued.email,
        subject: "Movie Nest: your sign-in code",
        html,
        text:
            `Your Movie Nest sign-in code: ${issued.code}\n\n` +
            "Enter it on the page where you asked for it. It works for 10 minutes and only once.\n\n" +
            `Or open this link and press "Sign in":\n${link}\n\n` +
            "If you didn't ask to sign in, you can safely ignore this email - nobody gets in without the code or the link.",
    });
}

export type RequestResult =
    | { ok: true }
    // `retryAt`: when a new code can be requested again (see issueEmailSignIn).
    | { ok: false; reason: "locked"; retryAt?: Date }
    // The site sends no more emails for now (`lib/mail-budget.ts`). No code was
    // issued: the one from an earlier email still works.
    | { ok: false; reason: "mail_closed" }
    // `outcome`: "not_accepted" - the mail server did not take the message,
    // for sure; "uncertain" - it may have, and the email may still arrive
    // (`lib/mailer.ts`). The code that was issued stays valid either way.
    // `recipientNeverSent`: it is certain that the address was not passed to
    // the mail server at all - the one case in which the caller gives the
    // request back to the limit of the address (`lib/rate-limit.ts`).
    | { ok: false; reason: "mail_failed"; outcome: MailFailure; recipientNeverSent: boolean };

/**
 * Issues a code + link for the address and emails them. The caller answers
 * the same way whether or not the address already has an account — there
 * is nothing to enumerate, since a new address simply becomes an account.
 */
export async function requestEmailSignIn(
    rawEmail: string,
    baseUrl: string,
    callbackUrl: string | null,
): Promise<RequestResult> {
    const isDev = process.env.NODE_ENV === "development";

    // Before a code is issued: issuing replaces the pending one, and a person
    // who gets no new email must be able to use the code they already have.
    const reservation = await reserveEmail();
    if (!reservation && !isDev) return { ok: false, reason: "mail_closed" };

    try {
        const issued = await issueEmailSignIn(rawEmail);
        if (!issued.ok) return issued;

        // Local development only: lets you sign in without a working mailbox.
        // Never in production — a code in the logs is a code anyone with log
        // access can use.
        if (isDev) {
            console.log(`[email-signin] DEV ONLY - code for ${issued.email}: ${issued.code}`);
        }
        if (!reservation) return { ok: true };

        try {
            await sendSignInEmail(reservation, issued, baseUrl, callbackUrl);
        } catch (err) {
            // Never the error itself: the mail server's answer is part of its
            // message, and that answer names the recipient.
            const failure = describeMailFailure(err);
            console.error(`[email-signin] Failed to send the sign-in email: ${failure.text}`);
            // The row stays: its counters must survive, and the code simply
            // expires. In development the code above is still usable.
            return isDev
                ? { ok: true }
                : { ok: false, reason: "mail_failed", outcome: failure.outcome, recipientNeverSent: failure.recipientNeverSent };
        }

        return { ok: true };
    } finally {
        await reservation?.release();
    }
}
