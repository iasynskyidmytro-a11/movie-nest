import { type ImportItem, type SkippedFile } from '@/lib/bulk-import-parser';

export const HARD_CAP = 500;
export const SOFT_WARNING_THRESHOLD = 100;

export type Step = 'pick' | 'review' | 'progress';

export interface EditableItem extends ImportItem {
  /** Synthetic stable id since ImportItem itself doesn't have one. */
  rowId: string;
  /** Whether this row is included in the import. */
  selected: boolean;
  /** Per-row destination — defaults to 'nest', user can change. */
  destination: 'nest' | 'wishlist';
  /**
   * The parser's output at row creation, never mutated. Marks user edits
   * (tint on changed fields) and powers "reset to detected", which restores
   * title/year without touching selection or destination. mediaType is
   * always 'movie' and not editable, so it isn't snapshotted.
   */
  original: {
    title: string;
    year: number | null;
  };
  /**
   * For `status='ambiguous'` rows: the candidate the user picked, sent to the
   * import as `item.tmdbId`. While `null` the row is blocked from import
   * (`validSelected` filters it out).
   */
  selectedAmbiguousTmdbId: number | null;
}

export interface ProgressEntry {
  index: number;
  title: string;
  status: 'added' | 'already-in-library' | 'no-match' | 'failed';
  matchedTitle?: string;
  error?: string;
}

export interface ImportSummary {
  added: number;
  alreadyInLibrary: number;
  noMatch: number;
  failed: number;
}

// Per-row preview result from the read-only dry-run. `alreadyIn`:
//   - 'nest' / 'wishlist' → already in library: row locked, LibraryBadge shown
//   - null                → matched, not in library yet; row stays editable
//   - undefined           → preview still in flight (or it failed silently)
// `tmdbId` is forwarded to the import so it skips its own TMDB search.
interface AmbiguousCandidate {
  tmdbId: number;
  title: string;
  year: number;
}

export interface PreviewResult {
  status: 'matched' | 'no-match' | 'failed' | 'ambiguous';
  alreadyIn: 'nest' | 'wishlist' | null;
  tmdbId?: number;
  matchedTitle?: string;
  /**
   * The candidate's release year. When it differs from the parsed year,
   * Step 2 shows it so the user sees why the match was accepted (festival
   * vs theatrical, year typos). Informational only: import resolves by
   * tmdbId, never by year.
   */
  matchedYear?: number;
  /** Match quality: 'high' = exact year, 'medium' = ±1, 'low' = looser
   * (title mismatch / ambiguous fallback). */
  matchConfidence?: 'high' | 'medium' | 'low';
  /**
   * Why a match is not exact (informational only):
   *   'year mismatch'  → medium confidence, year drift
   *   'title mismatch' → low confidence, loose-prefix TMDB fallback
   *   'ambiguous'      → status='ambiguous' (multiple candidates)
   *   'tv fallback'    → found via TMDB /search/tv after the movie passes
   *                      found nothing (miniseries / show)
   */
  matchReason?: 'year mismatch' | 'title mismatch' | 'ambiguous' | 'tv fallback';
  /** Candidates the user must pick between when status='ambiguous'. */
  candidates?: AmbiguousCandidate[];
}

export const SKIP_REASON_LABEL: Record<SkippedFile['reason'], string> = {
  'not-video': 'Not a video file',
  hidden: 'Hidden / system file',
  'series-episode': 'TV episode files are not supported',
  'no-year': 'Missing year - rename to "Title (Year).ext" to include',
};
