"use client";

import { Suspense, useEffect } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "@/hooks/use-toast";
import { LandingInfo } from "@/components/landing-info";
import { AuthCanvas } from "@/components/auth-canvas";
import { PublicNav } from "@/components/public-nav";
import { Footer } from "@/components/footer";
import { GoogleAuthButton } from "@/components/ui/google-auth-button";
import { SeparatorWithText } from "@/components/ui/separator-with-text";
import { EmailCodeSignIn } from "@/components/email-code-sign-in";

// `?error=` values NextAuth sends back here after a failed Google sign-in
// (`pages.error` in lib/auth.ts).
const ERROR_MESSAGES: Record<string, string> = {
    AccessDenied:          "Google did not confirm this email address. Sign in with a code sent to your email instead.",
    OAuthAccountNotLinked: "We could not connect this Google account. Sign in with a code sent to your email instead.",
    RateLimit:             "Too many attempts. Please try again later.",
};
const ERROR_FALLBACK = "An authentication error occurred. Please try again.";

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
function LoginContent() {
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
        <div className="min-h-screen bg-black flex flex-col">
            <AuthCanvas />
            <div className="relative z-10 flex flex-col min-h-screen">
                <PublicNav hideAuthLinks />
                <main className="flex-1 flex flex-col items-center justify-center px-4 py-12">
                    <div id="auth-content" className="flex flex-col items-center w-full">
                        <LandingInfo />
                        <motion.div
                            key="login-container"
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            className="mt-10 w-full max-w-sm space-y-3"
                        >
                            <EmailCodeSignIn />
                            {!finishingGoogle && (
                                <>
                                    <SeparatorWithText text="or" />
                                    <GoogleAuthButton className="w-full bg-zinc-900/90 border-zinc-700 text-white hover:bg-white hover:text-black transition-all duration-300" />
                                </>
                            )}
                            <p className="text-center text-xs text-zinc-500">
                                By continuing, you agree to our{" "}
                                <Link href="/terms" className="underline underline-offset-2 hover:text-zinc-300 transition-colors">Terms of Service</Link>
                                {" "}and{" "}
                                <Link href="/privacy" className="underline underline-offset-2 hover:text-zinc-300 transition-colors">Privacy Policy</Link>.
                            </p>
                        </motion.div>
                    </div>
                </main>
                <Footer />
            </div>
        </div>
    );
}

export default function Login() {
    return (
        <Suspense fallback={null}>
            <LoginContent />
        </Suspense>
    );
}
