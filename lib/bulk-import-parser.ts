// Filename -> import-item parser for "Bulk import from folder"
// (POST /api/movies/bulk-import). Pure: no I/O, no DOM, no fetches.
// The dialog passes the files from `<input type="file" webkitdirectory>` to
// `analyzeDirectory`, the user reviews the rows, and the endpoint matches
// each one through TMDB search.
//
// Movie-only: no episodes, season folders or box sets (series belong on
// Discover). Parsing is permissive and reports a `confidence` band instead
// of throwing, since the user fixes ambiguous rows in the preview.

// ── Types ────────────────────────────────────────────────────────────────────

export type Confidence = 'high' | 'medium' | 'low';

// Pinned to the literal `'movie'`. The field stays on `ImportItem` so the
// downstream API + UI contract (which still expects a mediaType key) keeps
// type-checking; the parser will never produce anything else.
export type ImportMediaType = 'movie';

/** Output of the per-filename parser. */
export interface ParsedFilename {
  /** Cleaned, Title-Cased title with year tokens removed. */
  title: string;
  /** Release year if confidently extracted; null if absent or ambiguous. */
  year: number | null;
  /** Confidence band — drives the preview UI's "needs review" highlight. */
  confidence: Confidence;
}

/** Single file as supplied by the directory picker. */
export interface FileEntry {
  /**
   * Path relative to the picked root, forward-slash regardless of OS.
   * E.g. `"Films/The Dark Knight (2008).mkv"`.
   */
  relativePath: string;
}

/** Final import-ready row, one per movie candidate. */
export interface ImportItem {
  title: string;
  year: number | null;
  mediaType: ImportMediaType;
  confidence: Confidence;
  /**
   * Original folder or filename the row was parsed from. Surfaced in the
   * preview so a user can map a row back to disk.
   */
  source: string;
}

// ── Constants ────────────────────────────────────────────────────────────────

const VIDEO_EXTENSIONS = new Set([
  'mkv', 'mp4', 'avi', 'mov', 'm4v', 'wmv', 'ts', 'webm', 'mpg', 'mpeg', 'flv',
]);

// Disc-backup folder markers: a path through one of these is one movie (the
// folder above the marker), not dozens of `.m2ts` / `.vob` / `.ifo` items:
//   Movie (2010)/BDMV/STREAM/00000.m2ts   ← Blu-ray
//   Movie (2010)/VIDEO_TS/VTS_01_1.VOB    ← DVD
const DISC_MARKERS = new Set(['bdmv', 'video_ts']);

// Episode markers. Folder import is movie-only, so such files are rejected
// before the movie parser runs: "Show.2022.S01E01.WEB-DL.mkv" would
// otherwise yield a bogus movie from its title + year. Covers:
//   S01E01, S01.E01, S01_E01, S1E1, s01 e01    (with optional v2/v3 suffix)
//   1x01, 01x012                                (with optional v2/v3 suffix)
//   Season 1 Episode 1, Season 01 Ep 01
// The non-alphanumeric guards on both ends stop matches inside other tokens,
// and the digit caps (2 + 3) keep "1920x1080" from matching.
const EPISODE_RX =
  /(?:^|[^a-z0-9])(?:s\d{1,2}[._\s-]*e\d{1,3}(?:v\d+)?|season\s*\d+\s*(?:episode|ep)\s*\d+|\d{1,2}x\d{1,3}(?:v\d+)?)(?:[^a-z0-9]|$)/i;

// Quality / codec / source / release-group tokens that should be stripped
// from the title before year extraction. Word-boundary anchored.
const TECH_TAGS = [
  '2160p', '1080p', '720p', '480p', '4k', 'uhd',
  'bluray', 'blu-ray', 'brrip', 'bdrip', 'webrip', 'web-?dl(?:rip)?', 'dlrip',
  'hdrip', 'dvdrip', 'hdtv', 'pdtv', 'dvdscr',
  'upscale', 'ai-?upscale', 'final',
  'x264', 'x265', 'h\\.?264', 'h\\.?265', 'hevc', 'avc',
  'aac', 'ac3', 'dts(?:-?hd)?', 'truehd', 'mp3', 'flac',
  'repack', 'proper', 'extended', 'remastered', 'unrated', 'directors?\\.?cut',
  '10bit', '8bit', 'imax', 'hdr(?:10)?', 'sdr', 'dv',
  // Streaming-service tags as in scene release names. `max` (HBO Max) is
  // left out: false positives on "Mad Max" / "Max Payne" outweigh the rare
  // `Title.2023.MAX.WEB-DL.mkv`.
  'amzn', 'nf', 'hulu', 'dsnp', 'atvp',
  'rarbg', 'yify', 'yts(?:\\.[a-z]+)?', 'ettv', 'evo', 'galaxy',
];
const TECH_RX = new RegExp(`\\b(?:${TECH_TAGS.join('|')})\\b`, 'gi');

// Year bounds: 1888 (Roundhay Garden Scene, the earliest film) to next year.
// The files exist on disk, so +1 only covers early rips of films due next
// year; a wider buffer would just let 4-digit title tokens (e.g. 2028) pass
// as years. `getYearMax()` is a function so an instance that runs for years
// without a redeploy does not start rejecting valid years.
const YEAR_MIN = 1888;
function getYearMax(): number {
  return new Date().getFullYear() + 1;
}

// ── Filename normalization ──────────────────────────────────────────────────

/**
 * Strip the file extension if it's a known video extension. Folder names
 * never have extensions stripped.
 */
function stripVideoExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return name;
  const ext = name.slice(dot + 1).toLowerCase();
  if (VIDEO_EXTENSIONS.has(ext)) return name.slice(0, dot);
  return name;
}

/**
 * Replace separator characters (`_`, `.`, `-`) with spaces, drop bracketed
 * release-group tags `[FOO]` / `(BAR)` *unless* the bracket contains a year
 * (`(2008)` is a common way to encode it), collapse whitespace.
 */
function normalizeSeparators(name: string): string {
  let s = name;

  // Drop bracketed groups that don't contain a year.
  s = s.replace(/\[([^\]]*)\]/g, (full, inner: string) =>
    /\b\d{4}\b/.test(inner) ? full : ' ',
  );
  s = s.replace(/\(([^)]*)\)/g, (full, inner: string) =>
    /\b\d{4}\b/.test(inner) ? full : ' ',
  );

  // Strip enclosing brackets/parens around content we kept (e.g., "(2008)" → "2008").
  s = s.replace(/[()\[\]]/g, ' ');

  // Separators → spaces. Leave apostrophes and ampersands (they're title
  // characters, not separators).
  s = s.replace(/[._\-+]/g, ' ');

  s = s.replace(/\s+/g, ' ').trim();

  return s;
}

function stripTechTags(s: string): string {
  return s.replace(TECH_RX, ' ').replace(/\s+/g, ' ').trim();
}

// ── Year extraction ──────────────────────────────────────────────────────────

interface YearMatch {
  year: number;
  /** Character index into the input string where the year begins. */
  index: number;
  /** Character index just past the year. */
  end: number;
}

function findYears(s: string): YearMatch[] {
  const out: YearMatch[] = [];
  // 4-digit numbers with non-digit boundaries on both sides.
  const rx = /(?<![\d])(\d{4})(?![\d])/g;
  // Upper bound once per call, not per match.
  const yearMax = getYearMax();
  let m: RegExpExecArray | null;
  while ((m = rx.exec(s)) !== null) {
    const year = parseInt(m[1], 10);
    if (year >= YEAR_MIN && year <= yearMax) {
      out.push({ year, index: m.index, end: m.index + 4 });
    }
  }
  return out;
}

// ── Title casing ─────────────────────────────────────────────────────────────

const SMALL_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'nor', 'of',
  'on', 'or', 'so', 'the', 'to', 'up', 'yet', 'vs', 'via',
]);

function titleCase(s: string): string {
  const words = s.split(/\s+/).filter(Boolean);
  return words
    .map((w, i) => {
      const lower = w.toLowerCase();
      // Always capitalize first and last word; small words in the middle stay
      // lowercase. Words containing a digit (years, "2049") preserve original.
      if (/\d/.test(w)) return w;
      if (i !== 0 && i !== words.length - 1 && SMALL_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

// ── Per-filename parser ──────────────────────────────────────────────────────

/**
 * Parse one filename or folder name into `{ title, year, confidence }`.
 *
 * Examples (full coverage in `__tests__/unit/bulk-import-parser.test.ts`):
 * - `"the_dark_knight_2008.mkv"`        → `{ title: "The Dark Knight", year: 2008, confidence: "high" }`
 * - `"Blade.Runner.2049.2017.1080p.mkv"` → `{ title: "Blade Runner 2049", year: 2017, confidence: "high" }`
 * - `"the_primal_vision_1990_2001"`     → `{ title: "The Primal Vision 1990", year: 2001, confidence: "medium" }`
 * - `"Some Movie Without Year"`         → `{ title: "Some Movie Without Year", year: null, confidence: "low" }`
 */
export function parseFilename(rawName: string): ParsedFilename {
  const stem = stripVideoExtension(rawName);
  // Tech tags are stripped BEFORE separator normalization too: `WEB-DL` and
  // `H.264` contain the `-` / `.` that normalization turns into spaces. The
  // second pass catches tokens that normalization exposes (e.g. a `1080p`
  // freed from brackets).
  const normalized = stripTechTags(normalizeSeparators(stripTechTags(stem)));

  const yearMatches = findYears(normalized);

  // No year detected — title is the whole normalized string, low confidence.
  if (yearMatches.length === 0) {
    return {
      title: titleCase(normalized) || stem,
      year: null,
      confidence: 'low',
    };
  }

  // A year is "trailing" when no letter follows it in the normalized string
  // (only spaces or digits), e.g. both years in `1990 2001`.
  const isTrailing = (m: YearMatch): boolean =>
    !/[a-z]/i.test(normalized.slice(m.end));

  const trailing = yearMatches.filter(isTrailing);
  const middle = yearMatches.filter((m) => !isTrailing(m));

  // ── Single-year cases ──────────────────────────────────────────────────────
  if (yearMatches.length === 1) {
    const m = yearMatches[0];
    const title = normalized.slice(0, m.index).trim();
    if (isTrailing(m)) {
      // High confidence — the canonical "Title YYYY" form.
      return {
        title: titleCase(title) || stem,
        year: m.year,
        confidence: 'high',
      };
    }
    // Year in the middle, unknown release tags after it (e.g. "Coyote Ugly
    // 2000 Web Dlrip 265"). A single in-range year is reliable, so take the
    // prefix as title, with medium confidence for the user to review.
    if (title.length === 0) {
      // Year is the first token — nothing to use as title. Keep low + null.
      return { title: titleCase(normalized) || stem, year: null, confidence: 'low' };
    }
    return {
      title: titleCase(title),
      year: m.year,
      confidence: 'medium',
    };
  }

  // ── Multi-year cases ──────────────────────────────────────────────────────
  //   A) A year inside the title plus trailing years: the middle year is
  //      title text, the latest trailing year is the release.
  //   B) Only trailing years ("the_primal_vision_1990_2001" -> "The Primal
  //      Vision", 1990): ambiguous (a range, a re-release), so the EARLIEST
  //      is the release and all trailing years leave the title; medium.

  if (trailing.length >= 1) {
    const release =
      middle.length > 0
        // Pattern A: latest trailing year wins as release.
        ? trailing.reduce((a, b) => (b.year > a.year ? b : a))
        // Pattern B: earliest trailing year wins; treat the rest as
        // re-release / encoder / range tail.
        : trailing.reduce((a, b) => (b.year < a.year ? b : a));

    const title = normalized.slice(0, release.index).trim();

    // High only for the clean Pattern A shape (one trailing year, at least
    // one middle year acting as title-text). Anything else surfaces for
    // user review.
    const confidence: Confidence =
      trailing.length === 1 && middle.length >= 1 ? 'high' : 'medium';

    return {
      title: titleCase(title) || stem,
      year: release.year,
      confidence,
    };
  }

  // Multiple years but none trailing — all middle. No release-year signal,
  // pick the latest as a guess and mark medium. Rare shape like
  // "1917 1985 release.mkv".
  const release = yearMatches.reduce((a, b) => (b.year > a.year ? b : a));
  const title = (
    normalized.slice(0, release.index) + normalized.slice(release.end)
  ).replace(/\s+/g, ' ').trim();
  return {
    title: titleCase(title) || stem,
    year: release.year,
    confidence: 'medium',
  };
}

// ── Path / file helpers ──────────────────────────────────────────────────────

function isVideoFile(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return false;
  return VIDEO_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * True when the name carries a TV episode marker (see `EPISODE_RX`). Folder
 * import is movie-only, so such files never become movie candidates, even
 * when a title + year can be parsed from them.
 */
export function isEpisodeLikeFilename(name: string): boolean {
  return EPISODE_RX.test(stripVideoExtension(name));
}

function basename(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

function pathSegments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

/**
 * For a path inside a disc backup (BDMV / VIDEO_TS), the disc root: the
 * folder that CONTAINS the marker. Null otherwise.
 *
 * Examples:
 *   `Films/Movie (2010)/BDMV/STREAM/00001.m2ts`  →  `Films/Movie (2010)`
 *   `Movie (2010)/VIDEO_TS/VTS_01_1.VOB`        →  `Movie (2010)`
 *   `BDMV/STREAM/00001.m2ts`                    →  null (no parent folder
 *                                                   to use as title)
 *   `Inception (2010).mkv`                      →  null (not a disc)
 */
function findDiscRoot(path: string): string | null {
  const segs = pathSegments(path);
  for (let i = 0; i < segs.length; i++) {
    if (DISC_MARKERS.has(segs[i].toLowerCase())) {
      // Need at least one segment before the marker to use as a title.
      if (i < 1) return null;
      return segs.slice(0, i).join('/');
    }
  }
  return null;
}

/**
 * The known disc root containing this path, if any. Unlike `findDiscRoot`
 * this also catches files beside the marker (CERTIFICATE/, AACS/), whose
 * paths lack BDMV / VIDEO_TS but are still disc-internal.
 */
function matchDiscRoot(path: string, discRoots: Set<string>): string | null {
  let result: string | null = null;
  discRoots.forEach((root) => {
    if (result) return;
    if (path === root || path.startsWith(`${root}/`)) result = root;
  });
  return result;
}

/**
 * The file name without extension: the parse source of a movie candidate.
 * Never the parent folder (that fallback is only for disc backups), so
 * `Show (2022)/some-episode.mkv` cannot become a movie row via its folder.
 */
function movieTitleSource(path: string): string {
  const segs = pathSegments(path);
  const fileName = segs[segs.length - 1];
  return stripVideoExtension(fileName);
}

// ── Top-level grouper ────────────────────────────────────────────────────────

// Reasons surfaced in the dialog's "files not in import list" section so the
// user knows what was excluded and why.
export type SkipReason =
  // Subtitle/NFO/image and friends — never going into the list.
  | 'not-video'
  // .DS_Store / Thumbs.db / desktop.ini and other dotfiles.
  | 'hidden'
  // TV episode files (S01E01, 1x01, ...), rejected even with a valid title
  // + year. Separate from 'no-year' so the dialog can say "TV episode files
  // are not supported".
  | 'series-episode'
  // A video with no parseable year. Folder dumps hold stray videos (UI
  // helpers, screen recordings, mod files) that cannot be told from movies
  // without a year, so they land here, not in the preview.
  | 'no-year';

export interface SkippedFile {
  relativePath: string;
  reason: SkipReason;
}

export interface DirectoryAnalysis {
  /** Final import-ready rows (post-dedup, post-disc-consolidation). */
  items: ImportItem[];
  /** Per-file skip reasons; the dialog shows counts per reason. */
  skipped: SkippedFile[];
}

/**
 * Full directory walk: the import-ready rows AND the skip list, so the
 * dialog can show what was left out and why. `groupIntoImportItems` returns
 * the same items without the skip diagnostics. Every item is a movie.
 */
export function analyzeDirectory(entries: FileEntry[]): DirectoryAnalysis {
  const skipped: SkippedFile[] = [];
  const items: ImportItem[] = [];
  const discRoots = new Map<string, ImportItem>();
  const skippedDiscRoots = new Set<string>();

  // Pre-pass: find every disc root first, because sibling folders
  // (CERTIFICATE/, AACS/, AUX_DATA/) lack the marker but must still be
  // skipped silently as disc-internal, not reported.
  const allDiscRoots = new Set<string>();
  for (const entry of entries) {
    const root = findDiscRoot(entry.relativePath);
    if (root) allDiscRoots.add(root);
  }

  for (const entry of entries) {
    const name = basename(entry.relativePath);

    // Disc-internal file: the first one seen for a disc root creates its
    // movie row; the rest (including .ifo / .bup / .clpi / .mpls metadata)
    // are dropped silently, or a Blu-ray would flood the skipped report.
    const insideDisc = matchDiscRoot(entry.relativePath, allDiscRoots);
    if (insideDisc) {
      if (discRoots.has(insideDisc) || skippedDiscRoots.has(insideDisc)) continue;
      const folderName = insideDisc.split('/').pop() ?? insideDisc;
      const parsed = parseFilename(folderName);
      if (parsed.year === null) {
        skippedDiscRoots.add(insideDisc);
        skipped.push({ relativePath: insideDisc, reason: 'no-year' });
      } else {
        // Always a movie. A year-range name (`Show 2008-2013`) goes through
        // the multi-year rules and becomes a movie at the earliest year.
        discRoots.set(insideDisc, {
          title: parsed.title,
          year: parsed.year,
          mediaType: 'movie',
          confidence: parsed.confidence,
          source: insideDisc,
        });
      }
      continue;
    }

    if (name.startsWith('.')) {
      skipped.push({ relativePath: entry.relativePath, reason: 'hidden' });
      continue;
    }
    if (!isVideoFile(name)) {
      skipped.push({ relativePath: entry.relativePath, reason: 'not-video' });
      continue;
    }

    // An episode marker means TV content even with a clean title + year
    // (`Show.2022.S01E01.WEB-DL.mkv`); reject it before the movie matcher.
    if (isEpisodeLikeFilename(name)) {
      skipped.push({ relativePath: entry.relativePath, reason: 'series-episode' });
      continue;
    }

    // Video file -> movie candidate, skipped without a year: such files are
    // mostly noise (UI helpers, screen recordings, mod assets) that would
    // bury real candidates.
    const source = movieTitleSource(entry.relativePath);
    const parsed = parseFilename(source);
    if (parsed.year === null) {
      skipped.push({ relativePath: entry.relativePath, reason: 'no-year' });
      continue;
    }
    items.push({
      title: parsed.title,
      year: parsed.year,
      mediaType: 'movie',
      confidence: parsed.confidence,
      source,
    });
  }

  discRoots.forEach((row) => items.push(row));

  return { items: dedupe(items), skipped };
}

/**
 * One ImportItem per detected movie; duplicate `(title, year)` pairs keep
 * the row with the highest confidence. `analyzeDirectory` without the skip
 * diagnostics, kept for tests and callers that do not need them.
 */
export function groupIntoImportItems(entries: FileEntry[]): ImportItem[] {
  const items: ImportItem[] = [];
  const discRoots = new Map<string, ImportItem>();

  for (const entry of entries) {
    const name = basename(entry.relativePath);

    // Disc-backup detection — same one-row-per-disc consolidation as
    // analyzeDirectory. Done before file-extension and hidden checks
    // because `.m2ts`/`.vob` aren't in the video whitelist.
    const discRoot = findDiscRoot(entry.relativePath);
    if (discRoot) {
      if (discRoots.has(discRoot)) continue;
      const folderName = discRoot.split('/').pop() ?? discRoot;
      const parsed = parseFilename(folderName);
      if (parsed.year === null) continue;
      discRoots.set(discRoot, {
        title: parsed.title,
        year: parsed.year,
        mediaType: 'movie',
        confidence: parsed.confidence,
        source: discRoot,
      });
      continue;
    }

    if (!isVideoFile(name)) continue;
    if (name.startsWith('.')) continue; // hidden files
    // Episode-marker rejection — see analyzeDirectory for rationale.
    if (isEpisodeLikeFilename(name)) continue;

    // Non-disc video file → movie row. Source is always the file name —
    // folder-name fallback is reserved for disc-backup structures only.
    const source = movieTitleSource(entry.relativePath);
    const parsed = parseFilename(source);
    items.push({
      title: parsed.title,
      year: parsed.year,
      mediaType: 'movie',
      confidence: parsed.confidence,
      source,
    });
  }

  discRoots.forEach((movie) => items.push(movie));

  return dedupe(items);
}

// ── Dedup ────────────────────────────────────────────────────────────────────

const CONFIDENCE_RANK: Record<Confidence, number> = { high: 2, medium: 1, low: 0 };

function dedupKey(item: ImportItem): string {
  const t = item.title.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return `${item.mediaType}|${t}|${item.year ?? ''}`;
}

function dedupe(items: ImportItem[]): ImportItem[] {
  const map = new Map<string, ImportItem>();
  for (const it of items) {
    const key = dedupKey(it);
    const existing = map.get(key);
    if (!existing || CONFIDENCE_RANK[it.confidence] > CONFIDENCE_RANK[existing.confidence]) {
      map.set(key, it);
    }
  }
  return Array.from(map.values());
}
