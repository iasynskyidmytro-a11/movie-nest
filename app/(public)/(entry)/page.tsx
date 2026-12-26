import type { Metadata } from "next";
import { Suspense } from "react";
import { HomeNotifications } from "@/components/home-notifications";
import { HEADING, StartLink } from "@/components/landing/shared";

export const metadata: Metadata = {
    title: "Movie Nest - Your Personal Film Collection",
    description:
        "Build your personal movie and series library. Track what you've watched, save what you want to see, and discover what's next.",
};

/** The text on the first screen. What lies below it: @below/page.tsx. */
export default function HomePage() {
    return (
        <>
            <Suspense fallback={null}><HomeNotifications /></Suspense>
            <div className="landing-hero-text pointer-events-auto">
                <h1 className={`${HEADING} text-[clamp(2.3rem,4.3vw,4.4rem)]`}>
                    More than movies. <br />
                    <span className="text-amber-400">Your collection.</span>
                </h1>
                <p className="mb-9 mt-6 text-lg text-zinc-300 text-pretty">
                    Keep track of what you&apos;ve watched, discover what to watch next, and build your own collection of movies and TV shows.
                </p>
                <StartLink>Create your Nest</StartLink>
            </div>
        </>
    );
}
