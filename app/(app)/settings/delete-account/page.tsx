import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { requireUserId, SESSION_EXPIRED_PATH } from "@/lib/auth/require-user";
import { prisma } from "@/lib/prisma";
import { Container } from "@/components/ui/container";
import { verifyDeleteToken } from "@/lib/auth/delete-token";
import { DeleteAccountConfirm } from "@/components/delete-account-confirm";

// The confirmation token sits in this page's URL — never pass that URL on
// to another site as a Referer.
export const metadata: Metadata = {
    title:    "Confirm account deletion - Movie Nest",
    referrer: "no-referrer",
};

// Always rendered per request (session + token dependent) — never served
// from a cache.
export const dynamic = "force-dynamic";

type Blocked = "invalid" | "expired" | "wrong_user";

const BLOCKED_COPY: Record<Blocked, { title: string; text: string }> = {
    invalid: {
        title: "This link is not valid",
        text:  "Open the link from the most recent confirmation email, or request a new one in Settings.",
    },
    expired: {
        title: "This link has expired",
        text:  "Confirmation links work for 30 minutes. Request a new one in Settings.",
    },
    wrong_user: {
        title: "This link is for a different account",
        text:  "Sign out, sign in to the account you want to delete, and open the link again.",
    },
};

/**
 * Landing page of the "confirm account deletion" email link. Opening it is
 * read-only: the token is only checked so a dead link is reported right
 * away. The deletion itself is a POST from <DeleteAccountConfirm>, where
 * every check runs again on the server.
 */
export default async function DeleteAccountConfirmPage({
    searchParams,
}: {
    searchParams: Promise<{ token?: string | string[] }>;
}) {
    const userId = await requireUserId();
    const { token: rawToken } = await searchParams;
    const token = typeof rawToken === "string" ? rawToken : "";

    const user = await prisma.user.findUnique({
        where:  { id: userId },
        select: { email: true },
    });

    // Deleted between the session check and this read.
    if (!user) redirect(SESSION_EXPIRED_PATH);

    let blocked: Blocked | null = null;
    if (!token) {
        blocked = "invalid";
    } else {
        const check = verifyDeleteToken(token, { userId, email: user.email });
        if (!check.valid) blocked = check.reason;
    }

    return (
        <div className="flex flex-col h-full overflow-y-auto">
            <Container className="px-4 sm:px-6 lg:px-8 [@media(max-height:1080px)]:max-w-[1200px] pt-8 pb-10 max-w-[75rem]">

                <div className="rounded-2xl border border-white/90 dark:border-zinc-700 bg-white/70 dark:bg-zinc-900 p-4 sm:p-6 flex flex-col gap-8">
                    <div className="flex items-center gap-3">
                        <AlertTriangle className="w-7 h-7 text-red-700 dark:text-red-400" />
                        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Delete Account</h1>
                    </div>

                    <div className="rounded-xl border border-red-300 dark:border-red-500/40 bg-white dark:bg-zinc-800/60 px-4 py-4">
                        {blocked ? (
                            <div className="flex flex-col gap-3">
                                <p className="text-sm font-medium text-gray-800 dark:text-zinc-200">
                                    {BLOCKED_COPY[blocked].title}
                                </p>
                                <p className="text-xs text-zinc-700 dark:text-zinc-300">
                                    {BLOCKED_COPY[blocked].text}
                                </p>
                                <p className="text-xs text-zinc-700 dark:text-zinc-300">
                                    Signed in as <span className="font-semibold break-all">{user.email}</span>. Nothing has been deleted.
                                </p>
                                <div>
                                    <Link
                                        href="/settings"
                                        className="inline-block text-xs px-3 py-1.5 rounded-lg border border-gray-300 dark:border-zinc-700 text-gray-700 dark:text-zinc-300 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors"
                                    >
                                        Back to Settings
                                    </Link>
                                </div>
                            </div>
                        ) : (
                            <DeleteAccountConfirm token={token} email={user.email} />
                        )}
                    </div>
                </div>

            </Container>
        </div>
    );
}
