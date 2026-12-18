import { LIST_COLUMNS, LIST_PAGES, LIST_PANE } from "@/lib/list-styles";
import { POSTER_COLUMN } from "@/lib/details-poster";

// The loading state of /nest and /wishlist (their loading.tsx): the frames,
// columns and heights of Dashboard - CountersBar, MediaList, MediaDetails -
// filled with grey blocks, so nothing moves when the page arrives. Keep it in
// step with those components: the column split, the pane heights, and the
// details pane's header, three cards and poster column.

const BLOCK = 'bg-gray-200 dark:bg-zinc-800';

// The widths of the grey titles, in percent, over and over. Rows for a screen
// of about 2500px; the list shows as many of them as it has room for.
const ROW_WIDTHS = [90, 65, 80, 55, 75, 85, 60, 70, 50, 78, 62, 88, 58, 72, 68, 82, 54, 76, 66, 84, 56, 74, 64, 80];
const ROW_COUNT = 60;

// The header of the details pane: title, tagline, the line of facts, chips -
// each block with the height of its line, so the poster starts where it will.
// `part`: the whole header, the title and tagline only, or the facts line
// and the chips only (Full HD splits the header - see media-details.tsx).
function HeroSkeleton({ part = 'all' }: { part?: 'all' | 'title' | 'facts' }) {
  const title = (
    <>
      <div className={`h-9 w-3/5 rounded-lg ${BLOCK}`} />
      <div className={`h-5 my-0.5 w-2/5 rounded ${BLOCK}`} />
    </>
  );
  if (part === 'title') return title;
  return (
    <>
      {part === 'all' && title}
      <div className={`${part === 'all' ? 'mt-[1.125rem]' : 'mt-0.5'} mb-0.5 h-5 w-1/3 rounded ${BLOCK}`} />
      <div className="flex flex-wrap gap-x-3 gap-y-2">
        {[80, 64, 112, 96, 120].map((w, i) => (
          <div key={i} className={`h-[calc(1.75rem+2px)] rounded-full ${BLOCK}`} style={{ width: w }} />
        ))}
      </div>
    </>
  );
}

// One info card (Overview, Cast & crew, Details) with `rows` lines.
function CardSkeleton({ rows, labelled }: { rows: number; labelled: boolean }) {
  return (
    <div className="flex flex-col gap-3 p-4 rounded-xl bg-white/70 dark:bg-zinc-950/60 border border-white/90 dark:border-zinc-700/30">
      <div className={`h-4 w-28 rounded ${BLOCK}`} />
      {Array.from({ length: rows }).map((_, i) =>
        labelled ? (
          <div key={i} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4">
            <div className={`h-4 w-16 rounded ${BLOCK}`} />
            <div className={`h-4 rounded ${BLOCK}`} style={{ width: `${[70, 55, 85, 60][i % 4]}%` }} />
          </div>
        ) : (
          <div key={i} className={`h-4 rounded ${BLOCK}`} style={{ width: `${[100, 96, 92, 70][i % 4]}%` }} />
        ),
      )}
    </div>
  );
}

// The rows and the pagination of a sidebar list, also for /franchises
// (its loading.tsx).
export function ListRowsSkeleton() {
  return (
    <>
      {/* A row that does not fit wraps into a second column, out of sight, so
          none is cut in half - and as many are left as the list will have:
          each is as high as a row of one line. */}
      <div className="flex-1 min-h-0 flex flex-col flex-wrap gap-1 overflow-hidden">
        {Array.from({ length: ROW_COUNT }).map((_, i) => (
          <div key={i} className="w-full h-[calc(1.5rem+9*var(--design-px))] flex justify-between items-center gap-2 pl-2.5 pr-5 rounded-md">
            <div className="h-4 rounded bg-gray-200 dark:bg-gray-700/70" style={{ width: `${ROW_WIDTHS[i % ROW_WIDTHS.length]}%` }} />
            <div className="h-4 w-8 rounded bg-gray-200 dark:bg-gray-700/70 shrink-0" />
          </div>
        ))}
      </div>
      <div className={LIST_PAGES}>
        <div className="h-10 w-16 rounded-md bg-gray-200 dark:bg-gray-700/70" />
        <div className="h-10 w-28 rounded-md bg-gray-200 dark:bg-gray-700/70" />
        <div className="h-10 w-16 rounded-md bg-gray-200 dark:bg-gray-700/70" />
      </div>
    </>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="flex-1 min-h-0 flex flex-col animate-pulse">
      {/* CountersBar: six filter controls, then the Random Pick cluster */}
      <div className="pt-3 pb-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-1 basis-[34rem] flex-wrap min-w-0">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className={`h-10 w-44 rounded-md ${BLOCK}`} />
            ))}
          </div>
          <div className="flex items-center gap-2 shrink-0 ml-auto pl-3 border-l border-indigo-200 dark:border-zinc-700">
            <div className={`w-5 h-5 rounded-full ${BLOCK}`} />
            <div className={`h-8 w-36 rounded-md ${BLOCK}`} />
            <div className={`h-10 w-36 rounded-md ${BLOCK}`} />
          </div>
        </div>
      </div>

      {/* Main grid - the same columns as Dashboard */}
      <div className={LIST_COLUMNS}>

        {/* MediaList: one header row - the search with its count, the sort and
            the two bulk-edit icon buttons - then rows and pagination */}
        <div className={LIST_PANE}>
          <div className="flex gap-2 mb-2">
            <div className="h-10 flex-1 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
            <div className="h-10 w-10 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
            <div className="h-10 w-10 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
            <div className="h-10 w-10 rounded-lg bg-gray-200 dark:bg-gray-900/90" />
          </div>
          <ListRowsSkeleton />
        </div>

        {/* MediaDetails: the header across both columns (on Full HD only the
            title and tagline; the facts line and the chips open the left
            column), three cards, and the poster column with its buttons in
            one row. The scrollbar's room is kept as in the pane
            (.scrollbar-gutter-stable): the poster's width depends on it */}
        <div className="h-full overflow-hidden [scrollbar-width:thin] [scrollbar-gutter:stable_both-edges] bg-indigo-100/80 dark:bg-zinc-900/40 backdrop-blur-sm p-[1.125rem] rounded-2xl border border-gray-200 dark:border-zinc-800/50">
          <div className="mb-4 flex flex-col gap-2 [@media(max-height:1080px)]:hidden">
            <HeroSkeleton />
          </div>
          <div className="mb-6 flex flex-col gap-2 [@media(min-height:1081px)]:hidden">
            <HeroSkeleton part="title" />
          </div>
          <div className="flex flex-col sm:flex-row gap-8">
            <div className="flex-1 min-w-0 flex flex-col gap-4">
              <div className="flex flex-col gap-2 [@media(min-height:1081px)]:hidden">
                <HeroSkeleton part="facts" />
              </div>
              <CardSkeleton rows={4} labelled={false} />
              <CardSkeleton rows={3} labelled />
              <CardSkeleton rows={4} labelled />
            </div>
            <div className={`flex flex-col gap-4 ${POSTER_COLUMN} shrink-0 [@media(min-width:640px)_and_(max-height:1080px)]:-mt-4`}>
              <div className={`w-full aspect-[2/3] rounded-2xl ${BLOCK}`} />
              <div className="flex flex-row gap-2">
                <div className={`h-10 rounded-md flex-1 ${BLOCK}`} />
                <div className={`h-10 rounded-md flex-1 ${BLOCK}`} />
                <div className={`h-10 rounded-md w-10 shrink-0 ${BLOCK}`} />
              </div>
              <div className={`h-10 rounded-md ${BLOCK}`} />
              <div className={`h-3 w-4/5 rounded ${BLOCK}`} />
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
