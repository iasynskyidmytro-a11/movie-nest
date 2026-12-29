import { getSessionUserId } from "@/lib/auth/require-user";
import { prisma } from "@/lib/prisma";
import { isSameOrigin, forbiddenResponse } from "@/lib/request-security";
import { NextRequest, NextResponse } from "next/server";
import { reserveEmail } from "@/lib/mail-budget";
import { describeMailFailure } from "@/lib/mailer";
import { RateLimitUnavailableError } from "@/lib/rate-limit";
import { errorKind } from "@/lib/error-kind";
import { verifyDeleteToken, type DeleteTokenFailure } from "@/lib/auth/delete-token";
import { clearSessionCookies } from "@/lib/auth/session-cookie";
import { readSessionState } from "@/lib/auth/session-state";
import fs from "fs";
import path from "path";
import { noStore } from "@/lib/no-store";

const TOKEN_ERRORS: Record<DeleteTokenFailure, string> = {
    invalid:    "Confirmation link invalid",
    expired:    "Confirmation link expired",
    wrong_user: "Confirmation link is for another account",
};

/**
 * What became of the deletion after its transaction ended in an error. The
 * error itself does not say: the answer to COMMIT can be lost after
 * PostgreSQL has carried it out. So the database is asked. The last three
 * outcomes are one to the person, "couldn't confirm", and are told apart in the
 * log only.
 *
 * `transactionId` is the transaction in which this request deleted the row.
 * Without one, this request has deleted nothing.
 */
async function deletionAfterError(
    userId: string,
    transactionId: string | undefined,
): Promise<
    | "done" | "done by another request"
    | "the account is still there" | "its transaction has no known end" | "the database could not be asked"
> {
    try {
        // FOR KEY SHARE waits for a deletion that is still being decided. A
        // plain SELECT would find the row of an account that is about to be gone.
        const account = await prisma.$queryRaw<unknown[]>`
            SELECT "id" FROM "User" WHERE "id" = ${userId} FOR KEY SHARE`;
        if (account.length > 0) return "the account is still there";
        if (transactionId === undefined) return "done by another request";

        const [{ status }] = await prisma.$queryRaw<Array<{ status: string | null }>>`
            SELECT pg_xact_status(${transactionId}::text::xid8) AS "status"`;
        if (status === "committed") return "done";
        if (status === "aborted") return "done by another request";
        return "its transaction has no known end";
    } catch {
        return "the database could not be asked";
    }
}

/**
 * Step 2 of account deletion: deletes the signed-in account once the token
 * from the confirmation email (`POST /api/account/delete/request`) checks
 * out. Every account deletes this way; accepting anything but the emailed
 * token here would let a caller skip the email step.
 *
 * Deleting the user row deletes every session of the account with it
 * (`UserSession`, ON DELETE CASCADE), on every device. The success answer
 * also removes this browser's session cookie, so the page has no sign-out
 * step of its own to get wrong. No other answer touches the cookie, also
 * when the account may already be gone.
 *
 * Success is answered, and the notice sent, by the one request whose own
 * transaction deleted the account. Another one that confirms at the same
 * moment gets the 401 of an account that is gone. The answer is 500 when the
 * account is still there or the database cannot say what happened: the page
 * then says "couldn't confirm". A second attempt shows the outcome once the
 * database answers again; while the failure lasts, it may end the same way.
 */
export const POST = noStore(async function POST(request: NextRequest) {
    if (!isSameOrigin(request)) return forbiddenResponse();

    const userId = await getSessionUserId();
    if (!userId) {
        // "Nobody" has two meanings, and here the difference is shown to
        // the person: a session that could not be checked because the
        // database did not answer is not known to have ended, and must not
        // be reported as if it had.
        const state = await readSessionState(request);
        if (state.status === "unavailable") {
            return NextResponse.json(
                { error: "Service temporarily unavailable" },
                { status: 503, headers: { "Retry-After": "30" } },
            );
        }
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    let body: { token?: unknown } | null;
    try {
        body = (await request.json()) as { token?: unknown } | null;
    } catch {
        return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    // Read fresh on every call: the checks below must hold at the moment of
    // deletion, not at the moment the confirmation page was rendered.
    const user = await prisma.user.findUnique({
        where:  { id: userId },
        select: { email: true },
    });

    if (!user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // The token must belong to the session user and to the account's
    // current email.
    const token = typeof body?.token === "string" ? body.token : "";
    if (!token) {
        return NextResponse.json({ error: "Email confirmation required" }, { status: 400 });
    }
    const check = verifyDeleteToken(token, { userId, email: user.email });
    if (!check.valid) {
        return NextResponse.json({ error: TOKEN_ERRORS[check.reason] }, { status: 400 });
    }

    let transactionId: string | undefined;
    try {
        await prisma.$transaction(async (tx) => {
            await tx.user.delete({ where: { id: userId } });
            // Only after the delete: it throws when it finds no row, so an id
            // that is known always belongs to a transaction that deleted one.
            const [current] = await tx.$queryRaw<Array<{ id: string }>>`SELECT pg_current_xact_id()::text AS "id"`;
            transactionId = current.id;
        });
    } catch (err) {
        const deletion = await deletionAfterError(userId, transactionId);
        if (deletion === "done by another request") {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        if (deletion !== "done") {
            console.error(`[account/delete] a deletion is not confirmed: ${deletion} (${errorKind(err)})`);
            return NextResponse.json({ error: "Deletion failed" }, { status: 500 });
        }
    }

    // To the address the account had in the database, read above. The session
    // holds the one from the sign-in.
    try {
        const reservation = await reserveEmail();
        if (reservation) {
            try {
                const templatePath = path.join(process.cwd(), "emails", "account-deleted.html");
                const html = fs.readFileSync(templatePath, "utf8")
                    .replace("[footer-year]", new Date().getFullYear().toString());
                await reservation.send({
                    to: user.email,
                    subject: "Your Movie Nest account has been deleted",
                    html,
                    // Deletion is a hard delete: nothing can be restored, so the
                    // notice must not promise that support can help. Keep this
                    // text in step with emails/account-deleted.html.
                    text: "Your Movie Nest account has been permanently deleted. Your library and account data were removed and cannot be restored.\n\nIf you performed this action, no further steps are required.\n\nIf this was not you, someone else was able to sign in as you. Change the password of your email account right away, and of your Google account if you sign in with Google.",
                });
            } finally {
                await reservation.release();
            }
        } else {
            console.error("[account/delete] Deletion email not sent: the site sends no more emails for now");
        }
    } catch (err) {
        // The account is gone whatever happens to this notice. Only the
        // kind of the failure is logged: the error object itself holds
        // the address of the account that was just deleted.
        if (err instanceof RateLimitUnavailableError) {
            console.error("[account/delete] Deletion email not sent: the limit on emails could not be checked");
        } else {
            console.error(`[account/delete] Failed to send deletion email: ${describeMailFailure(err).text}`);
        }
    }

    const response = NextResponse.json({ success: true });
    clearSessionCookies(request, response);
    return response;
});
