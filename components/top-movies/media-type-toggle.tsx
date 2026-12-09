'use client';

import { Film, Tv } from 'lucide-react';
import type { MediaTypeKey } from '@/lib/media-item-service';

// Movies / Series pill toggle for the Top page, styled like ModeToggle and
// SizeToggle in top-movies-explorer.tsx so the three read as one group.

export function MediaTypeToggle({
  mediaType,
  onChange,
}: {
  mediaType: MediaTypeKey;
  onChange: (mediaType: MediaTypeKey) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-gray-200 dark:border-zinc-800 p-1 bg-gray-100/60 dark:bg-zinc-800/40">
      <ToggleButton
        active={mediaType === 'movie'}
        onClick={() => onChange('movie')}
        icon={<Film className="w-4 h-4" />}
        label="Movies"
      />
      <ToggleButton
        active={mediaType === 'tv'}
        onClick={() => onChange('tv')}
        icon={<Tv className="w-4 h-4" />}
        label="Series"
      />
    </div>
  );
}

function ToggleButton({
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
          ? 'bg-indigo-700 text-white dark:bg-amber-400 dark:text-black shadow-md'
          : 'text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-200')
      }
    >
      {icon}
      {label}
    </button>
  );
}
