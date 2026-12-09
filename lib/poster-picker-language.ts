// Language chips and filtering shared by both poster pickers
// (`poster-picker-modal` for /nest and /wishlist,
// `franchise-poster-picker-modal` for /franchises).
//
// Chips are limited to English, the title's original language (null for
// franchises) and the browser locale, and only for languages present in the
// TMDB response - a French film with no Russian posters shows no RU chip
// even to a Russian viewer. Textless is tracked separately. If none of the
// three has posters (rare), every present language is listed alphabetically.

export const ALL = 'all' as const;
export const TEXTLESS = 'textless' as const;
export type LangFilter = typeof ALL | typeof TEXTLESS | string;

// Minimal structural shape the helpers operate on — both `SlimPoster`
// (lib/media-item-service.ts) and the local `PosterEntry` in the movie
// picker satisfy this without explicit typing.
type PosterLike = { iso639_1: string | null };

export type LanguageChipState = {
  // Ordered chip slugs (lowercase ISO 639-1). Drives the chip render order.
  langs:       string[];
  // Per-language poster count — used for the "(N)" chip suffix.
  langCount:   Map<string, number>;
  // Whether any poster has iso639_1 === null — drives the Textless chip.
  hasTextless: boolean;
};

// Browser locale's primary subtag, lowercased. SSR-safe: null when
// `navigator` is absent.
export function getBrowserLanguage(): string | null {
  if (typeof navigator === 'undefined' || !navigator.language) return null;
  const primary = navigator.language.split('-')[0];
  return primary ? primary.toLowerCase() : null;
}

// Candidate chips EN → original → browser, intersected with the languages
// TMDB returned; alphabetical fallback as described above. `browserLanguage`
// is a parameter so the helper stays pure; tests pass it explicitly.
export function computeLanguageChipState(
  posters:          ReadonlyArray<PosterLike>,
  originalLanguage: string | null | undefined,
  browserLanguage:  string | null = getBrowserLanguage(),
): LanguageChipState {
  const langCount = new Map<string, number>();
  let hasTextless = false;
  for (const p of posters) {
    if (p.iso639_1 === null) {
      hasTextless = true;
    } else if (p.iso639_1) {
      const lang = p.iso639_1.toLowerCase();
      langCount.set(lang, (langCount.get(lang) ?? 0) + 1);
    }
  }

  const candidates: string[] = [];
  for (const raw of ['en', originalLanguage, browserLanguage]) {
    if (!raw) continue;
    const lang = raw.toLowerCase();
    if (candidates.includes(lang)) continue;
    if (!langCount.has(lang))      continue;
    candidates.push(lang);
  }
  const langs = candidates.length > 0
    ? candidates
    : Array.from(langCount.keys()).sort();

  return { langs, langCount, hasTextless };
}

// Default chip on a fresh modal open: first language chip if any,
// else Textless if textless posters exist, else ALL (only when there
// are no posters at all — empty-state branch handles rendering).
export function selectDefaultFilter(state: LanguageChipState): LangFilter {
  if (state.langs.length > 0)  return state.langs[0];
  if (state.hasTextless)       return TEXTLESS;
  return ALL;
}

// Apply the current chip filter to the poster list. Order is preserved
// (callers MUST NOT re-sort — backend `transformPosters` is the
// authoritative sort by voteAverage DESC, voteCount DESC).
export function filterPostersByLang<T extends PosterLike>(
  posters: T[],
  filter:  LangFilter,
): T[] {
  if (filter === ALL)      return posters;
  if (filter === TEXTLESS) return posters.filter((p) => p.iso639_1 === null);
  return posters.filter((p) => p.iso639_1?.toLowerCase() === filter);
}
