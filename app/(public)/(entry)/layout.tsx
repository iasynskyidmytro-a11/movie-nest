import type { ReactNode } from "react";
import { EntryPage } from "@/components/landing/entry-page";
import { PosterWall } from "@/components/landing/posters";
import { PublicNav } from "@/components/public-nav";
import { PageSky } from "@/components/starry-sky";
import { Container } from "@/components/ui/container";
import { LANDING_IMAGES } from "@/lib/env";
import { readLandingImages } from "@/lib/landing-images";
import "@/styles/landing.css";
import "@/styles/login.css";

// Rendered on request. A static page would be kept by the browser for minutes, and a click
// on "Sign in" by a visitor who has signed in meanwhile in another tab would not reach
// proxy.ts, which sends them to their library.
export const dynamic = "force-dynamic";

const { wall } = readLandingImages(LANDING_IMAGES);

/**
 * The first screen of the home page and of the sign-in page: one wall of posters that goes
 * on drifting when the visitor goes from one to the other. No check of the session belongs
 * here, as a layout is not rendered again then.
 */
export default function EntryLayout({ children, below }: { children: ReactNode; below: ReactNode }) {
    return (
        <EntryPage>
            <PageSky />
            <PublicNav />
            <section className="landing-hero">
                {wall.length > 0 && <PosterWall posters={wall} />}
                {/* Lets the mouse through to the wall. */}
                <Container className="pointer-events-none relative px-4 sm:px-6 lg:px-8">{children}</Container>
            </section>
            {below}
        </EntryPage>
    );
}
