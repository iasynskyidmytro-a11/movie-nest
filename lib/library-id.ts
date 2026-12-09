// Library ids are `tmdb-${mediaType}-${tmdbId}` (e.g. "tmdb-tv-87108").
// TMDB ids are not unique across media types - 87108 is both a movie (Few
// Options) and a TV series (Chernobyl) - so the id carries the mediaType;
// otherwise same-id rows collapse in find / filter / React keys.

import type { MediaTypeKey } from '@/lib/media-item-service';

export function buildLibraryId(tmdbId: number, mediaType: MediaTypeKey): string {
  return `tmdb-${mediaType}-${tmdbId}`;
}

export interface ParsedLibraryId {
  tmdbId:    number;
  mediaType: MediaTypeKey;
}

/**
 * Parse a canonical library id (`tmdb-${mediaType}-${tmdbId}`).
 * Returns null on malformed input.
 */
export function parseLibraryId(id: string): ParsedLibraryId | null {
  if (typeof id !== 'string') return null;

  const match = /^tmdb-(movie|tv)-(\d+)$/.exec(id);
  if (!match) return null;

  const tmdbId = parseInt(match[2], 10);
  if (!Number.isFinite(tmdbId)) return null;

  return { tmdbId, mediaType: match[1] as MediaTypeKey };
}
