import type { Metadata } from "next";
import { Suspense } from "react";
import { ScreenSky } from "@/components/starry-sky";
import { Glitch } from "@/components/ui/glitch";
import { EmailLinkSignIn } from "@/components/email-link-sign-in";

// The sign-in token sits in this page's URL — never pass that URL on to
// another site as a Referer.
export const metadata: Metadata = {
    title:    "Sign in - Movie Nest",
    referrer: "no-referrer",
};

/**
 * Landing page of the "Sign in" button in the sign-in email. Public (under
 * /login). Rendering it signs nobody in — see <EmailLinkSignIn>.
 */
export default function EmailLinkSignInPage() {
    return (
        <main className="relative isolate min-h-screen bg-black flex flex-col items-center pt-80 px-4">
            <ScreenSky alwaysDark />
            {/* The form comes later than the sky, and a message can make it higher. */}
            <div data-sky-clear className="flex w-full min-h-80 flex-col items-center">
                <Glitch fontSize={80} maxVw={14}>Movie Nest</Glitch>
                <Suspense fallback={null}>
                    <EmailLinkSignIn />
                </Suspense>
            </div>
        </main>
    );
}
