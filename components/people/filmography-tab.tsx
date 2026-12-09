'use client';

import { useEffect } from 'react';
import { Film, Tv } from 'lucide-react';
import type { TLibraryStatus } from '@/types/library-status';
import type {
  FilmoRole,
  FilmoItem,
  RoleFilter,
  SortMode,
  PersonResponse,
} from '@/components/people/people-types';
import { compareByKnownFor } from '@/components/people/known-for';
import { FilmoCard } from '@/components/people/filmo-card';

const WRITER_JOBS = new Set(['Writer', 'Screenplay', 'Story', 'Teleplay']);

function isActorRole(r: FilmoRole): boolean {
  return typeof r.character === 'string' && r.character.length > 0;
}
function isDirectorRole(r: FilmoRole): boolean {
  return r.job === 'Director' || r.department === 'Directing';
}
function isWriterRole(r: FilmoRole): boolean {
  return (r.job != null && WRITER_JOBS.has(r.job)) || r.department === 'Writing';
}

function itemMatchesFilter(item: FilmoItem, filter: RoleFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'actor') return item.roles.some(isActorRole);
  if (filter === 'director') return item.roles.some(isDirectorRole);
  return item.roles.some(isWriterRole);
}

// Sort helpers all push missing values to the end so they don't muddle the
// top of the list. For numeric metrics, null < everything; for dates, missing
// strings sort last too.
function compareByDate(a: FilmoItem, b: FilmoItem, asc: boolean): number {
  const aHas = !!a.releaseDate;
  const bHas = !!b.releaseDate;
  if (!aHas && !bHas) return 0;
  if (!aHas) return 1;
  if (!bHas) return -1;
  return asc
    ? a.releaseDate!.localeCompare(b.releaseDate!)
    : b.releaseDate!.localeCompare(a.releaseDate!);
}

function compareByNumber(
  a: number | null,
  b: number | null
): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return b - a; // descending
}

function bySortMode(mode: SortMode) {
  return (a: FilmoItem, b: FilmoItem) => {
    if (mode === 'newest') return compareByDate(a, b, false);
    if (mode === 'oldest') return compareByDate(a, b, true);
    if (mode === 'knownFor') return compareByKnownFor(a, b);
    return compareByNumber(a.voteAverage, b.voteAverage);
  };
}

export function FilmographyTab({
  credits,
  roleFilter,
  onRoleFilterChange,
  sortMode,
  onSortModeChange,
  onPreview,
}: {
  credits: PersonResponse['credits'];
  roleFilter: RoleFilter;
  onRoleFilterChange: (next: RoleFilter) => void;
  sortMode: SortMode;
  onSortModeChange: (next: SortMode) => void;
  onPreview: (tmdbId: number, mediaType: string, fallback: TLibraryStatus) => void;
}) {
  // Merge cast + crew on the same (mediaType, tmdbId) so each title appears
  // exactly once, with all the person's roles attached.
  const itemMap = new Map<string, FilmoItem>();

  for (const c of credits.cast) {
    const key = `${c.mediaType}:${c.tmdbId}`;
    const role: FilmoRole = {
      character: c.character,
      job: null,
      department: null,
    };
    const existing = itemMap.get(key);
    if (existing) {
      existing.roles.push(role);
    } else {
      itemMap.set(key, {
        key,
        tmdbId: c.tmdbId,
        mediaType: c.mediaType,
        title: c.title,
        posterPath: c.posterPath,
        releaseDate: c.releaseDate,
        voteAverage: c.voteAverage,
        voteCount: c.voteCount,
        episodeCount: c.episodeCount ?? null,
        numberOfEpisodes: c.numberOfEpisodes ?? null,
        roles: [role],
        libraryStatus: c.libraryStatus,
      });
    }
  }
  for (const c of credits.crew) {
    const key = `${c.mediaType}:${c.tmdbId}`;
    const role: FilmoRole = {
      character: null,
      job: c.job,
      department: c.department,
    };
    const existing = itemMap.get(key);
    if (existing) {
      existing.roles.push(role);
    } else {
      itemMap.set(key, {
        key,
        tmdbId: c.tmdbId,
        mediaType: c.mediaType,
        title: c.title,
        posterPath: c.posterPath,
        releaseDate: c.releaseDate,
        voteAverage: c.voteAverage,
        voteCount: c.voteCount,
        episodeCount: c.episodeCount ?? null,
        numberOfEpisodes: c.numberOfEpisodes ?? null,
        roles: [role],
        libraryStatus: c.libraryStatus,
      });
    }
  }

  // Sort newest first; missing releaseDate falls to the bottom of its group.
  function byDateDesc(a: FilmoItem, b: FilmoItem): number {
    if (a.releaseDate && !b.releaseDate) return -1;
    if (!a.releaseDate && b.releaseDate) return 1;
    if (!a.releaseDate || !b.releaseDate) return 0;
    return b.releaseDate.localeCompare(a.releaseDate);
  }

  const all = Array.from(itemMap.values());
  const movies = all.filter((i) => i.mediaType === 'movie').sort(byDateDesc);
  const series = all.filter((i) => i.mediaType === 'tv').sort(byDateDesc);

  if (movies.length === 0 && series.length === 0) {
    return (
      <div className="h-full px-6 pt-5">
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          No filmography available.
        </p>
      </div>
    );
  }

  return (
    <FilmographyView
      movies={movies}
      series={series}
      roleFilter={roleFilter}
      onRoleFilterChange={onRoleFilterChange}
      sortMode={sortMode}
      onSortModeChange={onSortModeChange}
      onPreview={onPreview}
    />
  );
}

function FilmographyView({
  movies,
  series,
  roleFilter,
  onRoleFilterChange,
  sortMode,
  onSortModeChange,
  onPreview,
}: {
  movies: FilmoItem[];
  series: FilmoItem[];
  roleFilter: RoleFilter;
  onRoleFilterChange: (next: RoleFilter) => void;
  sortMode: SortMode;
  onSortModeChange: (next: SortMode) => void;
  onPreview: (tmdbId: number, mediaType: string, fallback: TLibraryStatus) => void;
}) {
  // `roleFilter` and `sortMode` are owned by PeopleExplorer — see the
  // sessionStorage block in that component for why they live up there.

  // Counts span Movies + Series so the labels reflect the full filmography
  // regardless of grouping below.
  const allItems = [...movies, ...series];
  const allCount = allItems.length;
  const actorCount = allItems.filter((i) => i.roles.some(isActorRole)).length;
  const directorCount = allItems.filter((i) => i.roles.some(isDirectorRole)).length;
  const writerCount = allItems.filter((i) => i.roles.some(isWriterRole)).length;

  // Fallback: if the active role filter ends up with zero matches (e.g., the
  // person changed via in-place data refresh and lost all writer credits, or
  // a sessionStorage-restored 'writer' filter doesn't apply to the newly
  // selected director), snap back to 'all'.
  useEffect(() => {
    if (roleFilter === 'actor' && actorCount === 0) onRoleFilterChange('all');
    else if (roleFilter === 'director' && directorCount === 0) onRoleFilterChange('all');
    else if (roleFilter === 'writer' && writerCount === 0) onRoleFilterChange('all');
  }, [roleFilter, onRoleFilterChange, actorCount, directorCount, writerCount]);

  // Pipeline: role-filter → sort each group independently. Sort runs after
  // filter so the active role's items keep a stable order regardless of how
  // many roles existed before filtering.
  const sorter = bySortMode(sortMode);
  const filteredMovies = movies
    .filter((i) => itemMatchesFilter(i, roleFilter))
    .sort(sorter);
  const filteredSeries = series
    .filter((i) => itemMatchesFilter(i, roleFilter))
    .sort(sorter);
  const totalShown = filteredMovies.length + filteredSeries.length;

  const emptyText =
    roleFilter === 'actor'
      ? 'No acting credits for this person.'
      : roleFilter === 'director'
        ? 'No directing credits for this person.'
        : roleFilter === 'writer'
          ? 'No writing credits for this person.'
          : 'No filmography available.';

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Fixed header — role filters on the left, sort options on the right.
          `items-center` + matching pb-2 on the sort row keeps both clusters
          vertically centered against the header's underline. */}
      <header className="shrink-0 px-6 pt-5 pb-3 border-b border-gray-200 dark:border-zinc-800 flex items-center justify-between gap-4 flex-wrap">
        <nav className="flex gap-4 flex-wrap">
          <SubTabButton
            active={roleFilter === 'all'}
            onClick={() => onRoleFilterChange('all')}
          >
            All ({allCount})
          </SubTabButton>
          {actorCount > 0 && (
            <SubTabButton
              active={roleFilter === 'actor'}
              onClick={() => onRoleFilterChange('actor')}
            >
              Actor ({actorCount})
            </SubTabButton>
          )}
          {directorCount > 0 && (
            <SubTabButton
              active={roleFilter === 'director'}
              onClick={() => onRoleFilterChange('director')}
            >
              Director ({directorCount})
            </SubTabButton>
          )}
          {writerCount > 0 && (
            <SubTabButton
              active={roleFilter === 'writer'}
              onClick={() => onRoleFilterChange('writer')}
            >
              Writer ({writerCount})
            </SubTabButton>
          )}
        </nav>
        <div className="self-center pb-2 flex items-center gap-2 text-xs flex-wrap">
          <span className="text-zinc-500 dark:text-zinc-400 uppercase tracking-wider font-semibold">
            Sort:
          </span>
          <SortPill active={sortMode === 'newest'} onClick={() => onSortModeChange('newest')}>
            Newest
          </SortPill>
          <SortPill active={sortMode === 'oldest'} onClick={() => onSortModeChange('oldest')}>
            Oldest
          </SortPill>
          <SortPill active={sortMode === 'rating'} onClick={() => onSortModeChange('rating')}>
            Rating
          </SortPill>
          <SortPill active={sortMode === 'knownFor'} onClick={() => onSortModeChange('knownFor')}>
            Known For
          </SortPill>
        </div>
      </header>

      {/* Scrollable cards region. Both Movies and Series sections render
          together; the role filter narrows the items inside each section. */}
      <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-6 space-y-6 [scrollbar-gutter:stable]">
        {totalShown === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">{emptyText}</p>
        ) : (
          <>
            {filteredMovies.length > 0 && (
              <section>
                <h4 className="flex items-center gap-2 text-sm [@media(max-height:1080px)]:text-base font-bold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mb-3 pb-2 border-b border-indigo-200 dark:border-amber-400/30">
                  <Film className="w-4 h-4" />
                  Movies ({filteredMovies.length})
                </h4>
                <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 [@media(min-width:1800px)_and_(min-height:1081px)]:grid-cols-7 gap-3">
                  {filteredMovies.map((item) => (
                    <FilmoCard
                      key={item.key}
                      item={item}
                      onPreview={onPreview}
                    />
                  ))}
                </ul>
              </section>
            )}
            {filteredSeries.length > 0 && (
              <section>
                <h4 className="flex items-center gap-2 text-sm [@media(max-height:1080px)]:text-base font-bold uppercase tracking-wider text-indigo-700 dark:text-amber-400 mb-3 pb-2 border-b border-indigo-200 dark:border-amber-400/30">
                  <Tv className="w-4 h-4" />
                  Series ({filteredSeries.length})
                </h4>
                <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 [@media(min-width:1800px)_and_(min-height:1081px)]:grid-cols-7 gap-3">
                  {filteredSeries.map((item) => (
                    <FilmoCard
                      key={item.key}
                      item={item}
                      onPreview={onPreview}
                    />
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function SubTabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-selected={active}
      role="tab"
      className={`text-xs font-semibold uppercase tracking-wider pb-2 -mb-px border-b-2 transition-colors ${
        active
          ? 'border-indigo-700 text-indigo-700 dark:border-amber-400 dark:text-amber-400'
          : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-white'
      }`}
    >
      {children}
    </button>
  );
}

function SortPill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`px-2 py-0.5 rounded-full text-xs transition-colors ${
        active
          ? 'bg-indigo-700 text-white dark:bg-amber-400 dark:text-black'
          : 'text-zinc-500 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-white'
      }`}
    >
      {children}
    </button>
  );
}
