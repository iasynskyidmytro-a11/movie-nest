import type { StaticImageData } from "next/image";
import type { PictureWindow } from "@/lib/landing-pictures";
import { buildPosterUrl } from "@/lib/tmdb-image";

// The width of the picture: the page without its edges, from 1024px on the wider one of
// two columns, which ends earlier in a window up to 1080px high (its root font is
// smaller). Too small a number and the letters blur.
const PICTURE_WIDTH = [
    "(max-width: 1023px) calc(100vw - 27px)",
    "(max-height: 1080px) min(65.6vw - 70px, 913px)",
    "min(65.6vw - 70px, 1175px)",
].join(", ");

/** A screen of the app, with the posters and frames of TMDB in its windows (lib/landing-pictures.ts). */
export function AppPicture({ picture, small, alt, windows, paths }: {
    picture: StaticImageData;
    small: StaticImageData;
    alt: string;
    windows: readonly PictureWindow[];
    /** Where TMDB keeps them, by `movie:598 poster` (lib/landing-images.ts). */
    paths: ReadonlyMap<string, string>;
}) {
    const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;
    return (
        // Named here and not by the image inside: until the page has loaded the browser leaves
        // the inside out (lower-part.tsx), for a screen reader as well.
        <div
            role="img"
            aria-label={alt}
            className="app-picture relative overflow-hidden rounded-2xl bg-zinc-950 ring-1 ring-white/10 shadow-[0_30px_80px_-20px_rgb(0_0_0/0.9)]"
            style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
        >
            {windows.map(({ of, kind, size, left, top, width, height, position, radius = 0 }) => {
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
                            left: percent(left, picture.width),
                            top: percent(top, picture.height),
                            width: percent(width, picture.width),
                            height: percent(height, picture.height),
                            objectPosition: position,
                            borderRadius: `${percent(radius, width)} / ${percent(radius, height)}`,
                        }}
                    />
                );
            })}
            {/* Not through the image proxy: it would compress the small letters once more. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
                src={picture.src}
                srcSet={`${small.src} ${small.width}w, ${picture.src} ${picture.width}w`}
                sizes={PICTURE_WIDTH}
                alt=""
                loading="lazy"
                decoding="async"
                className="absolute inset-0 h-full w-full"
            />
        </div>
    );
}
