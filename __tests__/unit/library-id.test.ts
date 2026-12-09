import { describe, it, expect } from 'vitest';
import { buildLibraryId, parseLibraryId } from '@/lib/library-id';

describe('buildLibraryId', () => {
  it('produces canonical tmdb-{mediaType}-{tmdbId} format', () => {
    expect(buildLibraryId(87108, 'tv')).toBe('tmdb-tv-87108');
    expect(buildLibraryId(1396, 'movie')).toBe('tmdb-movie-1396');
  });

  it('preserves zero and small ids', () => {
    expect(buildLibraryId(0, 'movie')).toBe('tmdb-movie-0');
    expect(buildLibraryId(1, 'tv')).toBe('tmdb-tv-1');
  });
});

describe('parseLibraryId', () => {
  it('parses canonical tv id', () => {
    expect(parseLibraryId('tmdb-tv-87108')).toEqual({
      tmdbId:    87108,
      mediaType: 'tv',
    });
  });

  it('parses canonical movie id', () => {
    expect(parseLibraryId('tmdb-movie-1396')).toEqual({
      tmdbId:    1396,
      mediaType: 'movie',
    });
  });

  it('rejects legacy tmdb-{tmdbId} format (no mediaType)', () => {
    expect(parseLibraryId('tmdb-87108')).toBeNull();
    expect(parseLibraryId('tmdb-1396')).toBeNull();
  });

  it('rejects malformed strings', () => {
    expect(parseLibraryId('')).toBeNull();
    expect(parseLibraryId('imdb-tt001')).toBeNull();
    expect(parseLibraryId('tmdb-')).toBeNull();
    expect(parseLibraryId('tmdb-abc')).toBeNull();
    expect(parseLibraryId('tmdb-x-1')).toBeNull();
    expect(parseLibraryId('tmdb-tv-abc')).toBeNull();
    expect(parseLibraryId('tmdb-tv-')).toBeNull();
  });

  it('rejects unsupported mediaType in canonical slot', () => {
    expect(parseLibraryId('tmdb-person-12345')).toBeNull();
    expect(parseLibraryId('tmdb-anime-1396')).toBeNull();
  });

  it('round-trips: parseLibraryId(buildLibraryId(x, y)) === { tmdbId: x, mediaType: y }', () => {
    for (const [tmdbId, mediaType] of [
      [87108, 'tv'],
      [1396, 'movie'],
      [0, 'movie'],
      [999999, 'tv'],
    ] as const) {
      expect(parseLibraryId(buildLibraryId(tmdbId, mediaType))).toEqual({
        tmdbId,
        mediaType,
      });
    }
  });

  it('handles non-string inputs defensively', () => {
    expect(parseLibraryId(null as unknown as string)).toBeNull();
    expect(parseLibraryId(undefined as unknown as string)).toBeNull();
    expect(parseLibraryId(42 as unknown as string)).toBeNull();
  });
});
