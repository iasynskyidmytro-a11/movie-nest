"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { readApiError } from "@/lib/api-error";
import { UNAVAILABLE_MESSAGE } from "@/lib/retry-after";

const EMAIL_ERROR_FALLBACK = "Something went wrong. Please try again.";
const EMAIL_ERROR_MESSAGES: Record<string, string> = {
    "Email failed": "We couldn't send the email. Please try again in a few minutes.",
    // 401 is also what this route answers while the database is down and
    // the session could not be checked - so not "your session has ended".
    "Unauthorized": "We couldn't verify your session. Reload the page and try again.",
};

/**
 * "Delete Account" in Settings. Nothing is deleted here: the button only
 * asks the server to email a confirmation link. The deletion happens on
 * /settings/delete-account after the user opens that link and confirms.
 */
export function DeleteAccountForm() {
    const [open, setOpen]           = useState(false);
    const [error, setError]         = useState("");
    const [loading, setLoading]     = useState(false);
    const [emailSent, setEmailSent] = useState(false);

    function cancel() {
        setOpen(false);
        setError("");
        setEmailSent(false);
    }

    async function handleSendEmail() {
        setLoading(true);
        setError("");

        try {
            const res = await fetch("/api/account/delete/request", { method: "POST" });

            if (!res.ok) {
                const reason = await readApiError(res);
                setError(
                    res.status === 429
                        ? "Too many attempts. Please try again in an hour."
                        // The limit on these emails could not be checked: nothing was sent.
                        : res.status === 503
                            ? UNAVAILABLE_MESSAGE
                            : EMAIL_ERROR_MESSAGES[reason ?? ""] ?? EMAIL_ERROR_FALLBACK,
                );
                return;
            }

            // Only a confirmed send flips the form into the "check your inbox" state.
            setEmailSent(true);
        } catch {
            setError(EMAIL_ERROR_FALLBACK);
        } finally {
            setLoading(false);
        }
    }

    if (!open) {
        return (
            <button
                type="button"
                onClick={() => setOpen(true)}
                className="text-xs px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
            >
                Delete Account
            </button>
        );
    }

    return (
        <div className="flex flex-col gap-2 w-full">
            <p className="text-xs text-zinc-700 dark:text-zinc-300">
                {emailSent
                    ? "Confirmation email sent. Open the link in it within 30 minutes to finish deleting your account. If it doesn't arrive, check your spam folder or send it again."
                    : "We'll email you a confirmation link. Nothing is deleted until you open that link and confirm."}
            </p>
            {error && (
                <p className="text-xs text-red-500">{error}</p>
            )}
            <div className="flex gap-2">
                <Button
                    type="button"
                    onClick={() => void handleSendEmail()}
                    disabled={loading}
                    size="sm"
                    className="bg-red-600 hover:bg-red-700 text-white"
                >
                    {loading ? "Sending..." : emailSent ? "Send again" : "Send confirmation email"}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={cancel}
                    disabled={loading}
                >
                    {emailSent ? "Close" : "Cancel"}
                </Button>
            </div>
        </div>
    );
}
