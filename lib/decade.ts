// Decade helpers for the TV rankings. A decade is its start year (1980 ->
// "1980s"); the range is the 1960s-2020s. The earlier ones are left out: no
// series of the 1940s and only a handful of the 1950s have the votes on TMDB.

export type Decade = 1960 | 1970 | 1980 | 1990 | 2000 | 2010 | 2020;

export const SUPPORTED_DECADES: readonly Decade[] = [
  1960, 1970, 1980, 1990, 2000, 2010, 2020,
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
