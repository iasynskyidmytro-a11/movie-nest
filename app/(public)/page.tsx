import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Footer } from "@/components/footer";
import { BackgroundCanvas } from "@/components/background-canvas";
import { HeroTitle } from "@/components/hero-title";
import { Container } from "@/components/ui/container";
import { HowItWorks } from "@/components/how-it-works";
import { PublicNav } from "@/components/public-nav";
import { ForceDark } from "@/components/force-dark";
import { HomeNotifications } from "@/components/home-notifications";
import { Suspense } from "react";
import { getHomePreview } from "@/lib/home-preview";

export const metadata: Metadata = {
    title: "Movie Nest - Your Personal Film Collection",
    description:
        "Build your personal movie and series library. Track what you've watched, save what you want to see, and discover what's next.",
};


// Rendered on request, never at build time: the "How it works" block shows
// titles from the catalogue, so prerendering would need a reachable database
// at `next build`. The queries are not run per request: lib/home-preview.ts
// keeps the result in memory.
export const dynamic = "force-dynamic";

export default async function HomePage() {
    // Catalogue preview for "How it works". Never throws; `null` when there is
    // no complete set of lists (database unreachable with nothing remembered,
    // or the catalogue empty or incomplete). The block is then left out and
    // comes back by itself once the data is there.
    const preview = await getHomePreview();

    return (
        <div className="flex-1 overflow-y-auto overflow-x-hidden bg-black text-white">
            <div className="grain-overlay" aria-hidden="true" />

            <ForceDark />
            <Suspense fallback={null}><HomeNotifications /></Suspense>
            <BackgroundCanvas />

            {/* All page content, above the background. A column at least as
                tall as the window: when "How it works" is left out, the footer
                stays at the bottom instead of floating up under the last section. */}
            <div className="relative z-10 flex min-h-full flex-col">

            {/* ── Public Nav ──────────────────────────────────────── */}
            <PublicNav />

            {/* ── Hero ─────────────────────────────────────────────── */}
            <section className="relative flex flex-col items-center pt-24 pb-20">
                <div id="hero-content" className="relative z-10 px-4 flex flex-col items-center text-center">
                    <p className="mb-3 text-xs font-semibold tracking-[0.2em] uppercase text-amber-400/80">
                        A home for every film you love
                    </p>
                    <HeroTitle />
                    <p className="mt-6 text-lg text-zinc-400 max-w-xl leading-relaxed">
                        A real <span className="text-amber-400 font-medium">movie collection</span> deserves
                        a real <span className="text-amber-400 font-medium">catalogue</span>.<br />
                        Manage it your way, keep everything in your <span className="text-amber-400 font-medium">Nest</span>.
                    </p>
                    <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
                        <Link
                            href="/login"
                            className="inline-flex items-center gap-2 bg-amber-400 text-black font-semibold px-7 py-3 rounded-xl hover:bg-amber-300 transition-colors text-sm"
                        >
                            Create your Nest <ArrowRight className="h-4 w-4" />
                        </Link>
                        <Link
                            href="/login"
                            className="text-sm text-zinc-400 hover:text-white border border-zinc-700 hover:border-zinc-500 px-7 py-3 rounded-xl transition-colors"
                        >
                            Sign in
                        </Link>
                    </div>

                    <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                        {[
                            "Nest · Planned · Watchlist",
                            "Filters & Random Pick",
                            "Top by year & decade",
                            "Director & actor profiles",
                            "Movies & Series",
                        ].map((label) => (
                            <span key={label} className="text-xs font-medium text-amber-300 bg-amber-400/10 border border-amber-400/25 px-3 py-1 rounded-full">
                                {label}
                            </span>
                        ))}
                    </div>
                </div>

            </section>

            {/* ── Glass backdrop: How it works → Footer ───────────── */}
            <div className="px-4 pb-8">
            <div className="max-w-7xl mx-auto rounded-3xl bg-white/[0.02] backdrop-blur-sm border border-white/[0.06] overflow-hidden">

            {/* ── How it works ─────────────────────────────────────── */}
            {preview && (
            <section className="py-6 px-4">
                <Container>
                    <h2 className="text-center text-2xl font-bold text-white mb-3">
                        How it works
                    </h2>
                    <p className="text-center text-zinc-400 text-sm mb-12">
                        Up and running in under a minute.
                    </p>
                    <HowItWorks
                        searchPreview={preview.topByRevenue}
                        nestPreview={preview.topByRating}
                        seriesPreview={preview.topSeries}
                        talentPreview={preview.cameronOrdered}
                    />
                </Container>
            </section>
            )}

            {/* ── Bottom CTA ───────────────────────────────────────── */}
            <section className="py-12 px-4 text-center">
                <h2 className="text-3xl font-bold text-white mb-8">
                    Ready to start your collection?
                </h2>
                <Link
                    href="/login"
                    className="inline-flex items-center gap-2 bg-amber-400 text-black font-semibold px-8 py-3 rounded-xl hover:bg-amber-300 transition-colors"
                >
                    Get started for free <ArrowRight className="h-4 w-4" />
                </Link>
            </section>

            </div>{/* end glass panel */}
            </div>{/* end glass backdrop */}

            <div className="mt-auto">
                <Footer />
            </div>

            </div>{/* end content z-10 */}
        </div>
    );
}
