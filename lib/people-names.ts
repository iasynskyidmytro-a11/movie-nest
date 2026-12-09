// MediaItem.director / writer / actors are denormalized name lists stored as a
// single string. The separator is ` * ` because TMDb person names legitimately
// contain commas ("Meghan, Duchess of Sussex", "Ray Parker, Jr.") and hyphens
// ("Daniel Day-Lewis"), while no name in the catalogue contains an asterisk.
// Every reader and writer of those three fields goes through this module -
// never split them on a comma.
export const PEOPLE_NAME_SEPARATOR = ' * ';

export function joinPeopleNames(names: ReadonlyArray<string>): string {
  return names.join(PEOPLE_NAME_SEPARATOR);
}

// Drops empty tokens and the legacy OMDb-era "N/A" placeholder.
export function splitPeopleNames(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split('*')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.toLowerCase() !== 'n/a');
}
