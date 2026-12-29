"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { readApiError } from "@/lib/api-error";

const FALLBACK = "Something went wrong. Please try again.";

const ERROR_MESSAGES: Record<string, string> = {
    "Email confirmation required":
        "This confirmation link is not valid. Request a new one in Settings.",
    "Confirmation link invalid":
        "This confirmation link is not valid. Request a new one in Settings.",
    "Confirmation link expired":
        "This confirmation link has expired. Request a new one in Settings.",
    "Confirmation link is for another account":
        "This link was issued for a different account. Sign in to that account and open the link again.",
    "Unauthorized":
        "Your session is no longer valid. Sign in again and reopen the link from the email. If the account was already deleted, there is nothing left to do.",
    // Neither of the two says "nothing was deleted" or "you are still signed
    // in". The first is shown when the session could not be checked - its
    // state is then not known. The second is shown when the account is still
    // there, or when the database could not say what became of the deletion.
    // Once the database answers again, another try shows it: an account that
    // is gone answers "Unauthorized" above. While the failure lasts, the
    // outcome may stay unknown.
    "Service temporarily unavailable":
        "Movie Nest is temporarily unavailable. Please try again in a minute.",
    "Deletion failed":
        "We couldn't confirm that the account was deleted. Please try again.",
};

// Where the browser goes once the account is gone. The home page shows a
// "your account was deleted" notice for this address.
const AFTER_DELETION_PATH = "/?deleted=true";

/**
 * Final step of account deletion, which is confirmed by an emailed link.
 * Rendered by /settings/delete-account once the token from the URL has
 * passed a first server-side check. Deletion happens only on the button
 * press, via POST — opening the page never deletes anything.
 *
 * There is no sign-out step afterwards: a successful answer means the
 * account and every one of its sessions are gone, and that same answer has
 * already removed this browser's session cookie
 * (`app/api/account/delete/route.ts`). All that is left is to leave the
 * page.
 *
 * Anything but a success clears nothing in this browser. Whether the
 * account still exists is then not always known, so no message claims it.
 */
export function DeleteAccountConfirm({ token, email }: { token: string; email: string }) {
    const [loading, setLoading] = useState(false);
    const [error, setError]     = useState("");
    const [deleted, setDeleted] = useState(false);

    async function handleDelete() {
        setLoading(true);
        setError("");

        let res: Response;
        try {
            res = await fetch("/api/account/delete", {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    JSON.stringify({ token }),
            });
        } catch {
            setError(FALLBACK);
            setLoading(false);
            return;
        }

        if (!res.ok) {
            const reason = await readApiError(res);
            setError(ERROR_MESSAGES[reason ?? ""] ?? FALLBACK);
            setLoading(false);
            return;
        }

        setDeleted(true);
        // A real page load, not a client-side navigation: everything this
        // tab still holds in memory about the signed-in person must go.
        window.location.assign(new URL(AFTER_DELETION_PATH, window.location.origin).href);
    }

    if (deleted) {
        return (
            <div className="flex flex-col gap-3">
                <p className="text-sm text-gray-800 dark:text-zinc-200">
                    Your account has been deleted.
                </p>
                <p className="text-xs text-zinc-700 dark:text-zinc-300">Taking you to the home page...</p>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <p className="text-sm text-gray-800 dark:text-zinc-200">
                You are about to permanently delete the account{" "}
                <span className="font-semibold break-all">{email}</span>.
            </p>
            <p className="text-xs text-zinc-700 dark:text-zinc-300">
                Your library (Nest, Planned, Watchlist) and all account data will be removed.
                This cannot be undone.
            </p>
            {error && (
                <p className="text-xs text-red-500">{error}</p>
            )}
            <div className="flex gap-2">
                <Button
                    type="button"
                    onClick={() => void handleDelete()}
                    disabled={loading}
                    size="sm"
                    className="bg-red-600 hover:bg-red-700 text-white"
                >
                    {loading ? "Deleting..." : "Delete permanently"}
                </Button>
                {loading ? (
                    <Button type="button" variant="outline" size="sm" disabled>
                        Cancel
                    </Button>
                ) : (
                    <Button asChild variant="outline" size="sm">
                        <Link href="/settings">Cancel</Link>
                    </Button>
                )}
            </div>
        </div>
    );
}
