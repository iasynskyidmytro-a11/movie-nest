'use client';

import { Button } from "@/components/ui/button";

export type FranchiseFilter = 'popular' | 'in_nest' | 'in_progress' | 'completed';

interface FranchisesFilterBarProps {
  active:    FranchiseFilter;
  onChange:  (next: FranchiseFilter) => void;
  counts:    Record<FranchiseFilter, number>;
}

// Top-row filter buttons, one active at a time (like the /nest type filter
// row); the predicates and counts live in the parent. The default is
// "Popular", not "All": the cache is biased toward popular franchises by
// how it is populated, so "All" would over-promise.
const OPTIONS: ReadonlyArray<{ value: FranchiseFilter; label: string }> = [
  { value: 'popular',     label: 'Popular' },
  { value: 'in_nest',     label: 'In Nest' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed',   label: 'Completed' },
];

export function FranchisesFilterBar({ active, onChange, counts }: FranchisesFilterBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-3 mb-3 [&>button]:flex-shrink-0">
      {OPTIONS.map(({ value, label }) => {
        const isActive = active === value;
        return (
          <Button
            key={value}
            variant="outline"
            size="sm"
            onClick={() => onChange(value)}
            className={
              isActive
                ? "bg-indigo-700 dark:bg-amber-400 text-white dark:text-black border-indigo-700 dark:border-amber-400 hover:bg-indigo-800 dark:hover:bg-amber-500 px-3"
                : "bg-white dark:bg-zinc-800 text-indigo-700 dark:text-amber-400 hover:bg-gray-100 dark:hover:bg-zinc-700 border-gray-300 dark:border-zinc-700 px-3"
            }
          >
            {label}
            <span className={`ml-1.5 text-xs tabular-nums ${isActive ? 'text-white/85 dark:text-black/70' : 'text-gray-500 dark:text-gray-400'}`}>
              {counts[value]}
            </span>
          </Button>
        );
      })}
    </div>
  );
}
