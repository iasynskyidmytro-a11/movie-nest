import type { CastCredit, CrewCredit } from '@/components/people/people-types';

// ─── Known For ranking ───────────────────────────────────────────────────────
// Score = baseScore × tvWeight.
//   baseScore = log10(voteCount + 1)^2 * voteAverage  (title fame × quality)
//   tvWeight  = (TV only, when both episodeCount + show's numberOfEpisodes
//                are known) ratio penalty + main-cast boost:
//                  ratio       = clamp01(episodeCount / numberOfEpisodes)
//                  mainCastQ   = ratio >= 0.5
//                  episodeBoost = mainCastQ ? 1 + log10(episodeCount + 1) : 1
//                  tvWeight     = ratio * episodeBoost
//
// TMDb `popularity` is deliberately excluded: it is recency/airing-skewed and
// surfaces talk-show cameos over iconic films (docs/project-context/FEATURES.md, § 8a).
//
// The ratio crushes a guest in a 400-episode show (`Family Guy / RDJ`,
// ≈ 0.0025) and drops a recurring role (`Ally McBeal / RDJ`, ≈ 0.23); a true
// main cast (`Friends / Aniston`, 1) keeps the boost, so signature TV roles
// still beat the person's movies. Movies: tvWeight = 1. TV with an unknown
// numberOfEpisodes uses the episode-count heuristic below instead.
//
// The structural param serves both CastCredit (the Known For section) and
// FilmoItem (the filmography "Known For" sort).
function knownForScore(c: {
  voteCount:        number | null;
  voteAverage:      number | null;
  episodeCount?:    number | null;
  numberOfEpisodes?: number | null;
  mediaType?:       string;
}): number {
  const voteAverage = c.voteAverage ?? 0;
  const baseScore =
    c.voteCount != null
      ? Math.pow(Math.log10(c.voteCount + 1), 2) * voteAverage
      : voteAverage;

  const isTV = c.mediaType === 'tv';
  const ec   = c.episodeCount;
  const ne   = c.numberOfEpisodes;

  if (isTV && ec != null) {
    if (ne != null && ne > 0) {
      // Exact ratio path — show's total is known.
      const ratio = Math.min(1, ec / ne);
      const episodeBoost = ratio >= 0.5 ? (1 + Math.log10(ec + 1)) : 1;
      return baseScore * ratio * episodeBoost;
    }
    // Heuristic when the show isn't cached as a MediaItem and
    // numberOfEpisodes is unknown: 30+ episodes is a cheap proxy for a
    // multi-season main role (US sitcom seasons run 13-22 eps). Below 30,
    // assume guest / recurring / single-season - no boost. Once
    // numberOfEpisodes is backfilled, the exact path above takes over.
    return ec >= 30
      ? baseScore * (1 + Math.log10(ec + 1))
      : baseScore;
  }

  // Movies have ec === null, factor = 1 (no modifier). Pre-backfill
  // credits with voteCount=null already collapsed to voteAverage-only
  // in baseScore above.
  return baseScore;
}

// Deterministic Known For comparator: score desc → voteCount desc → title asc.
// Shared by `selectKnownFor` (section) and `bySortMode` (filmography sort).
// The TV fields are optional in the param, but the real callers (CastCredit /
// FilmoItem) carry them, so the TV ratio penalty applies.
export function compareByKnownFor(
  a: { voteCount: number | null; voteAverage: number | null; episodeCount?: number | null; numberOfEpisodes?: number | null; mediaType?: string; title: string },
  b: { voteCount: number | null; voteAverage: number | null; episodeCount?: number | null; numberOfEpisodes?: number | null; mediaType?: string; title: string },
): number {
  const scoreDelta = knownForScore(b) - knownForScore(a);
  if (scoreDelta !== 0) return scoreDelta;
  const countDelta = (b.voteCount ?? -1) - (a.voteCount ?? -1);
  if (countDelta !== 0) return countDelta;
  return a.title.localeCompare(b.title);
}

// Top-12 titles a person is "known for" — picked by their PRIMARY role, not
// every credit they touched. The pool is chosen by TMDb `knownForDepartment`:
//   - 'Acting' (or null/unknown) → cast credits — what they acted in.
//   - anything else (Directing, Writing, Production, …) → crew credits whose
//     `department` matches (TMDb's shared vocabulary, so an exact match works).
// So a director's Known For shows the films they DIRECTED, not a cameo.
//
// Ranking is UNIFIED across mediaTypes, with no movies-vs-TV slot split: a
// forced split put weak TV credits beside an actor's top movies. Main TV
// roles still rank by score through the ratio penalty in `knownForScore`
// (Breaking Bad for Cranston, Friends for Aniston).
export function selectKnownFor(
  knownForDepartment: string | null,
  cast: CastCredit[],
  crew: CrewCredit[],
): (CastCredit | CrewCredit)[] {
  const pool: (CastCredit | CrewCredit)[] =
    knownForDepartment && knownForDepartment !== 'Acting'
      ? crew.filter((c) => c.department === knownForDepartment)
      : cast;
  // Dedupe by COMPOSITE (mediaType, tmdbId): several roles on one title
  // (dual character, directed + produced) collapse, but a movie and a TV
  // show can share a numeric tmdbId and MUST stay distinct.
  const byKey = new Map<string, CastCredit | CrewCredit>();
  for (const c of pool) {
    const key = `${c.mediaType}:${c.tmdbId}`;
    if (!byKey.has(key)) byKey.set(key, c);
  }
  return Array.from(byKey.values()).sort(compareByKnownFor).slice(0, KNOWN_FOR_COUNT);
}

// How many titles Known For shows: four full rows of three.
const KNOWN_FOR_COUNT = 12;
const KNOWN_FOR_COLS = 3;

// Known For posters narrower than this (rem, 2:3) would be too small
// to make out; when that is all that fits the height, the posters keep
// KNOWN_FOR_FALLBACK_TILE (or what the room allows) and the tab scrolls.
const KNOWN_FOR_MIN_TILE = 6;
const KNOWN_FOR_FALLBACK_TILE = 8.75;

// The biography keeps at least this much (rem) beside the Known For column.
export const BIOGRAPHY_MIN_REM = 30;

// The Known For grid, in px, read from offsets and client sizes.
//
// Beside the biography (the three-column layout): three to a row, the
// largest posters with which every row fits the height left under the
// heading, but never so wide that the biography gets less than
// BIOGRAPHY_MIN_REM. Under the biography, or alone in its column: posters
// of about KNOWN_FOR_FALLBACK_TILE filling `columnWidth`.
export function fitKnownForTiles(
  scroll: HTMLElement,
  tiles: HTMLElement,
  count: number,
  besideBiography: boolean,
  columnWidth: number,
): { cols: number; width: number } {
  const tileStyle = getComputedStyle(tiles);
  const colGap = parseFloat(tileStyle.columnGap) || 0;
  const rowGap = parseFloat(tileStyle.rowGap) || 0;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const minTile = KNOWN_FOR_MIN_TILE * rem;
  const fallbackTile = KNOWN_FOR_FALLBACK_TILE * rem;

  if (!besideBiography) {
    const cols = Math.max(2, Math.floor((columnWidth + colGap) / (fallbackTile + colGap)));
    return { cols, width: Math.floor((columnWidth - (cols - 1) * colGap) / cols) };
  }

  let top = 0;
  for (let node: HTMLElement | null = tiles; node && node !== scroll; node = node.offsetParent as HTMLElement | null) {
    top += node.offsetTop;
  }
  const height = scroll.clientHeight - top - (parseFloat(getComputedStyle(scroll).paddingBottom) || 0);
  const rows = Math.ceil(count / KNOWN_FOR_COLS);
  const byWidth = (columnWidth - (KNOWN_FOR_COLS - 1) * colGap) / KNOWN_FOR_COLS;
  const byHeight = (height - (rows - 1) * rowGap) / rows / 1.5;
  const tile = Math.floor(Math.min(byWidth, byHeight));
  return {
    cols: KNOWN_FOR_COLS,
    width: tile >= minTile ? tile : Math.floor(Math.min(byWidth, fallbackTile)),
  };
}
