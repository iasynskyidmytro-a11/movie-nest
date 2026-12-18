import { describe, it, expect } from 'vitest';
import { areMovieTitlesEquivalent } from '@/lib/media-item-service';

describe('areMovieTitlesEquivalent — positive (canonical equivalence)', () => {
  it.each([
    ['strips leading "the" from candidate',                         'Langoliers',                        'The Langoliers'],
    ['strips leading "the" from query',                             'The Langoliers',                    'Langoliers'],
    ['treats both sides with "the" as equivalent (article-stable)', 'The Langoliers',                    'The Langoliers'],
    ['strips colon / subtitle punctuation',                         'Hitler the Rise of Evil',           'Hitler: The Rise of Evil'],
    ['strips colon both directions',                                'Hitler: The Rise of Evil',          'Hitler the Rise of Evil'],
    ['case-insensitive',                                            'the matrix',                        'THE MATRIX'],
    ['strips diacritics (Pokémon vs Pokemon)',                      'Pokémon',                           'Pokemon'],
    ['collapses punctuation and whitespace differences',            'Spider-Man: Into the Spider-Verse', 'Spider Man Into the Spider Verse'],
    ['strips leading "a"',                                          'A Quiet Place',                     'Quiet Place'],
    ['strips leading "an"',                                         'An American Tail',                  'American Tail'],
  ])('%s', (_rule, query, candidate) => {
    expect(areMovieTitlesEquivalent(query, candidate)).toBe(true);
  });

  it('Matrix vs The Matrix', () => {
    expect(areMovieTitlesEquivalent('Matrix', 'The Matrix')).toBe(true);
    expect(areMovieTitlesEquivalent('The Matrix', 'Matrix')).toBe(true);
  });
});

describe('areMovieTitlesEquivalent — negative (distinct titles)', () => {
  it.each([
    ['Breaking Bad', 'El Camino: A Breaking Bad Movie'],
    ['Alien',        'Aliens'],
    ['It',           'It Follows'],
    ['Iron Man',     'Iron Man 2'],
    ['Pinocchio',    "Guillermo del Toro's Pinocchio"],
    // Completely different titles.
    ['Inception',    'Interstellar'],
  ])('"%s" is not equivalent to "%s"', (query, candidate) => {
    expect(areMovieTitlesEquivalent(query, candidate)).toBe(false);
  });
});

describe('areMovieTitlesEquivalent — degenerate inputs', () => {
  it('empty string vs anything is false (never matches)', () => {
    expect(areMovieTitlesEquivalent('', 'Anything')).toBe(false);
    expect(areMovieTitlesEquivalent('Anything', '')).toBe(false);
    expect(areMovieTitlesEquivalent('', '')).toBe(false);
  });

  it('null / undefined inputs are false', () => {
    expect(areMovieTitlesEquivalent(null, 'Anything')).toBe(false);
    expect(areMovieTitlesEquivalent('Anything', undefined)).toBe(false);
    expect(areMovieTitlesEquivalent(null, null)).toBe(false);
  });

  it('only-punctuation strings normalize to empty and never match', () => {
    expect(areMovieTitlesEquivalent(':::', '!!!')).toBe(false);
  });
});
