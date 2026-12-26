import { GUIDE_PICTURES } from '@/lib/guide-pictures';
import { readLandingImages } from '@/lib/landing-images';

// The images of TMDB in the User Guide. Whose images they are is decided by the lists
// below and by the pictures of the app (lib/guide-pictures.ts). Where TMDB keeps them
// stands in the variable GUIDE_IMAGES (lib/env.ts), written like LANDING_IMAGES and for
// the same reasons: lib/landing-images.ts.

type Title = `${'movie' | 'tv'}:${number}`;

export const GUIDE_FANS: Record<'planned' | 'nest' | 'watchlist', readonly Title[]> = {
  planned: [
    'movie:335984', // Blade Runner 2049
    'movie:438631', // Dune
    'movie:872585', // Oppenheimer
    'movie:76341',  // Mad Max: Fury Road
    'movie:120467', // The Grand Budapest Hotel
  ],
  nest: [
    'movie:680',    // Pulp Fiction
    'movie:155',    // The Dark Knight
    'movie:238',    // The Godfather
    'movie:27205',  // Inception
    'movie:550',    // Fight Club
  ],
  watchlist: [
    'movie:496243', // Parasite
    'movie:157336', // Interstellar
    'tv:94605',     // Arcane
    'movie:244786', // Whiplash
    'movie:129',    // Spirited Away
  ],
};

/** Every image that the guide shows, as a line of GUIDE_IMAGES names it. */
export const GUIDE_IMAGE_NAMES: readonly string[] = [...new Set([
  ...Object.values(GUIDE_FANS).flat().map((title) => `${title} poster`),
  ...Object.values(GUIDE_PICTURES).flatMap(({ windows }) => windows.map(({ of, kind }) => `${of} ${kind}`)),
])];

/** Where TMDB keeps them, by the name of the image. A line that is missing or wrong costs its own image only. */
export function readGuideImages(text: string): ReadonlyMap<string, string> {
  return readLandingImages(text).paths;
}

/** What the guide has to do without, or null. The log of the server says it at the start: the page itself looks whole. */
export function missingGuideImages(text: string): string | null {
  const paths = readGuideImages(text);
  const missing = GUIDE_IMAGE_NAMES.filter((name) => !paths.has(name));
  if (missing.length === 0) return null;
  const which = missing.length === GUIDE_IMAGE_NAMES.length ? 'none of them' : `not these: ${missing.join(', ')}`;
  return `[guide-images] the User Guide shows ${GUIDE_IMAGE_NAMES.length} images of TMDB, and GUIDE_IMAGES has ${which}`;
}
