'use client';

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Container } from '@/components/ui/container';
import { Input } from '@/components/ui/input';
import { Loader2, AlertCircle, Cloud } from 'lucide-react';
import { useDeepDive } from '@/contexts/deep-dive-context';
import { useMediaStatusStore } from '@/contexts/media-status-context';
// Type-only import — no runtime dependency on the server-side helper.
import type { TopPerson, Role as LeaderboardRole } from '@/lib/people-leaderboard';
import { buildPosterUrl } from '@/lib/tmdb';
import type {
  SearchResult,
  SearchSource,
  PersonResponse,
  RoleFilter,
  SortMode,
} from '@/components/people/people-types';
import { PersonDetailsPanel } from '@/components/people/person-details-panel';

export function PeopleExplorer() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searchSource, setSearchSource] = useState<SearchSource | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [details, setDetails] = useState<PersonResponse | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  // Deeplinks (MediaDetails' cast/director links): /people?personId=12345
  // selects that person, /people?query=Foo prefills the search. The details
  // effect below fetches GET /api/people/[id], which imports on a miss.
  const searchParams = useSearchParams();
  const personIdParam = searchParams?.get('personId') ?? null;
  const queryParam    = searchParams?.get('query')    ?? null;
  // `tab` URL param: 'info' | 'filmography', passed to PersonDetailsPanel so
  // MediaDetails' people links land on the Information tab. Anything else
  // (or no param) keeps the panel's default.
  const tabParam      = searchParams?.get('tab')      ?? null;
  const initialTab: 'info' | 'filmo' | null =
    tabParam === 'info' ? 'info'
    : tabParam === 'filmography' || tabParam === 'filmo' ? 'filmo'
    : null;

  useEffect(() => {
    if (personIdParam) {
      const id = parseInt(personIdParam, 10);
      if (!Number.isNaN(id) && id > 0) setSelectedId(id);
    } else if (queryParam) {
      setQuery(queryParam);
    }
    // Re-run on URL param change so successive clicks from MediaDetails
    // (different people, same /people page) all resolve correctly.
  }, [personIdParam, queryParam]);

  const [importingId, setImportingId] = useState<number | null>(null);
  const [importedIds, setImportedIds] = useState<Set<number>>(new Set());
  const [importError, setImportError] = useState<string | null>(null);

  // ─── Top People leaderboard ────────────────────────────────────────────────
  // With an empty search the left panel shows a leaderboard of Top
  // Directors / Top Actors (/api/people/top, see lib/people-leaderboard.ts).
  const TOP_PEOPLE_LIMIT = 20;
  const [leaderboardRole, setLeaderboardRole] = useState<LeaderboardRole>('director');
  const [topPeople, setTopPeople] = useState<TopPerson[]>([]);
  const [topPeopleLoading, setTopPeopleLoading] = useState(false);
  const [topPeopleError, setTopPeopleError] = useState<string | null>(null);
  // Mode flag derived from query — drives whether the toggle / leaderboard
  // are visible and whether the auto-select effect runs.
  const isSearchMode = query.trim().length > 0;

  // Tab + Filmography sub-state live here, not in PersonDetailsPanel /
  // FilmographyView, so sessionStorage (below) can keep them across a route
  // change (to /nest and back), which unmounts everything.
  const [filmoTab, setFilmoTab] = useState<'info' | 'filmo'>(initialTab ?? 'info');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('newest');

  // ─── sessionStorage persistence ────────────────────────────────────────────
  // Keeps the last-viewed person + filters across navigation (/people →
  // /nest → back): one read on mount, one small write per change. No extra
  // fetches: the restored selectedId fires the same GET /api/people/[id] a
  // click would. URL deeplink params (`personId`/`query`/`tab`) win - see the
  // URL-param effect above and the auto-select skip below.
  const STORAGE_KEY = 'people-explorer:state';
  const [hasHydrated, setHasHydrated] = useState(false);
  // Tracks the selectedId restored from sessionStorage so the leaderboard
  // auto-select effect doesn't immediately overwrite it when the restored
  // person is outside the current top-20. Cleared on manual role switch
  // (where re-picking topPeople[0] is the desired behavior).
  const restoredSelectionRef = useRef<number | null>(null);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as {
          query?: string;
          leaderboardRole?: LeaderboardRole;
          selectedId?: number | null;
          filmoTab?: 'info' | 'filmo';
          roleFilter?: RoleFilter;
          sortMode?: SortMode;
        };
        // URL params win over sessionStorage. queryParam pre-fills the search
        // box (handled in the URL-param effect above); personIdParam pre-selects
        // the person. When either is present, skip restoring the conflicting
        // saved value to avoid a visible flicker between restore → URL override.
        if (typeof saved.query === 'string' && !queryParam && !personIdParam) {
          setQuery(saved.query);
        }
        if ((saved.leaderboardRole === 'director' || saved.leaderboardRole === 'actor')) {
          setLeaderboardRole(saved.leaderboardRole);
        }
        if (typeof saved.selectedId === 'number' && saved.selectedId > 0 && !personIdParam) {
          setSelectedId(saved.selectedId);
          restoredSelectionRef.current = saved.selectedId;
        }
        if ((saved.filmoTab === 'info' || saved.filmoTab === 'filmo') && initialTab == null) {
          setFilmoTab(saved.filmoTab);
        }
        const validRoles: RoleFilter[] = ['all', 'actor', 'director', 'writer'];
        if (saved.roleFilter && validRoles.includes(saved.roleFilter)) {
          setRoleFilter(saved.roleFilter);
        }
        const validSorts: SortMode[] = ['newest', 'oldest', 'rating', 'knownFor'];
        if (saved.sortMode && validSorts.includes(saved.sortMode)) {
          setSortMode(saved.sortMode);
        }
      }
    } catch {
      // ignore parse / quota / disabled-storage
    }
    setHasHydrated(true);
    // Run once on mount. URL params (queryParam / personIdParam / initialTab)
    // are captured for the conflict guards above; later URL changes are
    // handled by the URL-param effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hasHydrated) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        query, leaderboardRole, selectedId, filmoTab, roleFilter, sortMode,
      }));
    } catch {
      // ignore quota / disabled-storage
    }
  }, [hasHydrated, query, leaderboardRole, selectedId, filmoTab, roleFilter, sortMode]);

  // Library status comes from the app-level MediaStatusStore: FilmoCard
  // subscribes per card (`useMediaStatus`), and the store is keyed by
  // composite identity, not by the current person, so status survives tab
  // AND person switches (an add in DeepDive while on Information shows on
  // Filmography too).
  const mediaStatusStore = useMediaStatusStore();

  // Filmography card clicks push the title onto the DeepDive stack; adds made
  // there reach FilmoCard through MediaStatusStore.
  //
  // `clear` and `push` are `useCallback`s with empty deps in DeepDiveProvider,
  // so they are stable and safe to list in effect deps.
  const { clear: clearDeepDive, push: pushDeepDive } = useDeepDive();

  // Clear the deep-dive stack whenever the URL navigates to a person: a cast /
  // director link (`/people?personId=…`) clicked INSIDE the deep-dive modal
  // would otherwise leave it hanging over the new person's page.
  useEffect(() => {
    clearDeepDive();
  }, [personIdParam, clearDeepDive]);

  // Debounced hybrid search
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearchSource(null);
      setSearched(false);
      setSearchError(null);
      setSearching(false);
      return;
    }

    // The next query does not stop a request already sent. Its answer can come
    // after a newer one, or after the box was emptied, and is dropped then.
    let cancelled = false;
    const search = async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const res = await fetch('/api/people/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: trimmed }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: { source: SearchSource; results: SearchResult[] } =
          await res.json();
        if (cancelled) return;
        setResults(data.results ?? []);
        setSearchSource(data.source);
        setSearched(true);
      } catch (err) {
        if (cancelled) return;
        console.error(err);
        setSearchError('Search failed. Try again.');
        setResults([]);
        setSearchSource(null);
        setSearched(true);
      } finally {
        if (!cancelled) setSearching(false);
      }
    };
    debounceRef.current = setTimeout(() => void search(), 300);

    return () => {
      cancelled = true;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query]);

  // ─── Leaderboard data fetch ────────────────────────────────────────────────
  // Fetch top people once per role. The endpoint itself caches in-memory
  // for 1 hour, so refetching on role-switch is cheap. We don't refetch
  // when the search input toggles — leaderboard is role-keyed only.
  useEffect(() => {
    let cancelled = false;
    setTopPeopleLoading(true);
    setTopPeopleError(null);

    void (async () => {
      try {
        const res = await fetch(
          `/api/people/top?role=${leaderboardRole}&limit=${TOP_PEOPLE_LIMIT}`,
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: { role: LeaderboardRole; results: TopPerson[] } =
          await res.json();
        if (cancelled) return;
        setTopPeople(data.results ?? []);
      } catch (err) {
        if (cancelled) return;
        console.error('[people-top] fetch failed:', err);
        setTopPeopleError('Failed to load top people.');
        setTopPeople([]);
      } finally {
        if (!cancelled) setTopPeopleLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [leaderboardRole]);

  // ─── Leaderboard auto-select ───────────────────────────────────────────────
  // Picks the leaderboard's first person when the user enters / restores
  // leaderboard mode, the role toggle changes the list, or the selection is
  // not in the list. Skipped in search mode (the user picks from results)
  // and for a URL ?personId=X deeplink: that person loads regardless of
  // leaderboard membership, and an explicit URL intent must win.
  useEffect(() => {
    if (isSearchMode) return;
    if (topPeople.length === 0) return;

    // A valid URL personId makes the URL-param effect the SOLE handler of
    // setSelectedId. Do not also require `selectedId === deepLinkedId`: in
    // the same render both effects see the pre-update closure, so that check
    // fails and topPeople[0] wins the batched setState race, dragging the
    // user back to it on every cross-person nav from a preview modal.
    if (personIdParam != null) {
      const deepLinkedId = parseInt(personIdParam, 10);
      if (!Number.isNaN(deepLinkedId) && deepLinkedId > 0) return;
    }

    // Keep a sessionStorage-restored selection even outside the top-20: the
    // user left the page on this person. handleSwitchRole clears it, so an
    // explicit role switch still auto-selects.
    if (
      restoredSelectionRef.current != null &&
      selectedId === restoredSelectionRef.current
    ) {
      return;
    }

    const currentInList =
      selectedId != null && topPeople.some((p) => p.tmdbPersonId === selectedId);
    if (currentInList) return;

    setSelectedId(topPeople[0].tmdbPersonId);
  }, [topPeople, isSearchMode, selectedId, personIdParam]);

  // Keeps the current selection, so the right panel shows the previous person
  // until the new list arrives (clearing it would flash an empty state); the
  // auto-select effect then moves it if that person is not in the new list.
  function handleSwitchRole(role: LeaderboardRole) {
    if (role === leaderboardRole) return;
    // The user is asking for a different leaderboard; the restored-selection
    // protection above must lift so the auto-select can pick top-1 of the
    // new role list.
    restoredSelectionRef.current = null;
    setLeaderboardRole(role);
  }

  // Load details when selection changes; bumpedAt forces a refetch after import.
  const [bumpedAt, setBumpedAt] = useState(0);
  useEffect(() => {
    if (selectedId == null) {
      setDetails(null);
      return;
    }
    let cancelled = false;
    setLoadingDetails(true);
    setDetailsError(null);
    // `details` is kept while the new person loads (stale-while-revalidate),
    // so there is no spinner flash; the spinner shows only on first load.

    void (async () => {
      try {
        const res = await fetch(`/api/people/${selectedId}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: PersonResponse = await res.json();
        if (!cancelled) setDetails(data);
      } catch (err) {
        console.error(err);
        if (!cancelled) setDetailsError('Failed to load person details.');
      } finally {
        if (!cancelled) setLoadingDetails(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedId, bumpedAt]);

  // A result row click: DB rows just select; TMDB rows import silently first
  // (no "Import" button). POST /api/people/import is an idempotent upsert, and
  // `importedIds` prevents re-imports within a session even while
  // `searchSource` is still 'tmdb' for the same query.
  async function handleSelect(p: SearchResult) {
    if (importingId != null) return; // single-flight gate
    // Leaderboard people are always DB-sourced (they came out of
    // PersonCredit). Only search-mode TMDB results need an import-on-click.
    const needsImport =
      isSearchMode &&
      searchSource === 'tmdb' &&
      !importedIds.has(p.tmdbPersonId);

    if (!needsImport) {
      setSelectedId(p.tmdbPersonId);
      return;
    }

    setImportingId(p.tmdbPersonId);
    setImportError(null);
    try {
      const res = await fetch('/api/people/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmdbPersonId: p.tmdbPersonId }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error ?? `HTTP ${res.status}`);
      }
      setImportedIds((prev) => {
        const next = new Set(prev);
        next.add(p.tmdbPersonId);
        return next;
      });
      // Open the profile — GET /api/people/[id] now hits the DB cache and
      // the right pane renders with `source: 'db'`.
      if (selectedId === p.tmdbPersonId) {
        setBumpedAt(Date.now());
      } else {
        setSelectedId(p.tmdbPersonId);
      }
    } catch (err) {
      console.error(err);
      setImportError(
        err instanceof Error ? err.message : 'Failed to import person.'
      );
    } finally {
      setImportingId(null);
    }
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <Container className="px-4 sm:px-6 lg:px-8 pt-4 pb-6 flex flex-col flex-1 min-h-0">
        <div className="grid grid-cols-1 md:grid-cols-[20rem_1fr] gap-6 flex-1 min-h-0">
          <aside className="flex flex-col min-h-0 rounded-xl border border-gray-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-sm p-4">
            <Input
              placeholder="Search actors, directors, writers…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search people"
            />
            {searched && searchSource === 'tmdb' && results.length > 0 && (
              <div className="mt-2 flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                <Cloud className="w-3 h-3" /> From TMDB
              </div>
            )}
            {!isSearchMode && (
              <div className="mt-3 inline-flex rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-gray-100/60 dark:bg-zinc-800/40">
                <button
                  type="button"
                  onClick={() => handleSwitchRole('director')}
                  className={
                    'flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ' +
                    (leaderboardRole === 'director'
                      ? 'bg-white dark:bg-zinc-900 text-indigo-700 dark:text-amber-400 shadow-sm'
                      : 'text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-200')
                  }
                >
                  Top 20 Directors
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchRole('actor')}
                  className={
                    'flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ' +
                    (leaderboardRole === 'actor'
                      ? 'bg-white dark:bg-zinc-900 text-indigo-700 dark:text-amber-400 shadow-sm'
                      : 'text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-200')
                  }
                >
                  Top 20 Actors
                </button>
              </div>
            )}
            <div className="mt-4 flex-1 overflow-y-auto">
              {/* Search mode messages */}
              {isSearchMode && searching && (
                <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 py-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Searching…
                </div>
              )}
              {isSearchMode && searchError && !searching && (
                <div className="flex items-start gap-2 text-sm text-red-600 dark:text-red-400 py-2">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{searchError}</span>
                </div>
              )}
              {isSearchMode && !searching && !searchError && searched && results.length === 0 && query.trim().length >= 2 && (
                <p className="text-sm text-zinc-500 dark:text-zinc-400 py-2">
                  No people found for &ldquo;{query}&rdquo;.
                </p>
              )}
              {/* Leaderboard mode messages */}
              {!isSearchMode && topPeopleLoading && topPeople.length === 0 && (
                <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 py-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Loading top {leaderboardRole === 'director' ? 'directors' : 'actors'}…
                </div>
              )}
              {!isSearchMode && topPeopleError && !topPeopleLoading && (
                <div className="flex items-start gap-2 text-sm text-red-600 dark:text-red-400 py-2">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{topPeopleError}</span>
                </div>
              )}
              {/* Shared error state */}
              {importError && (
                <div className="flex items-start gap-2 text-sm text-red-600 dark:text-red-400 py-2">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}
              <ul className="flex flex-col gap-1">
                {(isSearchMode
                  ? results
                  : topPeople.map((tp) => ({
                      id: tp.id,
                      tmdbPersonId: tp.tmdbPersonId,
                      name: tp.name,
                      profilePath: tp.profilePath,
                      knownForDept: tp.knownForDept,
                    } satisfies SearchResult))
                ).map((p) => {
                  const active = p.tmdbPersonId === selectedId;
                  const isImporting = importingId === p.tmdbPersonId;
                  // Disable only the row that's currently importing — other rows
                  // get gated by the single-flight check inside handleSelect.
                  return (
                    <li key={p.tmdbPersonId}>
                      <button
                        type="button"
                        onClick={() => void handleSelect(p)}
                        disabled={isImporting}
                        aria-busy={isImporting}
                        className={`w-full text-left flex items-center gap-3 p-2 rounded-lg transition-colors disabled:cursor-wait ${
                          active
                            ? 'bg-indigo-100 dark:bg-amber-400/10'
                            : 'hover:bg-gray-100 dark:hover:bg-zinc-800/60'
                        }`}
                      >
                        <div className="w-12 h-12 rounded-full overflow-hidden bg-gray-200 dark:bg-zinc-800 shrink-0">
                          {p.profilePath ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={buildPosterUrl(p.profilePath, 'w185')}
                              alt={p.name}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-zinc-500">
                              {p.name.charAt(0)}
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                            {p.name}
                          </p>
                          {isImporting ? (
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                              Loading profile…
                            </p>
                          ) : p.knownForDept ? (
                            <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                              {p.knownForDept}
                            </p>
                          ) : null}
                        </div>
                        {isImporting && (
                          <Loader2 className="w-4 h-4 animate-spin text-zinc-500 dark:text-zinc-400 shrink-0" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </aside>

          <section className="flex flex-col min-h-0 rounded-xl border border-gray-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-sm overflow-hidden">
            {selectedId == null && !details && (
              <div className="flex-1 flex items-center justify-center p-8 text-sm text-zinc-500 dark:text-zinc-400">
                Select a person from the list to see details.
              </div>
            )}
            {/* First-load spinner: only when there are no stale data to keep
                visible. On subsequent selection changes we keep the previous
                person rendered (stale-while-revalidate) — see fetch effect. */}
            {selectedId != null && loadingDetails && !details && !detailsError && (
              <div className="flex-1 flex items-center justify-center p-8">
                <Loader2 className="w-6 h-6 animate-spin text-zinc-500" />
              </div>
            )}
            {selectedId != null && detailsError && !loadingDetails && (
              <div className="flex-1 flex items-center justify-center p-8 text-sm text-red-600 dark:text-red-400 gap-2">
                <AlertCircle className="w-5 h-5" />
                {detailsError}
              </div>
            )}
            {details && !detailsError && (
              <PersonDetailsPanel
                data={details}
                tab={filmoTab}
                onTabChange={setFilmoTab}
                roleFilter={roleFilter}
                onRoleFilterChange={setRoleFilter}
                sortMode={sortMode}
                onSortModeChange={setSortMode}
                onPreview={(tmdbId, mediaType, fallback) => {
                  // mediaType is `string` from the credit shape — narrow
                  // before push so the deep-dive entry's `'movie' | 'tv'`
                  // discriminator holds.
                  if (mediaType !== 'movie' && mediaType !== 'tv') return;
                  // initialStatus is the EFFECTIVE status: the store's
                  // value if a client mutation set this composite key,
                  // else the server-DTO fallback, so DeepDive opens with
                  // the right badge after a mutation elsewhere.
                  const initialStatus =
                    mediaStatusStore.getStatus(mediaType, tmdbId) ?? fallback;
                  pushDeepDive({ kind: 'movie', id: tmdbId, mediaType, initialStatus });
                }}
              />
            )}
          </section>
        </div>
      </Container>
    </div>
  );
}
