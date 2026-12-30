'use client';

import type { TLibraryStatus } from '@/types/library-status';
import type { PersonResponse, RoleFilter, SortMode } from '@/components/people/people-types';
import { InformationTab } from '@/components/people/information-tab';
import { FilmographyTab } from '@/components/people/filmography-tab';

export function PersonDetailsPanel({
  data,
  tab,
  onTabChange,
  roleFilter,
  onRoleFilterChange,
  sortMode,
  onSortModeChange,
  onPreview,
}: {
  data: PersonResponse;
  tab: 'info' | 'filmo';
  onTabChange: (tab: 'info' | 'filmo') => void;
  roleFilter: RoleFilter;
  onRoleFilterChange: (next: RoleFilter) => void;
  sortMode: SortMode;
  onSortModeChange: (next: SortMode) => void;
  // 3rd arg is the server-DTO FALLBACK status; the push handler in
  // PeopleExplorer resolves it against the MediaStatusStore.
  onPreview: (tmdbId: number, mediaType: string, fallback: TLibraryStatus) => void;
}) {
  const { person, credits } = data;
  // `tab`, `roleFilter`, `sortMode` are owned by PeopleExplorer so they
  // survive sessionStorage hydration after a route change. FilmoCard reads
  // library status from MediaStatusStore itself.

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="shrink-0 px-6 pt-6">
        <h2 className="text-2xl font-bold text-gray-900 dark:text-white">
          {person.name}
        </h2>
        {person.originalName && person.originalName !== person.name && (
          <p className="text-sm text-zinc-600 dark:text-zinc-400 mt-0.5">
            {person.originalName}
          </p>
        )}
        {data.incomplete && (
          <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400 mt-2">
            TMDb is unavailable right now, so some details and works may be missing.
          </p>
        )}
        <nav className="mt-5 flex gap-1 border-b border-gray-200 dark:border-zinc-800">
          <TabButton active={tab === 'info'} onClick={() => onTabChange('info')}>
            Information
          </TabButton>
          <TabButton active={tab === 'filmo'} onClick={() => onTabChange('filmo')}>
            Filmography
          </TabButton>
        </nav>
      </div>

      {/* Each tab manages its own scroll. InformationTab scrolls its whole
          body; FilmographyTab keeps its filters and sort fixed and only
          scrolls the cards list. */}
      <div className="flex-1 min-h-0">
        {tab === 'info' ? (
          <InformationTab
            person={person}
            cast={credits.cast}
            crew={credits.crew}
            onPreview={onPreview}
          />
        ) : (
          <FilmographyTab
            credits={credits}
            roleFilter={roleFilter}
            onRoleFilterChange={onRoleFilterChange}
            sortMode={sortMode}
            onSortModeChange={onSortModeChange}
            onPreview={onPreview}
          />
        )}
      </div>
    </div>
  );
}

function TabButton({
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
      className={`px-4 py-2 -mb-px text-sm [@media(max-height:1080px)]:text-base font-semibold border-b-2 transition-colors ${
        active
          ? 'border-indigo-700 text-indigo-700 dark:border-amber-400 dark:text-amber-400'
          : 'border-transparent text-zinc-800 dark:text-zinc-200 hover:text-indigo-700 dark:hover:text-amber-400'
      }`}
    >
      {children}
    </button>
  );
}
