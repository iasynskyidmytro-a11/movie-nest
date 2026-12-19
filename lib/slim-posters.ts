import type { TmdbImage } from '@/types/tmdb';

// The slim shape of a TMDb image, as persisted in `postersJson` (MediaItem and
// MovieCollection) and `backdropsJson` and returned by the picker routes;
// sorted by vote_average DESC, then vote_count DESC.
//
// A module of its own because both lib/media-item-service.ts and
// lib/movie-collection-service.ts need it, and the first imports the second.
export type SlimPoster = {
  filePath:    string;
  iso639_1:    string | null;
  width:       number | null;
  height:      number | null;
  voteAverage: number | null;
  voteCount:   number | null;
  // The poster's fingerprint (lib/poster-fingerprint.ts), by which the
  // picker hides re-uploads of one poster (lib/poster-dedupe.ts). Added
  // after the TMDb fetch, on the first picker open; absent until then and
  // for a poster whose thumbnail could not be read.
  hash?:       string;
  rgb?:        [number, number, number];
};

export function transformPosters(raw: TmdbImage[] | null | undefined): SlimPoster[] {
  const arr = Array.isArray(raw) ? raw : [];
  return arr
    .filter((p): p is TmdbImage & { file_path: string } => typeof p?.file_path === 'string')
    .sort((a, b) => {
      const va = a.vote_average ?? 0;
      const vb = b.vote_average ?? 0;
      if (va !== vb) return vb - va;
      return (b.vote_count ?? 0) - (a.vote_count ?? 0);
    })
    .map((p) => ({
      filePath:    p.file_path,
      iso639_1:    p.iso_639_1 ?? null,
      width:       p.width  ?? null,
      height:      p.height ?? null,
      voteAverage: p.vote_average ?? null,
      voteCount:   p.vote_count   ?? null,
    }));
}
