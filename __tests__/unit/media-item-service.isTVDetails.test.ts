import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/prisma', () => ({ prisma: {} }));

import { isTVDetails } from '@/lib/media-item-service';
import type { TmdbMovieDetails, TmdbTVDetails } from '@/types/tmdb';

// What TMDb may send whatever its type says.
const ask = (answer: unknown, mediaType: string) => isTVDetails(answer as TmdbMovieDetails | TmdbTVDetails, mediaType);

const FILM   = { id: 550, title: 'Fight Club' };
const SERIES = { id: 1399, name: 'Game of Thrones' };

describe('isTVDetails', () => {
  it('tells the details of a series from those of a film', () => {
    expect(ask(SERIES, 'tv')).toBe(true);
    expect(ask(FILM, 'movie')).toBe(false);
  });

  it.each([
    ['a film for a series',             FILM,   'tv'],
    ['a series for a film',             SERIES, 'movie'],
    ['a film for an unknown type',      FILM,   'person'],
  ])('refuses the details of another media type: %s', (_name, answer, mediaType) => {
    expect(() => ask(answer, mediaType)).toThrow(/^TMDb details of a (film|series) given for a title of type/);
  });

  it.each([
    ['both a title and a name',         { id: 1, title: 'One', name: 'Two' }],
    ['a title beside a name of null',   { id: 1, title: 'One', name: null }],
    ['neither of them',                 { id: 1 }],
    ['a title that is null',            { id: 1, title: null }],
    ['a title that is a number',        { id: 1, title: 1917 }],
    ['a name that is null',             { id: 1, name: null }],
    ['a name that is an object',        { id: 1, name: { en: 'Two' } }],
    ['null',                            null],
    ['nothing',                         undefined],
    ['a text',                          'Fight Club'],
    ['a number',                        550],
    ['an array',                        [FILM]],
  ])('refuses an answer that is neither: %s', (_name, answer) => {
    for (const mediaType of ['movie', 'tv']) expect(() => ask(answer, mediaType)).toThrow(/neither a film nor a series/);
  });
});
