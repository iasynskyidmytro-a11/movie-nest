"use client";

import { useState } from "react";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { safeCallbackUrl } from "@/lib/safe-callback-url";
import { readPendingGoogleLink, clearPendingGoogleLink } from "@/lib/pending-google-link";
import { SIGN_IN_UNAVAILABLE_MESSAGE } from "@/lib/retry-after";

const FALLBACK = "Something went wrong. Please try again.";

// `error` values returned by signIn("email-code") — see lib/auth.ts.
const SIGN_IN_ERRORS: Record<string, string> = {
    EmailLinkInvalid: "This link no longer works - it was already used, the code from the same email was used, or a newer email replaced it.",
    EmailLinkExpired: "This link has expired. Links work for 10 minutes.",
    RateLimit:        "Too many attempts. Please try again later.",
    // The link could not be checked at all (a limit's store or the database
    // did not answer). The link is not used up by that.
    SignInUnavailable: SIGN_IN_UNAVAILABLE_MESSAGE,
};
const LINK_IS_DEAD = new Set(["EmailLinkInvalid", "EmailLinkExpired"]);

/**
 * Body of /login/link — where the "Sign in" button of the sign-in email
 * leads. Opening the page signs nobody in: the session is created only by
 * pressing the button (a POST), so a mail scanner that pre-fetches links
 * cannot use the link up or sign itself in.
 */
export function EmailLinkSignIn() {
    const searchParams = useSearchParams();
    const token        = searchParams.get("token") ?? "";
    const callbackUrl  = safeCallbackUrl(searchParams.get("callbackUrl"));

    const [busy, setBusy]   = useState(false);
    const [error, setError] = useState(token ? "" : SIGN_IN_ERRORS.EmailLinkInvalid);
    const [dead, setDead]   = useState(!token);

    async function finish() {
        setBusy(true);
        setError("");
        try {
            // If THIS browser has a Google sign-in waiting for this mailbox
            // to be confirmed, hand it over as well. The emailed link itself
            // never carries it — see lib/auth/google-pending.ts. signIn()
            // serializes every option as text, so an absent value is left out.
            const googleLink = readPendingGoogleLink();
            const res = await signIn("email-code", {
                redirect: false,
                token,
                ...(googleLink ? { googleLink } : {}),
            });
            if (!res || res.error) {
                const key = res?.error ?? "";
                setError(SIGN_IN_ERRORS[key] ?? FALLBACK);
                if (LINK_IS_DEAD.has(key)) setDead(true);
                setBusy(false);
                return;
            }
            clearPendingGoogleLink();
            // Full navigation: the new session cookie must reach the server.
            window.location.assign(callbackUrl ?? "/auth/redirect");
        } catch {
            setError(FALLBACK);
            setBusy(false);
        }
    }

    const codePageHref = callbackUrl
        ? `/login?callbackUrl=${encodeURIComponent(callbackUrl)}`
        : "/login";

    return (
        <div className="mt-10 w-full max-w-sm space-y-4 text-center">
            <h2 className="text-xl font-semibold text-white">
                {dead ? "Link not valid" : "Finish signing in"}
            </h2>
            {!dead && (
                <p className="text-sm text-zinc-300">
                    Press the button to sign in to Movie Nest on this device.
                </p>
            )}
            {error && <p className="text-sm text-red-400">{error}</p>}
            {dead ? (
                <Button asChild className="w-full bg-amber-400 text-black hover:bg-amber-500 transition-all duration-300">
                    <Link href={codePageHref}>Get a new code</Link>
                </Button>
            ) : (
                <Button
                    type="button"
                    onClick={() => void finish()}
                    disabled={busy}
                    className="w-full bg-amber-400 text-black hover:bg-amber-500 transition-all duration-300"
                >
                    {busy ? "Signing in..." : "Sign in"}
                </Button>
            )}
        </div>
    );
}
