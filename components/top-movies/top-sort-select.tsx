'use client';

import { HelpCircle, Percent, Star, TrendingUp, Trophy, Users, type LucideIcon } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type { MediaTypeKey } from '@/lib/media-item-service';
import { isSortOf } from '@/lib/ranking-rules';
import type { SortKey } from './top-movie-card';

const NO_STUDIO_PROFIT =
  'This is not the profit of the studio: marketing and the share of the cinemas are not counted. ' +
  'Films without a known budget and revenue, with a tiny budget or with few votes are left out.';

// `by`: beside the name in the list. `rule`: the hint beside the closed control.
const KINDS: Record<SortKey, { label: string; icon: LucideIcon; by: string; rule: string }> = {
  rating: {
    label: 'Top Rated',
    icon:  Star,
    by:    'TMDB rating',
    rule:  'Goes by the TMDB rating; at the same rating, more votes come first. Titles below a minimum vote count are left out, so a list may be shorter.',
  },
  votes: {
    label: 'Most Voted',
    icon:  Users,
    by:    'Number of votes',
    rule:  'Goes by the number of votes on TMDB, whatever the rating is.',
  },
  revenue: {
    label: 'Top Grossing',
    icon:  Trophy,
    by:    'Worldwide revenue',
    rule:  'Goes by box office revenue and has no vote threshold.',
  },
  profit: {
    label: 'Top Profit',
    icon:  TrendingUp,
    by:    'Revenue minus budget',
    rule:  `Goes by box office revenue minus budget, both from TMDB. ${NO_STUDIO_PROFIT}`,
  },
  roi: {
    label: 'Top ROI',
    icon:  Percent,
    by:    'Profit as % of budget',
    rule:  `Goes by box office revenue minus budget, as a percentage of the budget, both from TMDB. ${NO_STUDIO_PROFIT}`,
  },
};

const GROUPS: { label: string; sorts: SortKey[] }[] = [
  { label: 'Audience',   sorts: ['rating', 'votes'] },
  { label: 'Box office', sorts: ['revenue', 'profit', 'roi'] },
];

export type TopSortSelectProps = {
  mediaType:  MediaTypeKey;
  sort:       SortKey;
  onChange:   (sort: SortKey) => void;
  className?: string;
};

// What a top goes by, chosen on /top-movies and in the DeepDive ranking content.
export function TopSortSelect({ mediaType, sort, onChange, className = '' }: TopSortSelectProps) {
  const { label, icon: Icon, rule } = KINDS[sort];
  const groups = GROUPS
    .map((group) => ({ ...group, sorts: group.sorts.filter((s) => isSortOf(mediaType, s)) }))
    .filter((group) => group.sorts.length > 0);

  return (
    <div className={`inline-flex items-center gap-2 ${className}`}>
      <Select value={sort} onValueChange={(value) => onChange(value as SortKey)}>
        <SelectTrigger
          aria-label="Ranking"
          className="h-[calc(2.5rem+2px)] w-44 rounded-lg border-gray-200 dark:border-zinc-800 bg-white/80 dark:bg-zinc-800/40 font-semibold text-gray-900 dark:text-zinc-100 focus:ring-0 focus:ring-offset-0 focus-visible:ring-2 focus-visible:ring-indigo-500 dark:focus-visible:ring-amber-400"
        >
          <SelectValue>
            <span className="flex items-center gap-2">
              <Icon className="w-4 h-4 text-indigo-700 dark:text-amber-400" />
              {label}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {groups.map((group) => (
            <SelectGroup key={group.label}>
              <SelectLabel className="text-xs uppercase tracking-wide text-gray-500 dark:text-zinc-400">
                {group.label}
              </SelectLabel>
              {group.sorts.map((s) => (
                <SelectItem key={s} value={s} textValue={KINDS[s].label}>
                  <span className="inline-block w-28 font-semibold">{KINDS[s].label}</span>
                  <span className="text-gray-500 dark:text-zinc-400">{KINDS[s].by}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="How rankings are computed"
              className="text-zinc-700 dark:text-zinc-400 hover:text-indigo-700 dark:hover:text-amber-400 transition-colors"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" className="max-w-xs leading-relaxed">
            <p>
              <span className="font-semibold">{label}</span>. {rule}
            </p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}
