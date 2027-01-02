'use client';

import { useEffect, useRef, useState } from 'react';
import { readApiError } from '@/lib/api-error';
import type { MediaTypeKey } from '@/lib/media-item-service';
import type {
  TopMovieItem,
  SortKey,
} from './top-movie-card';

// Mode determines what selector accompanies the rankings:
//   - 'all-time' — no selector (works for both movie + tv)
//   - 'year'     — movies only; selector is `year` (from FIRST_MOVIE_YEAR on)
//   - 'decade'   — tv only;     selector is `decade` (decade-start year, e.g. 1980)
// Movie + decade and tv + year are invalid; the hook trusts the parent's
// media-type-aware controls to send only valid pairs.
export type ModeKey = 'year' | 'all-time' | 'decade';
// 10 - the poster grid; 30 or 100 - the whole top, as long as the rules let it be
// (lib/ranking-rules.ts).
export type SizeKey = 10 | 30 | 100;

export type TopMoviesResponse = {
  // Optional envelope fields — present only on per-bucket endpoints
  year?:   string;     // /api/movies/top-by-year
  decade?: number;     // /api/series/top-by-decade
  sort:    SortKey;
  items:   TopMovieItem[];
};

export type UseTopMoviesArgs = {
  mediaType: MediaTypeKey;
  mode:      ModeKey;
  year:      number | null;  // ignored when mode !== 'year'; null - the server opens the latest filled one
  decade:    number;     // ignored when mode !== 'decade'
  sort:      SortKey;
  size:      SizeKey;
};

// The `error` of a 401. The page shows a sentence and a way to sign in for it.
export const UNAUTHENTICATED = 'UNAUTHENTICATED';

export type UseTopMoviesResult = {
  items:     TopMovieItem[];
  /** The year of the list, when it is the top of one. */
  listYear:  number | null;
  loading:   boolean;
  error:     string | null;
  retry:     () => void;
};

// Fetch + in-memory cache for the four ranking endpoints. The cache key
// includes mediaType, so switching Movies <-> Series and back is instant;
// the cache lives as long as the component.
//
// Errors:
//   - 401 -> `error === UNAUTHENTICATED`.
//   - Any other refusal, such as the 404 from /series/top-by-decade (no
//     snapshot for the decade), carries the server's message.
//   - No message from the server, or no answer at all: a neutral sentence. The
//     technical reason goes to the console only.
export function useTopMovies(args: UseTopMoviesArgs): UseTopMoviesResult {
  const { mediaType, mode, year, decade, sort, size } = args;

  const [items, setItems] = useState<TopMovieItem[]>([]);
  const [listYear, setListYear] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumping reloadKey re-runs the fetch effect — used by retry().
  const [reloadKey, setReloadKey] = useState(0);

  const cacheRef = useRef<Map<string, TopMoviesResponse>>(new Map());

  useEffect(() => {
    function show(data: TopMoviesResponse) {
      setItems(data.items ?? []);
      setListYear(data.year == null ? null : Number(data.year));
    }

    const selector =
      mode === 'year'   ? String(year)
      : mode === 'decade' ? String(decade)
      : 'all';
    const cacheKey = `${mediaType}-${mode}-${selector}-${sort}-${size}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      show(cached);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    // Intentionally NOT clearing items here on first run — keep stale data
    // visible while a new fetch is in flight to avoid layout collapse.
    // Cleared only on terminal errors (catch below) so retry starts clean.

    const url = buildUrl({ mediaType, mode, year, decade, sort, size });
    let refusal: string | null = null;

    fetch(url)
      .then(async (res) => {
        if (!res.ok) {
          refusal = res.status === 401 ? UNAUTHENTICATED : await readApiError(res);
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json() as Promise<TopMoviesResponse>;
      })
      .then((data) => {
        if (cancelled) return;
        cacheRef.current.set(cacheKey, data);
        show(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        console.error('Top list failed:', err);
        setError(refusal ?? 'Please try again.');
        setItems([]);
        setListYear(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [mediaType, mode, year, decade, sort, size, reloadKey]);

  function retry() {
    setReloadKey((k) => k + 1);
  }

  // No status mirroring into the cache: per-card status comes from the
  // app-wide MediaStatusStore (useTopMovieStoreStatus). The cached DTOs'
  // status fields are only the per-card fallback.
  return { items, listYear, loading, error, retry };
}

// Branches on (mediaType, mode) to pick the right endpoint. Sort is included
// only on movie URLs — TV endpoints don't accept the `sort` query param
// (rating-only is implicit server-side).

function buildUrl(args: UseTopMoviesArgs): string {
  const { mediaType, mode, year, decade, sort, size } = args;

  if (mediaType === 'movie') {
    if (mode === 'year') {
      return `/api/movies/top-by-year?${year == null ? '' : `year=${year}&`}sort=${sort}&limit=${size}`;
    }
    // mode === 'all-time' (decade is invalid for movies; UI prevents this)
    return `/api/movies/top-all-time?sort=${sort}&limit=${size}`;
  }

  // mediaType === 'tv'
  if (mode === 'decade') {
    return `/api/series/top-by-decade?decade=${encodeURIComponent(String(decade))}&limit=${size}`;
  }
  // mode === 'all-time' (year is invalid for tv; UI prevents this)
  return `/api/series/top-all-time?limit=${size}`;
}
