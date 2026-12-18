// Decade helpers for the TV rankings. A decade is its start year (1980 ->
// "1980s"); the range is the 1950s-2020s. The 1940s are left out: no TMDB
// TV title from them meets the vote_count threshold, so the picker would
// offer a guaranteed-empty result. The 2030s are not added yet.

export type Decade = 1950 | 1960 | 1970 | 1980 | 1990 | 2000 | 2010 | 2020;

export const SUPPORTED_DECADES: readonly Decade[] = [
  1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020,
] as const;

export function isDecade(value: unknown): value is Decade {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    (SUPPORTED_DECADES as readonly number[]).includes(value)
  );
}

export function decadeLabel(decade: Decade): string {
  return `${decade}s`;
}
