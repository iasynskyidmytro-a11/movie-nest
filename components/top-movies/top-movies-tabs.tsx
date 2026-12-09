'use client';

import { HelpCircle, Star, Trophy } from 'lucide-react';
import type { SortKey } from './top-movie-card';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';

export type TopMoviesTabsProps = {
  sort: SortKey;
  onChange: (sort: SortKey) => void;
  className?: string;
};

// Top Rated / Top Grossing switcher, used by /top-movies and by the DeepDive
// ranking content. The help icon answers a frequent question: why Top Rated
// lists are usually shorter than Top Grossing for the same year.
export function TopMoviesTabs({ sort, onChange, className = '' }: TopMoviesTabsProps) {
  return (
    <div className={`inline-flex items-center gap-2 ${className}`}>
      <div className="inline-flex rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-gray-100/60 dark:bg-zinc-800/40">
        <TabButton
          active={sort === 'rating'}
          onClick={() => onChange('rating')}
          icon={<Star className="w-4 h-4" />}
          label="Top Rated"
        />
        <TabButton
          active={sort === 'revenue'}
          onClick={() => onChange('revenue')}
          icon={<Trophy className="w-4 h-4" />}
          label="Top Grossing"
        />
      </div>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="How rankings are computed"
              className="text-gray-400 dark:text-zinc-500 hover:text-indigo-700 dark:hover:text-amber-400 transition-colors"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" className="max-w-xs leading-relaxed">
            <p>
              <span className="font-semibold">Top Rated</span> weighs each TMDB
              rating by its number of votes: a title rated highly by a few
              hundred people can&apos;t outrank one rated almost as highly by
              thousands. Titles below a minimum vote count are left out.
            </p>
            <p className="mt-1.5">
              <span className="font-semibold">Top Grossing</span> has no vote
              threshold, so it usually has more entries per year.
            </p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'inline-flex items-center gap-2 px-4 py-1.5 rounded-md text-sm font-semibold transition-colors ' +
        (active
          // Same active style as ModeToggle and SizeToggle on /top-movies.
          ? 'bg-indigo-700 text-white dark:bg-amber-400 dark:text-black shadow-md'
          : 'text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-200')
      }
    >
      {icon}
      {label}
    </button>
  );
}
