// Hides the same poster uploaded more than once, in the poster picker. The
// fingerprints come from lib/poster-fingerprint.ts (server side); this part
// is plain arithmetic, so it runs in the browser, where the picker knows
// which poster the title shows now.
//
// Two posters are one when, in the same language, their 64-bit hashes differ
// in at most DUPLICATE_HASH_BITS bits and their average colours by at most
// DUPLICATE_COLOUR_DELTA per channel. Looser hash limits join different
// posters of one photo shoot; without the colour check a green and a blue
// grade of one poster would join.

export const DUPLICATE_HASH_BITS = 3;
export const DUPLICATE_COLOUR_DELTA = 12;

type Fingerprinted = {
  filePath: string;
  iso639_1: string | null;
  hash?:    string;
  rgb?:     [number, number, number];
};

function bitCount32(n: number): number {
  let v = n >>> 0;
  let count = 0;
  while (v) {
    v &= v - 1;
    count++;
  }
  return count;
}

function hashDistance(a: string, b: string): number {
  return (
    bitCount32(parseInt(a.slice(0, 8), 16) ^ parseInt(b.slice(0, 8), 16)) +
    bitCount32(parseInt(a.slice(8, 16), 16) ^ parseInt(b.slice(8, 16), 16))
  );
}

function samePoster(a: Fingerprinted, b: Fingerprinted): boolean {
  if (!a.hash || !b.hash || !a.rgb || !b.rgb) return false;
  if (a.iso639_1 !== b.iso639_1) return false;
  if (hashDistance(a.hash, b.hash) > DUPLICATE_HASH_BITS) return false;
  return a.rgb.every((v, i) => Math.abs(v - b.rgb![i]) <= DUPLICATE_COLOUR_DELTA);
}

// The posters with each group of duplicates reduced to one, in the given
// order. The one kept is the first of its group - the list comes sorted by
// TMDb votes, so the best-voted upload - except that `keepPath` (the poster
// the title shows now) is always kept, in its group's place. A poster
// without a fingerprint is never hidden.
export function dropDuplicatePosters<T extends Fingerprinted>(posters: readonly T[], keepPath: string | null): T[] {
  const kept: T[] = [];
  for (const poster of posters) {
    const twin = kept.findIndex((k) => samePoster(k, poster));
    if (twin === -1) kept.push(poster);
    else if (poster.filePath === keepPath) kept[twin] = poster;
  }
  return kept;
}
