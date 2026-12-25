// Client components import this module, so it stays apart from lib/tmdb.ts,
// which creates its request queue (p-limit) as soon as it is loaded.

const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p';

// Works for any TMDB image path despite the name: posters, profile photos and
// backdrops share one CDN and size grammar. Sizes: `'w92'` list-row
// thumbnails, `'w300'` the smallest backdrop, `'w1280'` a wide backdrop
// banner (backdrops only), `'original'` full resolution.
export type PosterSize = 'w92' | 'w154' | 'w185' | 'w300' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original';

export function buildPosterUrl(
  path: string | null | undefined,
  size: PosterSize = 'w500',
): string | undefined {
  if (!path) return undefined;
  return `${TMDB_IMAGE_BASE}/${size}${path}`;
}
