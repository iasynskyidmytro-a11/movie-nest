'use client';

import { useState } from 'react';
import {
  Download,
  Upload,
  FolderUp,
  FileJson,
  FileSpreadsheet,
  Construction,
} from 'lucide-react';
import { Container } from '@/components/ui/container';
import { BulkImportFlow } from '@/components/bulk-import-dialog';

// ── /transfer — Import & Export workspace ────────────────────────────────────
//
// Moving data in and out of the library. Import from a folder
// (BulkImportFlow) works; CSV / JSON import and Export are not built yet and
// show a "coming soon" panel with the planned format. Export lives here
// because /discover covers only adding. Auth is enforced by
// app/(app)/layout.tsx.

type Direction = 'import' | 'export';
type ImportSource = 'folder' | 'file';

export function TransferExplorer() {
  const [direction, setDirection] = useState<Direction>('import');
  const [importSource, setImportSource] = useState<ImportSource>('folder');

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <Container className="px-4 sm:px-6 lg:px-8 pt-4 pb-6 flex flex-col flex-1 min-h-0">
        <header className="shrink-0 mb-4 [@media(max-height:1080px)]:hidden">
          <p className="text-sm text-gray-500 dark:text-zinc-400">
            Import an existing collection from disk or another tracker, or
            export your library as a portable file.
          </p>
        </header>

        {/* Direction toggle (Import / Export) — primary level */}
        <div className="shrink-0 mb-5 inline-flex w-fit rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-1 shadow-sm">
          <DirectionTab
            active={direction === 'import'}
            onClick={() => setDirection('import')}
            icon={<Download className="w-4 h-4" />}
            label="Import"
          />
          <DirectionTab
            active={direction === 'export'}
            onClick={() => setDirection('export')}
            icon={<Upload className="w-4 h-4" />}
            label="Export"
          />
        </div>

        <div className="flex-1 min-h-0 rounded-2xl border border-gray-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-sm overflow-hidden flex flex-col">
          {direction === 'import' ? (
            <ImportPanel
              source={importSource}
              onSourceChange={setImportSource}
            />
          ) : (
            <ExportPanel />
          )}
        </div>
      </Container>
    </div>
  );
}

// ── Direction toggle (Import / Export) ───────────────────────────────────────

function DirectionTab({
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
      aria-pressed={active}
      className={`inline-flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-bold uppercase tracking-wider transition-colors ${
        active
          ? 'bg-indigo-700 text-white dark:bg-amber-400 dark:text-black shadow-sm'
          : 'text-gray-600 dark:text-zinc-400 hover:text-gray-900 dark:hover:text-zinc-200'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

// ── Import panel ─────────────────────────────────────────────────────────────

function ImportPanel({
  source,
  onSourceChange,
}: {
  source: ImportSource;
  onSourceChange: (next: ImportSource) => void;
}) {
  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Sub-tabs (Folder / CSV / JSON) */}
      <nav className="shrink-0 px-6 pt-5 pb-3 border-b border-gray-200 dark:border-zinc-800 flex gap-1 flex-wrap">
        <SubTab
          active={source === 'folder'}
          onClick={() => onSourceChange('folder')}
          icon={<FolderUp className="w-4 h-4" />}
          label="From Folder"
        />
        <SubTab
          active={source === 'file'}
          onClick={() => onSourceChange('file')}
          icon={<FileSpreadsheet className="w-4 h-4" />}
          label="From CSV / JSON"
        />
      </nav>

      {/* Only the Folder tab is wired: BulkImportFlow inline, no Dialog.
          Leaving the page or the tab unmounts the flow, and its cleanup
          aborts any in-flight import. */}
      <div className="flex-1 min-h-0 flex flex-col">
        {source === 'folder' && <BulkImportFlow />}
        {source === 'file' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-6 [@media(max-height:1080px)]:flex [@media(max-height:1080px)]:flex-col [@media(max-height:1080px)]:justify-center">
            <ComingSoonPanel
              icon={<FileSpreadsheet className="w-12 h-12" />}
              title="CSV / JSON import"
              description="Bring in a Letterboxd / Trakt-style CSV, or restore a previously-exported Movie Nest JSON backup. Each row needs at least a title and year; the importer matches against TMDB and adds to Nest or Planned with the same per-item review step you get from folder import. JSON preserves Nest/Planned placement and Watchlist flag."
              plannedFormat={[
                ['title', 'string (required)'],
                ['year', 'number (recommended for disambiguation)'],
                ['mediaType', '"movie" | "tv" - defaults to "movie"'],
                ['destination', '"nest" | "wishlist" (= Planned) - defaults to "nest"'],
                ['JSON', 'same shape, just structured as an array of objects'],
              ]}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function SubTab({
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
      role="tab"
      aria-selected={active}
      className={`inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-semibold transition-colors ${
        active
          ? 'bg-indigo-100 text-indigo-700 dark:bg-amber-400/15 dark:text-amber-400'
          : 'text-gray-600 dark:text-zinc-400 hover:bg-gray-100 dark:hover:bg-zinc-800/60 hover:text-gray-900 dark:hover:text-zinc-200'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

// ── Coming-soon shared placeholder ───────────────────────────────────────────

function ComingSoonPanel({
  icon,
  title,
  description,
  plannedFormat,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  plannedFormat?: Array<[string, string]>;
}) {
  return (
    <div className="max-w-2xl mx-auto py-10 text-center">
      <div className="text-amber-600 dark:text-amber-400 mb-3 flex justify-center">
        {icon}
      </div>
      <h2 className="text-xl font-bold text-gray-900 dark:text-white">
        {title}
      </h2>
      <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-bold uppercase tracking-wider">
        <Construction className="w-3 h-3" />
        Coming soon
      </div>
      <p className="mt-4 text-sm text-gray-600 dark:text-zinc-400 leading-relaxed">
        {description}
      </p>

      {plannedFormat && (
        <div className="mt-6 text-left rounded-xl border border-gray-200 dark:border-zinc-800 bg-gray-50 dark:bg-zinc-800/50 p-4 text-xs">
          <p className="font-semibold uppercase tracking-wider text-gray-700 dark:text-zinc-300 mb-2">
            Planned shape
          </p>
          <dl className="space-y-1.5">
            {plannedFormat.map(([key, val]) => (
              <div key={key} className="flex flex-col sm:flex-row sm:gap-3">
                <dt className="font-mono font-semibold text-indigo-700 dark:text-amber-400 sm:w-32 shrink-0">
                  {key}
                </dt>
                <dd className="text-gray-600 dark:text-zinc-400">{val}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

// ── Export panel (placeholder) ───────────────────────────────────────────────

function ExportPanel() {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6 max-w-2xl mx-auto py-10 text-center [@media(max-height:1080px)]:flex [@media(max-height:1080px)]:flex-col [@media(max-height:1080px)]:justify-center">
      <Download className="w-14 h-14 mx-auto text-amber-600 dark:text-amber-400 mb-3" />
      <h2 className="text-xl font-bold text-gray-900 dark:text-white">
        Export your library
      </h2>
      <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-xs font-bold uppercase tracking-wider">
        <Construction className="w-3 h-3" />
        Coming soon
      </div>
      <p className="mt-4 text-sm text-gray-600 dark:text-zinc-400 leading-relaxed max-w-lg mx-auto">
        Download every Nest and Planned title as a portable file. Pick the
        format at download time - no need to choose up-front.
      </p>

      <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <FormatCard
          icon={<FileJson className="w-6 h-6" />}
          name="JSON"
          description="Best for backups and re-importing into Movie Nest. Preserves Nest/Planned placement, Watchlist flag, dates added."
        />
        <FormatCard
          icon={<FileSpreadsheet className="w-6 h-6" />}
          name="CSV"
          description="Best for spreadsheets and migrations to other trackers. Flat shape - title, year, mediaType, destination, watchlist flag."
        />
      </div>
    </div>
  );
}

function FormatCard({
  icon,
  name,
  description,
}: {
  icon: React.ReactNode;
  name: string;
  description: string;
}) {
  return (
    <div className="rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 text-left">
      <div className="flex items-center gap-2 mb-1.5">
        <div className="text-indigo-700 dark:text-amber-400">{icon}</div>
        <div className="font-bold text-gray-900 dark:text-white">{name}</div>
      </div>
      <p className="text-xs text-gray-600 dark:text-zinc-400 leading-relaxed">
        {description}
      </p>
    </div>
  );
}
