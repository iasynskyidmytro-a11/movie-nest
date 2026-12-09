import { describe, expect, it } from 'vitest';
import {
  normalizeSearchText,
  matchesSearch,
} from '@/lib/search-normalization';

describe('normalizeSearchText', () => {
  it('returns empty string for null/undefined', () => {
    expect(normalizeSearchText(null)).toBe('');
    expect(normalizeSearchText(undefined)).toBe('');
  });

  it('strips diacritics across the Latin script', () => {
    expect(normalizeSearchText('Léon')).toBe('leon');
    expect(normalizeSearchText('Amélie')).toBe('amelie');
    expect(normalizeSearchText('Pokémon')).toBe('pokemon');
    expect(normalizeSearchText('José')).toBe('jose');
    expect(normalizeSearchText('François')).toBe('francois');
    expect(normalizeSearchText('Niño')).toBe('nino');
    expect(normalizeSearchText('Zoë')).toBe('zoe');
    expect(normalizeSearchText('Ångström')).toBe('angstrom');
    expect(normalizeSearchText('über')).toBe('uber');
  });

  it('lowercases', () => {
    expect(normalizeSearchText('UPPER')).toBe('upper');
    expect(normalizeSearchText('MiXeD CaSe')).toBe('mixed case');
  });

  it('collapses runs of whitespace', () => {
    expect(normalizeSearchText('  Léon   Morin  ')).toBe('leon morin');
    expect(normalizeSearchText('a\tb\nc')).toBe('a b c');
  });

  it('flattens curly quotes to ASCII', () => {
    expect(normalizeSearchText('L’Amérique')).toBe("l'amerique");
    expect(normalizeSearchText('"Hello"')).toBe('"hello"');
    expect(normalizeSearchText('“Hello”')).toBe('"hello"');
    expect(normalizeSearchText('‘single’')).toBe("'single'");
  });

  it('treats dashes as word boundaries (space)', () => {
    expect(normalizeSearchText('co-star')).toBe('co star');     // ASCII hyphen
    expect(normalizeSearchText('co–star')).toBe('co star');     // en-dash
    expect(normalizeSearchText('co—star')).toBe('co star');     // em-dash
    expect(normalizeSearchText('co‐star')).toBe('co star');     // hyphen U+2010
    expect(normalizeSearchText('X-Files')).toBe('x files');
    expect(normalizeSearchText('Spider-Man 2')).toBe('spider man 2');
  });

  it('handles already-normalized input idempotently', () => {
    const normalized = normalizeSearchText('Léon');
    expect(normalizeSearchText(normalized)).toBe(normalized);
  });
});

describe('matchesSearch', () => {
  it('treats empty query as match-everything', () => {
    expect(matchesSearch('Anything', '')).toBe(true);
    expect(matchesSearch('Anything', '   ')).toBe(true);
    expect(matchesSearch('Anything', null)).toBe(true);
    expect(matchesSearch('Anything', undefined)).toBe(true);
  });

  it('treats null/undefined haystack as no match (unless query is empty)', () => {
    expect(matchesSearch(null, 'foo')).toBe(false);
    expect(matchesSearch(undefined, 'foo')).toBe(false);
    expect(matchesSearch(null, '')).toBe(true); // empty query wins
  });

  it('finds accented title from unaccented query', () => {
    expect(matchesSearch('Léon', 'Leon')).toBe(true);
    expect(matchesSearch('Amélie', 'Amelie')).toBe(true);
    expect(matchesSearch('Pokémon: The First Movie', 'pokemon')).toBe(true);
    expect(matchesSearch('José Padilha', 'jose')).toBe(true);
    expect(matchesSearch('François Truffaut', 'francois')).toBe(true);
    expect(matchesSearch('El Niño', 'nino')).toBe(true);
  });

  it('finds unaccented title from accented query', () => {
    expect(matchesSearch('Leon', 'Léon')).toBe(true);
  });

  it('still matches plain-ASCII titles unchanged', () => {
    expect(matchesSearch('The Matrix', 'matrix')).toBe(true);
    expect(matchesSearch('Inception', 'cept')).toBe(true);
    expect(matchesSearch('Inception', 'xyz')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(matchesSearch('THE MATRIX', 'matrix')).toBe(true);
    expect(matchesSearch('the matrix', 'MATRIX')).toBe(true);
    expect(matchesSearch('LéOn', 'LEON')).toBe(true);
  });

  it('handles whitespace noise in either side', () => {
    expect(matchesSearch('  Léon   Morin  ', 'leon morin')).toBe(true);
    expect(matchesSearch('Léon Morin', '  léon  ')).toBe(true);
  });

  it('handles curly-quote and dash variants in either side', () => {
    expect(matchesSearch("L'Amérique", 'l’amerique')).toBe(true);
    expect(matchesSearch('co-star', 'co–star')).toBe(true);
  });

  it('matches hyphenated titles from space-separated queries (and vice versa)', () => {
    expect(matchesSearch('The X-Files', 'x files')).toBe(true);
    expect(matchesSearch('The X-Files', 'x-files')).toBe(true);
    expect(matchesSearch('Spider-Man 2', 'spider man')).toBe(true);
    expect(matchesSearch('Spider Man 2', 'spider-man')).toBe(true);
  });

  it('non-Latin scripts (Cyrillic) still work case-insensitively', () => {
    expect(matchesSearch('Бандитский Петербург', 'бандитский')).toBe(true);
    expect(matchesSearch('БАНДИТСКИЙ', 'бандитский')).toBe(true);
  });
});
