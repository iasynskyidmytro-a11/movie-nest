"use client";

import type { CSSProperties } from "react";
import { usePathname } from "next/navigation";
import { LibraryBadge } from "@/components/ui/library-badge";
import { useAnimation } from "@/contexts/animation-context";
import { useHydrated } from "@/hooks/use-hydrated";
import { buildPosterUrl } from "@/lib/tmdb-image";

function Poster({ path, className, style }: { path: string; className: string; style?: CSSProperties }) {
    return (
        // Straight from the image host of TMDB, like the other posters of the app.
        // eslint-disable-next-line @next/next/no-img-element
        <img
            src={buildPosterUrl(path, "w342")}
            srcSet={`${buildPosterUrl(path, "w185")} 185w, ${buildPosterUrl(path, "w342")} 342w`}
            sizes="max(184px, 19vh)"
            alt=""
            loading="lazy"
            decoding="async"
            className={className}
            style={style}
        />
    );
}

const COLUMNS = 5;
// Fewer would not cover the height of the wall (--poster in styles/landing.css).
const MIN_ROWS = 6;
// A made-up library, the same for every visitor.
const MARKS = ["in-nest", "in-nest", "in-wishlist", "in-nest", "in-nest", "in-nest", "in-wishlist", "in-nest"] as const;

/** A tilted wall of posters, its columns drifting up and down. A picture only: it says nothing that the text does not. */
export function PosterWall({ posters }: { posters: readonly string[] }) {
    const { animationsEnabled } = useAnimation();
    const hydrated = useHydrated();
    // Who opens the sign-in page itself waits for the form, and the posters wait for its scripts.
    const waits = usePathname() === "/login" && !hydrated;
    const places = Array.from({ length: Math.max(posters.length, COLUMNS * MIN_ROWS) }, (_, place) => ({
        path: posters[place % posters.length],
        mark: MARKS[place % MARKS.length],
    }));
    return (
        <div className="poster-wall" data-still={!animationsEnabled || undefined} data-waits={waits || undefined} aria-hidden="true">
            <div className="poster-wall-plane">
                {Array.from({ length: COLUMNS }, (_, column) => {
                    // A column can be one poster longer than the next: each goes its own round.
                    const items = places.filter((_, place) => place % COLUMNS === column);
                    return (
                        <div
                            key={column}
                            className={column % 2 ? "marquee-track-v-rev" : "marquee-track-v"}
                            style={{ animationDuration: `${items.length * (25 + column * 3)}s` }}
                        >
                            {/* Twice: the drift goes over one half and starts again. */}
                            {[...items, ...items].map(({ path, mark }, i) => (
                                <div key={i} className="poster-wall-item">
                                    <Poster path={path} className="aspect-2/3 w-full rounded-xl bg-zinc-900 object-cover" />
                                    <LibraryBadge state={mark} variant="corner" className="absolute right-2 top-2" />
                                </div>
                            ))}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

/** Up to five posters in a fan as wide as the card, the middle one in front. */
export function PosterFan({ posters }: { posters: readonly string[] }) {
    return (
        <div className="poster-fan" aria-hidden="true">
            {posters.map((path, i) => (
                <Poster
                    key={path}
                    path={path}
                    className="aspect-2/3 rounded-xl bg-zinc-900 object-cover"
                    style={{ "--from-middle": i - (posters.length - 1) / 2 } as CSSProperties}
                />
            ))}
        </div>
    );
}
