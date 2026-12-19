import sharp, { type OutputInfo } from 'sharp';
import { buildPosterUrl, type PosterSize } from '@/lib/tmdb';

// Fingerprints of TMDb posters, so the poster picker can hide the same
// poster uploaded more than once (lib/poster-dedupe.ts compares them).
// TMDb keeps every upload as its own file - other resolutions, re-encodes,
// a small logo added - about a third of a popular title's English posters.
//
// Computed from the smallest thumbnail (w92):
//   - `hash`: a 64-bit difference hash (16 hex digits) of the thumbnail
//     shrunk to 9 x 8 grey pixels, one bit per "brighter than its right
//     neighbour". Re-uploads differ in a few bits, different posters in dozens.
//   - `rgb`: the average colour. The hash is blind to colour, so this keeps
//     apart two colour grades of one photo, which are different posters.
//
// Computed on the server on the picker's first request
// (getPostersForMediaItem) and stored in MediaItem.postersJson. A thumbnail
// that fails to download or decode gets no fingerprint: the poster is never
// hidden, and the next open tries again. Backdrops work the same from w300
// (getBackdropsForMediaItem).

export type PosterFingerprint = {
  hash: string;
  rgb:  [number, number, number];
};

const FETCH_TIMEOUT_MS = 8000;
const CONCURRENCY = 16;
// The whole pass stops starting new thumbnails after this long; the rest are
// fingerprinted on a later open. Keeps the first open of a title with
// hundreds of posters (Dune: Part Two has ~500) within a few seconds.
const PASS_BUDGET_MS = 12000;

export async function fingerprintPoster(filePath: string, size: PosterSize = 'w92'): Promise<PosterFingerprint | null> {
  const url = buildPosterUrl(filePath, size);
  if (!url) return null;
  try {
    // `no-store`: hundreds of thumbnails must not land in Next's data cache.
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const image = Buffer.from(await res.arrayBuffer());

    // `sharp` names its result `Buffer<ArrayBuffer>`. The Node types for this
    // TypeScript have no such generic, and without a type here the pixels
    // would silently be `any`.
    const pixels: { data: Uint8Array; info: OutputInfo } = await sharp(image)
      .flatten({ background: '#000000' })
      .grayscale()
      .resize(9, 8, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => pixels.data[(y * 9 + x) * pixels.info.channels];
    // 64 bits as two unsigned 32-bit halves (no BigInt needed to compare).
    let hi = 0;
    let lo = 0;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const bit = at(x, y) > at(x + 1, y) ? 1 : 0;
        if (y < 4) hi = ((hi << 1) | bit) >>> 0;
        else lo = ((lo << 1) | bit) >>> 0;
      }
    }
    const hash = hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');

    const { channels } = await sharp(image).stats();
    const mean = (i: number) => Math.round(channels[Math.min(i, channels.length - 1)].mean);
    return { hash, rgb: [mean(0), mean(1), mean(2)] };
  } catch {
    return null;
  }
}

// Fingerprints every poster of `posters` that has none yet, a few at a time,
// within PASS_BUDGET_MS. Returns the list with the new fingerprints (same
// order, other fields untouched) and how many were added.
export async function addPosterFingerprints<T extends { filePath: string; hash?: string; rgb?: [number, number, number] }>(
  posters: T[],
  size: PosterSize = 'w92',
): Promise<{ posters: T[]; added: number }> {
  const missing = posters.flatMap((p, i) => (p.hash ? [] : [i]));
  if (missing.length === 0) return { posters, added: 0 };

  const out = posters.slice();
  const deadline = Date.now() + PASS_BUDGET_MS;
  let next = 0;
  let added = 0;
  async function worker() {
    while (next < missing.length && Date.now() < deadline) {
      const i = missing[next++];
      const fingerprint = await fingerprintPoster(out[i].filePath, size);
      if (fingerprint) {
        out[i] = { ...out[i], hash: fingerprint.hash, rgb: fingerprint.rgb };
        added++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, missing.length) }, worker));
  return { posters: out, added };
}
