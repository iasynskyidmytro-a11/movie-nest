"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "@/hooks/use-toast";
import { useHydrated } from "@/hooks/use-hydrated";
import { EmailCodeSignIn } from "@/components/email-code-sign-in";
import { HEADING } from "@/components/landing/shared";
import { GoogleAuthButton } from "@/components/ui/google-auth-button";
import { SeparatorWithText } from "@/components/ui/separator-with-text";
import { UNAVAILABLE_MESSAGE } from "@/lib/retry-after";

// `?error=` values a failed Google sign-in comes back with: NextAuth's own
// (`pages.error`) and that of our `signIn` callback, both in lib/auth.ts.
const ERROR_MESSAGES: Record<string, string> = {
    AccessDenied:          "Google did not confirm this email address. Sign in with a code sent to your email instead.",
    OAuthAccountNotLinked: "We could not connect this Google account. Sign in with a code sent to your email instead.",
    RateLimit:             "Too many attempts. Please try again later.",
    SignInUnavailable:     UNAVAILABLE_MESSAGE,
};
const ERROR_FALLBACK = "An authentication error occurred. Please try again.";

const LINK = "text-zinc-300 underline underline-offset-2 transition-colors hover:text-amber-400";

/**
 * The one way in: a code (and a link) sent to the email address, or Google.
 * There is no separate sign-up - an address that has no account yet gets one
 * on its first sign-in, which is why the terms notice sits on this page.
 *
 * Also the second half of a Google sign-in whose address Google does not
 * host: Google's callback sends the visitor here with `?email=…&googleLink=…`
 * and <EmailCodeSignIn> confirms the address with the emailed code.
 *
 * /login/code, /signup, /forgot-password, /reset-password and /verify-email
 * redirect here (next.config.js).
 */
export default function Login() {
    const hydrated = useHydrated();
    const router = useRouter();
    const searchParams = useSearchParams();
    // Arrived from a Google sign-in that needs the address confirmed: the
    // visitor has just chosen Google, so do not offer it again.
    const finishingGoogle = Boolean(searchParams.get("googleLink"));

    useEffect(() => {
        const error = searchParams.get("error");
        if (!error) return;

        toast({
            variant:     "destructive",
            title:       "Sign-in failed",
            description: ERROR_MESSAGES[error] ?? ERROR_FALLBACK,
        });

        // Drop only `error`; `callbackUrl` and the rest must survive.
        const params = new URLSearchParams(searchParams.toString());
        params.delete("error");
        router.replace(params.size > 0 ? `?${params}` : window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <>
            <main className="login-block pointer-events-auto">
                <h1 className={`${HEADING} login-heading`}>
                    Sign in to <span className="text-amber-400">your Nest.</span>
                </h1>
                {/* Only with its scripts. Before them an address typed here would be lost, and Enter
                    would load the page again without `callbackUrl`. */}
                {hydrated && (
                    <div className="login-form">
                        <EmailCodeSignIn />
                        {!finishingGoogle && (
                            <>
                                <SeparatorWithText text="or" className="login-or" />
                                <GoogleAuthButton />
                            </>
                        )}
                        <p className="mt-4 text-sm text-zinc-400 text-pretty">
                            By continuing, you agree to our{" "}
                            <Link href="/terms" className={LINK}>Terms of Service</Link>
                            {" "}and{" "}
                            <Link href="/privacy" className={LINK}>Privacy Policy</Link>.
                        </p>
                    </div>
                )}
            </main>
        </>
    );
}
