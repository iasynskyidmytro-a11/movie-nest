// Prints the text of GUIDE_IMAGES: where TMDB keeps the images of the User Guide
// (lib/guide-images.ts). Asks TMDB itself and needs no database.
//
// Usage:
//   npx tsx scripts/guide-images.ts          # the text on the screen
//   npx tsx scripts/guide-images.ts | clip   # the text in the clipboard (Windows)
//
// An image that GUIDE_IMAGES names already stays as long as TMDB lists it for its title.
// In place of any other the first choice of TMDB is taken, and the script says which these
// are: such an image has to be looked at in the guide.
//
// Where the text goes and when it is renewed: docs/project-context/FEATURES.md, "The images
// of the User Guide". Never into a file that Git tracks.

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local', quiet: true });

import { GUIDE_IMAGE_NAMES, readGuideImages } from '../lib/guide-images';
import { fetchMediaImages, runTmdbInBackground } from '../lib/tmdb';
import type { TmdbImages } from '../types/tmdb';

const DAY_MS = 24 * 60 * 60 * 1000;
/** TMDB allows to keep its data for 180 days (docs/project-context/DATABASE.md, "Cache TTL policy"). */
const KEPT_FOR_DAYS = 180;
/** As for the posters and frames in the catalogue: a month before the limit. */
const RENEWED_AFTER_DAYS = 150;

const day = (daysFromNow: number) => new Date(Date.now() + daysFromNow * DAY_MS).toISOString().slice(0, 10);

async function imagesOf(of: string): Promise<TmdbImages> {
  const [kind, id] = of.split(':');
  if (kind !== 'movie' && kind !== 'tv' && kind !== 'collection') throw new Error(`no images are known for "${of}"`);
  return fetchMediaImages(Number(id), kind);
}

async function main(): Promise<void> {
  const present = readGuideImages(process.env.GUIDE_IMAGES ?? '');
  const titles = [...new Set(GUIDE_IMAGE_NAMES.map((name) => name.split(' ')[0] ?? ''))];
  const images = new Map(await Promise.all(titles.map(async (of) => [of, await imagesOf(of)] as const)));

  const lines: string[] = [];
  const chosen: string[] = [];
  for (const name of GUIDE_IMAGE_NAMES) {
    const [of = '', kind] = name.split(' ');
    const listed = (kind === 'backdrop' ? images.get(of)?.backdrops : images.get(of)?.posters) ?? [];
    // A poster with an English title on it, a frame without words.
    const language = kind === 'backdrop' ? null : 'en';
    const kept = listed.find((image) => image.file_path === present.get(name));
    const image = kept ?? listed.find((candidate) => (candidate.iso_639_1 ?? null) === language) ?? listed[0];
    if (!image?.file_path) throw new Error(`TMDB has no ${kind} of ${of}`);
    if (!kept) chosen.push(name);
    lines.push(`${name} ${image.file_path.replace(/^\//, '')}`);
  }

  console.log(lines.join('\n'));
  console.error(`${lines.length} images, read from TMDB today. Renew the text from ${day(RENEWED_AFTER_DAYS)} on, at the latest on ${day(KEPT_FOR_DAYS)}.`);
  if (chosen.length > 0) console.error(`The first choice of TMDB, to be looked at in the guide: ${chosen.join(', ')}.`);
}

runTmdbInBackground(main).catch((err: unknown) => {
  console.error('[guide-images] no text:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
