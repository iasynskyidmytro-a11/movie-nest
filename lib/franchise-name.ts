// TMDb names collections "<Name> Collection" and sometimes adds a year for
// reboots ("Death Race (2008) Collection"); the UI says "franchise" and needs
// neither suffix. Both are stripped repeatedly, so either order works:
//   "Death Race (2008) Collection" → "Death Race (2008)" → "Death Race"
//   "Death Race Collection (2008)" → "Death Race Collection"  → "Death Race"
// Only 4-digit years go ("Star Wars (Original)" stays). Render time only:
// stored data and search keep the original name.
export function stripCollectionSuffix(name: string): string {
  let cleaned = name;
  while (true) {
    const before = cleaned;
    cleaned = cleaned.replace(/\s*Collection\s*$/i, '').trim();
    cleaned = cleaned.replace(/\s*\(\d{4}\)\s*$/, '').trim();
    if (cleaned === before) break;
  }
  // Defensive: if every token was stripped away, fall back to the
  // source rather than rendering an empty string.
  return cleaned.length > 0 ? cleaned : name;
}
