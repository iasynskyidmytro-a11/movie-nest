// Catalogue preview for the public home page (the "How it works" block).
// The page renders on request, so `next build` needs no database, and asks
// this module, which keeps the last COMPLETE result in memory:
//   - the four queries run at most once an hour per process; concurrent
//     requests share one load;
//   - a result counts only if all four lists are non-empty, else one step of
//     the block would be empty;
//   - after a failure or an incomplete result the next try is 30 s later,
//     and neither ever discards the last complete result.
// `getHomePreview()` returns `null` when nothing complete exists; the page
// then leaves the block out until a later attempt succeeds.
// Only shared catalogue fields are read, nothing per visitor, so one
// process-wide copy is safe; it assumes a single long-lived server process
// (docs/ARCHITECTURE_DECISIONS.md, "Single-process runtime assumption").

import { prisma } from '@/lib/prisma';

export type HomePreviewTitle = {
  title:      string;
  posterPath: string | null;
  tmdbRating: number | null;
  year:       string | null;
};
export type HomePreviewFilm = HomePreviewTitle & { tmdbId: number };

export type HomePreview = {
  /** Five highest-grossing movies - the "Explore tops by era" step, Movies. */
  topByRevenue:   HomePreviewTitle[];
  /** Up to 20 top-rated movies - the "Catalogue your films" step. */
  topByRating:    HomePreviewTitle[];
  /** Five top-rated series - the "Explore tops by era" step, Series. */
  topSeries:      HomePreviewTitle[];
  /** James Cameron's films in display order - the "Explore further by talent" step. */
  cameronOrdered: HomePreviewFilm[];
};

/** How long a complete result is reused. */
export const HOME_PREVIEW_FRESH_MS = 60 * 60 * 1000;
/** How long to wait after a failure or an incomplete result before asking again. */
export const HOME_PREVIEW_RETRY_MS = 30 * 1000;

// James Cameron's films (director, producer and writer credits) for the
// TalentPreview step, joined against MediaItem for real posters and ratings;
// missing rows just shrink the 3×4 grid. Change this list and STATUSES in
// TalentPreview (components/how-it-works.tsx) together.
const CAMERON_TMDB_IDS = [
  280,     // Terminator 2: Judgment Day (1991)
  679,     // Aliens (1986)
  597,     // Titanic (1997)
  218,     // The Terminator (1984)
  19995,   // Avatar (2009)
  76600,   // Avatar: The Way of Water (2022)
  83533,   // Avatar: Fire and Ash (2025)
  2756,    // The Abyss (1989)
  36955,   // True Lies (1994)
  22559,   // Aliens of the Deep (2005)
  399579,  // Alita: Battle Angel (2019)
  290859,  // Terminator: Dark Fate (2019)
];

let lastComplete: { data: HomePreview; freshUntil: number } | null = null;
let retryNotBefore = 0;
let failedAttempts = 0;
let incompleteReported = false;
let inFlight: Promise<HomePreview | null> | null = null;

/** The lists that have nothing in them. The preview is complete when there are none. */
function emptyLists(p: HomePreview): string[] {
  return (Object.keys(p) as Array<keyof HomePreview>).filter((k) => p[k].length === 0);
}

async function loadFromCatalogue(): Promise<HomePreview> {
  // - `topByRevenue`: 5 recognisable big earners; movies only (revenue is a
  //   movie field).
  // - `topByRating`: the poster grid. The 10K vote floor keeps out obscure
  //   highly rated 1920s-30s titles visitors won't recognise. The All-Time
  //   Top Rated page uses 5K (`ALL_TIME_RATING_VOTE_FLOOR_MOVIE` in
  //   lib/ranking-service.ts) to admit classics; a showcase keeps 10K.
  const [topByRevenue, topByRating, topSeries, cameronFilms] = await Promise.all([
    prisma.mediaItem.findMany({
      where:   {
        posterPath: { not: null },
        mediaType:  'movie',
        revenue:    { not: null, gt: 0 },
      },
      orderBy: [{ revenue: 'desc' }, { tmdbId: 'asc' }],
      take:    5,
      select:  { title: true, posterPath: true, tmdbRating: true, year: true },
    }),
    prisma.mediaItem.findMany({
      where:   {
        posterPath:    { not: null },
        tmdbRating:    { not: null },
        tmdbVoteCount: { gte: 10_000 },
        mediaType:     'movie',
      },
      orderBy: [{ tmdbRating: 'desc' }, { tmdbVoteCount: 'desc' }, { tmdbId: 'asc' }],
      take:    20,
      select:  { title: true, posterPath: true, tmdbRating: true, year: true },
    }),
    // Top TV series for the Movies/Series toggle. Vote-count floor of 1K
    // mirrors `ALL_TIME_RATING_VOTE_FLOOR_TV` in `lib/ranking-service.ts` so
    // the home preview shows the same shelf the /top-movies page surfaces
    // under Series → All-Time.
    prisma.mediaItem.findMany({
      where:   {
        posterPath:    { not: null },
        tmdbRating:    { not: null },
        tmdbVoteCount: { gte: 1_000 },
        mediaType:     'tv',
      },
      orderBy: [{ tmdbRating: 'desc' }, { tmdbVoteCount: 'desc' }, { tmdbId: 'asc' }],
      take:    5,
      select:  { title: true, posterPath: true, tmdbRating: true, year: true },
    }),
    prisma.mediaItem.findMany({
      where:   {
        tmdbId:     { in: CAMERON_TMDB_IDS },
        mediaType:  'movie',
        posterPath: { not: null },
      },
      select:  { tmdbId: true, title: true, posterPath: true, tmdbRating: true, year: true },
    }),
  ]);

  // Re-order Cameron's films to match CAMERON_TMDB_IDS; index-based status
  // badging in TalentPreview depends on a stable order.
  const cameronOrdered = CAMERON_TMDB_IDS
    .map((id) => cameronFilms.find((f) => f.tmdbId === id))
    .filter((f): f is NonNullable<typeof f> => f != null);

  return { topByRevenue, topByRating, topSeries, cameronOrdered };
}

/** Error class, code and one short line of its message. Never a connection string. */
function describeError(err: unknown): string {
  const e = (err ?? {}) as { name?: string; code?: string; errorCode?: string; message?: string };
  const lines = String(e.message ?? err)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^Invalid `prisma\./.test(l));
  const line = (lines[0] ?? '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
    .slice(0, 160);
  return [e.name, e.errorCode ?? e.code, line].filter(Boolean).join(' | ');
}

const whatIsShown = () => (lastComplete ? 'showing the last complete result' : '"How it works" is hidden');

async function refresh(): Promise<HomePreview | null> {
  try {
    const data = await loadFromCatalogue();
    const now = Date.now();
    if (failedAttempts > 0) {
      console.info(`[home-preview] the catalogue is reachable again after ${failedAttempts} failed attempt(s)`);
      failedAttempts = 0;
    }
    const missing = emptyLists(data);
    if (missing.length > 0) {
      // Reachable, but not enough to draw the block. Not an error; keep what
      // we have and look again soon. Said once, not every 30 seconds.
      retryNotBefore = now + HOME_PREVIEW_RETRY_MS;
      if (!incompleteReported) {
        incompleteReported = true;
        console.warn(
          `[home-preview] the catalogue has nothing for: ${missing.join(', ')} - ${whatIsShown()}; ` +
          `checking again every ${HOME_PREVIEW_RETRY_MS / 1000}s`,
        );
      }
      return lastComplete?.data ?? null;
    }
    if (incompleteReported) {
      incompleteReported = false;
      console.info('[home-preview] the catalogue preview is complete again');
    }
    lastComplete = { data, freshUntil: now + HOME_PREVIEW_FRESH_MS };
    retryNotBefore = 0;
    return data;
  } catch (err) {
    failedAttempts += 1;
    retryNotBefore = Date.now() + HOME_PREVIEW_RETRY_MS;
    console.error(
      `[home-preview] could not load the catalogue preview (attempt ${failedAttempts}; ` +
      `${whatIsShown()}; next try in ${HOME_PREVIEW_RETRY_MS / 1000}s): ${describeError(err)}`,
    );
    return lastComplete?.data ?? null;
  }
}

/**
 * The four lists behind "How it works", or `null` when there is no complete
 * set to show. Never throws.
 */
export async function getHomePreview(): Promise<HomePreview | null> {
  const now = Date.now();
  if (lastComplete && now < lastComplete.freshUntil) return lastComplete.data;
  if (now < retryNotBefore) return lastComplete?.data ?? null;
  if (!inFlight) {
    inFlight = refresh().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

/** Test helper: forget everything this module remembers. */
export function resetHomePreviewForTests(): void {
  lastComplete = null;
  retryNotBefore = 0;
  failedAttempts = 0;
  incompleteReported = false;
  inFlight = null;
}
