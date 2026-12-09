import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isSameOrigin, forbiddenResponse } from "@/lib/request-security";
import { limitRefusal, limitRefusalReturnable } from "@/lib/rate-limit";
import { buildDeleteToken } from "@/lib/auth/delete-token";
import { sendEmail, describeMailFailure } from "@/lib/mailer";
import { emailLimitKey } from "@/lib/email-limit-key";
import { appBaseUrl } from "@/lib/app-url";
import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { noStore } from "@/lib/no-store";

/**
 * Step 1 of account deletion: emails a signed confirmation link. Nothing is
 * deleted or stored here - the deletion itself happens in
 * `POST /api/account/delete` after the user opens the link and confirms on
 * `/settings/delete-account`. Every account deletes this way.
 */
export const POST = noStore(async function POST(request: NextRequest) {
    if (!isSameOrigin(request)) return forbiddenResponse();

    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
        where:  { id: session.user.id },
        select: { email: true },
    });

    if (!user) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Counts attempts, not deliveries: a failing SMTP also burns the quota,
    // which keeps a broken mail server from being hammered. Recovery is the
    // one-hour window. This limit is NEVER given back: the route has no
    // limit per network address, so it is the only thing between one
    // account and endless requests while the mail server is down.
    //
    // 429 when the limit refuses; 503 when the limit could not be checked -
    // the email is not sent without the check.
    const refusal = await limitRefusal({ scope: "delete-request:user", id: session.user.id }, 3, 60 * 60 * 1000);
    if (refusal) return refusal;

    // The same number per MAILBOX, whichever account asks: an account that
    // is deleted and made again for the same address gets a new id, so the
    // limit above starts from zero for it; this one does not, and without it
    // repeated create-and-delete rounds keep filling one mailbox. Counted
    // under the form of the address the limits use, not the account's own.
    //
    // This one counts EMAILS, so a request is taken off it again when the
    // send fails at a point where the mail server was never told the
    // address (below).
    const perMailbox = await limitRefusalReturnable({ scope: "delete-request:email", id: emailLimitKey(user.email) }, 3, 60 * 60 * 1000);
    if (perMailbox.refusal) return perMailbox.refusal;

    try {
        const token      = buildDeleteToken(session.user.id, user.email);
        const baseUrl    = appBaseUrl(request.nextUrl.origin);
        const confirmUrl = `${baseUrl}/settings/delete-account?token=${encodeURIComponent(token)}`;

        const templatePath = path.join(process.cwd(), "emails", "delete-account-confirm.html");
        const html = fs.readFileSync(templatePath, "utf8")
            .replace(/\[confirm-link\]/g, confirmUrl)
            .replace(/\[footer-year\]/g, new Date().getFullYear().toString());

        await sendEmail({
            to:      user.email,
            subject: "Movie Nest: confirm account deletion",
            html,
            text:
                "We received a request to permanently delete your Movie Nest account. Nothing has been deleted yet.\n\n" +
                `To continue, open this link and confirm on the page:\n${confirmUrl}\n\n` +
                "The link expires in 30 minutes and works only while you are signed in to this account.\n\n" +
                "If you didn't request this, you can safely ignore this email - your account stays as it is.",
        });
    } catch (err) {
        // Never the link or the token, and never the error itself: a mail
        // server's answer names the recipient. Only what kind of failure
        // it was (`lib/mailer.ts`).
        const failure = describeMailFailure(err);
        console.error(`[account/delete/request] Failed to send confirmation email: ${failure.text}`);
        // The mailbox gets its request back only when the mail server was
        // certainly never told the address - not when it refused the
        // recipient, not when the result is unknown. The limit per account
        // above keeps it either way. Cannot fail, is not tried twice, and
        // does not change the answer.
        if (failure.outcome === "not_accepted" && failure.recipientNeverSent) await perMailbox.giveBack?.();
        return NextResponse.json({ error: "Email failed" }, { status: 502 });
    }

    return NextResponse.json({ ok: true });
});
