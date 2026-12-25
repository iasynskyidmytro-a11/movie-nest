// Diacritics-, case- and whitespace-insensitive comparison key for the searches
// and filters over lists that are already in the browser. Each of them passes
// both the haystack and the needle through it so matching stays consistent;
// stored data is never changed. A change here does not reach the searches in the
// database: the people search has its rules in the SQL function
// person_search_key(). Punctuation aliases (curly quotes, dashes, primes) become ASCII,
// NFD + mark stripping removes accents (é→e, ñ→n), then lowercase, trim and
// whitespace collapse.
//
// Memoized: the same titles and queries are re-normalized on every keystroke
// (20K calls per keystroke for a 10K-item library). The cap bounds memory in
// a tab that stays open; clearing on overflow costs only recomputes.
const NORMALIZE_CACHE = new Map<string, string>();
const NORMALIZE_CACHE_LIMIT = 100_000;

export function normalizeSearchText(value: string | null | undefined): string {
  if (value == null) return '';
  const cached = NORMALIZE_CACHE.get(value);
  if (cached !== undefined) return cached;

  const normalized = value
    // Typographic single quotes / primes → ASCII apostrophe.
    .replace(/[‘’‚‛′‵]/g, "'")
    // Typographic double quotes / primes → ASCII double quote.
    .replace(/[“”„‟″‶]/g, '"')
    // Hyphens and dashes → space: a hyphen is a word boundary, so "X Files"
    // finds "X-Files" and "spider man" finds "Spider-Man".
    .replace(/[‐‑‒–—−-]/g, ' ')
    // Decompose accented characters into base + combining marks.
    .normalize('NFD')
    // Drop all combining marks (the diacritics themselves).
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    // Collapse runs of whitespace so "Léon  Morin"-style typos still match.
    .replace(/\s+/g, ' ');

  if (NORMALIZE_CACHE.size >= NORMALIZE_CACHE_LIMIT) NORMALIZE_CACHE.clear();
  NORMALIZE_CACHE.set(value, normalized);
  return normalized;
}

// True when the normalized `query` is a substring of the normalized
// `haystack`. An empty or whitespace-only query matches everything.
export function matchesSearch(
  haystack: string | null | undefined,
  query: string | null | undefined,
): boolean {
  const q = normalizeSearchText(query);
  if (q.length === 0) return true;
  return normalizeSearchText(haystack).includes(q);
}
