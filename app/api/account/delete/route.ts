import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isSameOrigin, forbiddenResponse } from "@/lib/request-security";
import { NextRequest, NextResponse } from "next/server";
import { sendEmail, describeMailFailure } from "@/lib/mailer";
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
 * Step 2 of account deletion: deletes the signed-in account once the token
 * from the confirmation email (`POST /api/account/delete/request`) checks
 * out. Every account deletes this way; accepting anything but the emailed
 * token here would let a caller skip the email step.
 *
 * Deleting the user row deletes every session of the account with it
 * (`UserSession`, ON DELETE CASCADE), on every device. The success answer
 * also removes this browser's session cookie, so the page has no sign-out
 * step of its own to get wrong. The cookie is touched ONLY after the
 * deletion went through: earlier returns and a failed deletion leave it
 * alone. A deletion that fails at its very last step can still have
 * happened, so the page says "couldn't confirm" and a second attempt
 * answers 401 for an account that is gone.
 */
export const POST = noStore(async function POST(request: NextRequest) {
    if (!isSameOrigin(request)) return forbiddenResponse();

    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
        // "Nobody" has two meanings, and here the difference is shown to
        // the person: a session that could not be checked because the
        // database did not answer has NOT ended, and must not be reported
        // as if it had.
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
        where:  { id: session.user.id },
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
    const check = verifyDeleteToken(token, { userId: session.user.id, email: user.email });
    if (!check.valid) {
        return NextResponse.json({ error: TOKEN_ERRORS[check.reason] }, { status: 400 });
    }

    try {
        await prisma.$transaction(async (tx) => {
            await tx.user.delete({ where: { id: session.user.id } });
        });
    } catch {
        return NextResponse.json({ error: "Deletion failed" }, { status: 500 });
    }

    if (session.user.email) {
        try {
            const templatePath = path.join(process.cwd(), "emails", "account-deleted.html");
            const html = fs.readFileSync(templatePath, "utf8")
                .replace("[footer-year]", new Date().getFullYear().toString());
            await sendEmail({
                to: session.user.email,
                subject: "Your Movie Nest account has been deleted",
                html,
                // Deletion is a hard delete: nothing can be restored, so the
                // notice must not promise that support can help. Keep this
                // text in step with emails/account-deleted.html.
                text: "Your Movie Nest account has been permanently deleted. Your library and account data were removed and cannot be restored.\n\nIf you performed this action, no further steps are required.\n\nIf this was not you, someone else was able to sign in as you. Change the password of your email account right away, and of your Google account if you sign in with Google.",
            });
        } catch (err) {
            // The account is gone whatever happens to this notice. Only the
            // kind of the failure is logged: the error object itself holds
            // the address of the account that was just deleted.
            console.error(`[account/delete] Failed to send deletion email: ${describeMailFailure(err).text}`);
        }
    }

    const response = NextResponse.json({ success: true });
    clearSessionCookies(request, response);
    return response;
});
