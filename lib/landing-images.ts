import { FRANCHISES_WINDOWS, NEST_WINDOWS, PEOPLE_WINDOWS, TOP_WINDOWS } from '@/lib/landing-pictures';

// The images of TMDB on the home page and the sign-in page. Whose images they are is
// decided here, by hand. Where TMDB keeps them stands in the variable LANDING_IMAGES
// (lib/env.ts), one line for each: `movie:598 poster <file>.jpg`. So the two pages need no
// database, and no path gets into this public repository: TMDB allows to keep its data
// for six months, and Git keeps it for good.

type Title = `${'movie' | 'tv'}:${number}`;

const ON_WALL: readonly Title[] = [
  'movie:598',    // City of God
  'movie:310307', // The Founder
  'movie:157336', // Interstellar
  'movie:524',    // Casino
  'movie:205596', // The Imitation Game
  'movie:238',    // The Godfather
  'movie:273481', // Sicario
  'tv:1399',      // Game of Thrones
  'tv:1396',      // Breaking Bad
  'movie:424',    // Schindler's List
  'movie:359724', // Ford v Ferrari
  'tv:1398',      // The Sopranos
  'movie:278',    // The Shawshank Redemption
  'movie:3293',   // Pirates of Silicon Valley
  'tv:73586',     // Yellowstone
  'movie:106646', // The Wolf of Wall Street
  'movie:769',    // Goodfellas
  'tv:58474',     // Cosmos: A Spacetime Odyssey
  'movie:423',    // The Pianist
  'tv:4087',      // The X-Files
  'movie:105',    // Back to the Future
  'movie:744',    // Top Gun
  'movie:949',    // Heat
  'movie:2118',   // L.A. Confidential
  'movie:771',    // Home Alone
  'movie:281957', // The Revenant
  'movie:2649',   // The Game
  'movie:4133',   // Blow
  'movie:350',    // The Devil Wears Prada
  'movie:652',    // Troy
  'movie:8374',   // The Boondock Saints
];

const IN_FANS: Record<'planned' | 'nest' | 'watchlist', readonly Title[]> = {
  planned: [
    'movie:82633',  // Lawless
    'movie:9631',   // The Negotiator
    'movie:276907', // Legend
    'movie:13223',  // Gran Torino
    'movie:60670',  // The Crimson Rivers
  ],
  nest: [
    'tv:44840',     // Mob City
    'movie:9740',   // Hannibal
    'movie:768',    // From Hell
    'movie:10782',  // Basic
    'movie:622',    // The Ninth Gate
  ],
  watchlist: [
    'movie:4824',   // The Jackal
    'movie:9946',   // End of Days
    'movie:9597',   // Vidocq
    'movie:807',    // Se7en
    'movie:77338',  // The Intouchables
  ],
};

/** Every image that the two pages show, as a line of LANDING_IMAGES names it. */
export const LANDING_IMAGE_NAMES: readonly string[] = [...new Set([
  ...[ON_WALL, ...Object.values(IN_FANS)].flat().map((title) => `${title} poster`),
  ...[...NEST_WINDOWS, ...FRANCHISES_WINDOWS, ...PEOPLE_WINDOWS, ...TOP_WINDOWS].map(({ of, kind }) => `${of} ${kind}`),
])];

const LINE = /\b(\w+:\d+ (?:poster|backdrop)) (\w+\.(?:jpg|png))\b/g;

/**
 * Takes LANDING_IMAGES apart. A line that is missing or wrong costs its own image only:
 * the wall and the fans close the gap, and a window of a picture stays dark.
 */
export function readLandingImages(text: string) {
  const paths = new Map([...text.matchAll(LINE)].map(([, name = '', file = '']) => [name, `/${file}`]));
  const postersOf = (titles: readonly Title[]) => titles.flatMap((title) => paths.get(`${title} poster`) ?? []);
  return {
    wall: postersOf(ON_WALL),
    fans: { planned: postersOf(IN_FANS.planned), nest: postersOf(IN_FANS.nest), watchlist: postersOf(IN_FANS.watchlist) },
    /** The paths by the name of the image: what the pictures of the app show in their windows. */
    paths,
  };
}

/** What the pages have to do without, or null. The log of the server says it at the start: the pages themselves look whole. */
export function missingLandingImages(text: string): string | null {
  const { paths } = readLandingImages(text);
  const missing = LANDING_IMAGE_NAMES.filter((name) => !paths.has(name));
  if (missing.length === 0) return null;
  const which = missing.length === LANDING_IMAGE_NAMES.length ? 'none of them' : `not these: ${missing.join(', ')}`;
  return `[landing-images] the pages before sign-in show ${LANDING_IMAGE_NAMES.length} images of TMDB, and LANDING_IMAGES has ${which}`;
}
