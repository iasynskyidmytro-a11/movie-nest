import { describe, it, expect } from 'vitest';
import { areMovieTitlesEquivalent } from '@/lib/media-item-service';

describe('areMovieTitlesEquivalent — positive (canonical equivalence)', () => {
  it('strips leading "the" from candidate', () => {
    expect(areMovieTitlesEquivalent('Langoliers', 'The Langoliers')).toBe(true);
  });

  it('strips leading "the" from query', () => {
    expect(areMovieTitlesEquivalent('The Langoliers', 'Langoliers')).toBe(true);
  });

  it('treats both sides with "the" as equivalent (article-stable)', () => {
    expect(areMovieTitlesEquivalent('The Langoliers', 'The Langoliers')).toBe(true);
  });

  it('strips colon / subtitle punctuation', () => {
    expect(
      areMovieTitlesEquivalent(
        'Hitler the Rise of Evil',
        'Hitler: The Rise of Evil',
      ),
    ).toBe(true);
  });

  it('strips colon both directions', () => {
    expect(
      areMovieTitlesEquivalent(
        'Hitler: The Rise of Evil',
        'Hitler the Rise of Evil',
      ),
    ).toBe(true);
  });

  it('Matrix vs The Matrix', () => {
    expect(areMovieTitlesEquivalent('Matrix', 'The Matrix')).toBe(true);
    expect(areMovieTitlesEquivalent('The Matrix', 'Matrix')).toBe(true);
  });

  it('case-insensitive', () => {
    expect(areMovieTitlesEquivalent('the matrix', 'THE MATRIX')).toBe(true);
  });

  it('strips diacritics (Pokémon vs Pokemon)', () => {
    expect(areMovieTitlesEquivalent('Pokémon', 'Pokemon')).toBe(true);
  });

  it('collapses punctuation and whitespace differences', () => {
    expect(
      areMovieTitlesEquivalent(
        'Spider-Man: Into the Spider-Verse',
        'Spider Man Into the Spider Verse',
      ),
    ).toBe(true);
  });

  it('strips leading "a"', () => {
    expect(areMovieTitlesEquivalent('A Quiet Place', 'Quiet Place')).toBe(true);
  });

  it('strips leading "an"', () => {
    expect(areMovieTitlesEquivalent('An American Tail', 'American Tail')).toBe(true);
  });
});

describe('areMovieTitlesEquivalent — negative (distinct titles)', () => {
  it('"Breaking Bad" is not equivalent to "El Camino: A Breaking Bad Movie"', () => {
    expect(
      areMovieTitlesEquivalent(
        'Breaking Bad',
        'El Camino: A Breaking Bad Movie',
      ),
    ).toBe(false);
  });

  it('"Alien" is not equivalent to "Aliens"', () => {
    expect(areMovieTitlesEquivalent('Alien', 'Aliens')).toBe(false);
  });

  it('"It" is not equivalent to "It Follows"', () => {
    expect(areMovieTitlesEquivalent('It', 'It Follows')).toBe(false);
  });

  it('"Iron Man" is not equivalent to "Iron Man 2"', () => {
    expect(areMovieTitlesEquivalent('Iron Man', 'Iron Man 2')).toBe(false);
  });

  it('"Pinocchio" is not equivalent to "Guillermo del Toro\'s Pinocchio"', () => {
    expect(
      areMovieTitlesEquivalent('Pinocchio', "Guillermo del Toro's Pinocchio"),
    ).toBe(false);
  });

  it('completely different titles do not match', () => {
    expect(areMovieTitlesEquivalent('Inception', 'Interstellar')).toBe(false);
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

  it('article-only strings ("The") normalize to empty and do not match', () => {
    // After stripping leading "the ", nothing remains — empty normalize.
    // Must not match any real title.
    expect(areMovieTitlesEquivalent('The', 'Matrix')).toBe(false);
  });
});
