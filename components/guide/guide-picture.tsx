import { GUIDE_PICTURE_FILES } from "@/components/guide/pictures";
import { GUIDE_IMAGES } from "@/lib/env";
import { GUIDE_FANS, readGuideImages } from "@/lib/guide-images";
import { GUIDE_PICTURES, type GuidePictureName, type GuidePicturePlaces } from "@/lib/guide-pictures";
import { buildPosterUrl } from "@/lib/tmdb-image";
import { cn } from "@/lib/utils";

const paths = readGuideImages(GUIDE_IMAGES);

// Each theme has a picture of its own. A lazy image that is not displayed is not loaded, so a
// visitor gets neither those of the other theme nor the narrow ones (Screen in features.tsx).
const THEMES = [
    ["light", "dark:hidden"],
    ["dark", "hidden dark:block"],
] as const;

/**
 * A part of a screen of the app, with the posters and frames of TMDB in its windows
 * (lib/guide-pictures.ts) and the numbers that the text explains. As wide as its place, or
 * with `natural` as large as in the app, times `--controls` where a row of them has it.
 */
export function GuidePicture({ name, alt, natural = false, className }: {
    name: GuidePictureName;
    /** None: it is part of something that has a text of its own. */
    alt?: string;
    natural?: boolean;
    className?: string;
}) {
    const { width, height, windows, marks }: GuidePicturePlaces = GUIDE_PICTURES[name];
    const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
    return (
        <div
            role={alt ? "img" : undefined}
            aria-label={alt}
            className={cn("relative max-w-full", className)}
            style={{ aspectRatio: `${width} / ${height}`, width: natural ? `calc(${width / 16}rem * var(--controls, 1))` : undefined }}
        >
            <div className={cn("absolute inset-0", windows.length > 0 && "overflow-hidden")}>
                {windows.map(({ of, kind, size, left, top, position, radius = 0, ...window }) => {
                    const path = paths.get(`${of} ${kind}`);
                    return path && (
                        // Straight from the image host of TMDB, like the other posters of the app.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                            key={`${of} ${kind}`}
                            src={buildPosterUrl(path, size)}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="absolute max-w-none object-cover"
                            style={{
                                left: percent(left, width),
                                top: percent(top, height),
                                width: percent(window.width, width),
                                height: percent(window.height, height),
                                objectPosition: position,
                                borderRadius: `${percent(radius, window.width)} / ${percent(radius, window.height)}`,
                            }}
                        />
                    );
                })}
                {THEMES.map(([theme, shown]) => (
                    // Not through the image proxy: it would compress the small letters once more.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                        key={theme}
                        src={GUIDE_PICTURE_FILES[name][theme].src}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className={cn("absolute inset-0 h-full w-full", shown)}
                    />
                ))}
            </div>
            {marks.map(({ number, left, top }) => (
                <span
                    key={number}
                    aria-hidden="true"
                    className="absolute grid h-[1.375rem] w-[1.375rem] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-indigo-700 text-xs font-bold leading-none text-white shadow-[0_0_0_2px_rgb(255_255_255/0.9),0_2px_6px_rgb(0_0_0/0.4)] dark:bg-amber-400 dark:text-black dark:shadow-[0_0_0_2px_rgb(18_18_18/0.9),0_2px_6px_rgb(0_0_0/0.4)]"
                    style={{ left: percent(left, width), top: percent(top, height) }}
                >
                    {number}
                </span>
            ))}
        </div>
    );
}

/** The five posters of a list. */
export function GuideFan({ list }: { list: keyof typeof GUIDE_FANS }) {
    const posters = GUIDE_FANS[list].flatMap((title) => paths.get(`${title} poster`) ?? []);
    if (posters.length === 0) return null;
    return (
        <div className="guide-fan" aria-hidden="true">
            {posters.map((path, i) => (
                // eslint-disable-next-line @next/next/no-img-element -- as above
                <img
                    key={path}
                    src={buildPosterUrl(path, "w342")}
                    srcSet={`${buildPosterUrl(path, "w185")} 185w, ${buildPosterUrl(path, "w342")} 342w`}
                    sizes="(max-width: 767px) 27vw, min(9.5vw, 175px)"
                    alt=""
                    loading="lazy"
                    decoding="async"
                    style={{ "--from-middle": i - (posters.length - 1) / 2 } as React.CSSProperties}
                />
            ))}
        </div>
    );
}
