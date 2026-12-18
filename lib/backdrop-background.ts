import type { CSSProperties } from 'react';
import { buildPosterUrl } from '@/lib/tmdb';

// A title's backdrop (a frame from TMDb) as the background of a whole details
// surface: the /nest and /wishlist details pane and the movie level of the
// DeepDive window. The frame covers the surface and stays put while the
// content scrolls.
//
// Layers, top first: a scrim (dark theme) or a white glow (light theme) under
// the header text in the top-left corner, the same under the TMDB credit in
// the bottom-right corner, a top-to-bottom fade, the frame. The corner layers
// are sized in rem, so they cover the text and not a share of the pane.
//
// The classes live in lib/, which is in Tailwind's `content` globs
// (tailwind.config.ts) - without that they would silently produce no CSS.
//
// Null for a title without a backdrop, and for one whose backdrop is not
// known yet (list rows do not carry it; it arrives with the full details).
const BACKDROP_CLASSES = [
  'bg-cover bg-top bg-no-repeat',
  '[background-image:radial-gradient(ellipse_62.5rem_28.75rem_at_0_0,rgba(255,255,255,0.92)_0%,rgba(255,255,255,0.85)_40%,rgba(255,255,255,0)_100%),radial-gradient(ellipse_56.25rem_37.5rem_at_100%_100%,rgba(255,255,255,0.92)_0%,rgba(255,255,255,0.85)_40%,rgba(255,255,255,0)_100%),linear-gradient(to_bottom,rgba(255,255,255,0.15)_0%,rgba(255,255,255,0.25)_25%,rgba(255,255,255,0.45)_55%,rgba(255,255,255,0.65)_100%),var(--backdrop)]',
  'dark:[background-image:radial-gradient(ellipse_62.5rem_28.75rem_at_0_0,rgba(9,9,11,0.92)_0%,rgba(9,9,11,0.85)_40%,rgba(9,9,11,0)_100%),radial-gradient(ellipse_56.25rem_37.5rem_at_100%_100%,rgba(9,9,11,0.92)_0%,rgba(9,9,11,0.85)_40%,rgba(9,9,11,0)_100%),linear-gradient(to_bottom,rgba(9,9,11,0.35)_0%,rgba(9,9,11,0.5)_25%,rgba(9,9,11,0.65)_55%,rgba(9,9,11,0.75)_100%),var(--backdrop)]',
].join(' ');

export function backdropBackground(
  backdropPath: string | null | undefined,
): { className: string; style: CSSProperties } | null {
  const url = buildPosterUrl(backdropPath, 'w1280');
  if (!url) return null;
  return {
    className: BACKDROP_CLASSES,
    style: { '--backdrop': `url("${url}")` } as CSSProperties,
  };
}
