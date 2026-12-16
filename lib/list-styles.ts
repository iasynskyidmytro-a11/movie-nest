// The look shared by the sidebar lists - /nest and /wishlist (MediaList),
// /franchises (FranchisesList) and their loading skeletons. It matches the
// details pane's cards: a translucent white (light) or near-black (dark)
// pane, and an accent bar on the open row (indigo light, amber dark).
//
// Tailwind scans lib/ (tailwind.config.ts, `content`), so these raw class
// strings produce CSS like classes written in a component.

// The pane. Its height is `--pane-h` (app/globals.css), which the /top-movies
// Top 100 sets for its own header.
export const LIST_PANE =
  'flex flex-col h-[var(--pane-h)] bg-white/70 dark:bg-zinc-950/60 backdrop-blur-sm p-3 rounded-xl border border-white/90 dark:border-zinc-700/30';

// The list and the pane beside it: the same columns on /nest, /wishlist, the
// Top 100, /franchises and in their loading states. The list stops growing at
// 519px; on a wider container the extra width goes to the pane. (Originally it
// stopped at 500px, and on /franchises not at all.)
export const LIST_COLUMNS =
  'grid grid-cols-1 gap-3 lg:grid-cols-[min(calc(33.4%-46px),519px)_max(calc(66.6%+46px),calc(100%-519px))] [@media(min-width:1024px)_and_(max-height:1080px)]:grid-cols-[calc(33.4%-74px)_calc(66.6%+74px)]';

// The search field: a frame holding the icon, the input, the count and the
// clear button.
export const LIST_SEARCH_FIELD =
  'flex-1 min-w-0 flex items-center gap-2 h-10 pl-2.5 pr-2 rounded-lg border border-indigo-200 dark:border-zinc-700/70 bg-white/80 dark:bg-zinc-950/55 focus-within:border-indigo-600 focus-within:ring-2 focus-within:ring-indigo-400/50 dark:focus-within:border-zinc-500 dark:focus-within:ring-0';
export const LIST_SEARCH_INPUT =
  'flex-1 min-w-0 h-full bg-transparent text-sm text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-zinc-500 outline-none';
export const LIST_SEARCH_COUNT = 'shrink-0 text-xs tabular-nums whitespace-nowrap text-gray-500 dark:text-zinc-400';

// The icon buttons beside the search, in the same frame as the field.
export const LIST_ICON_BUTTON =
  'h-10 w-10 shrink-0 p-0 rounded-lg border-indigo-200 dark:border-zinc-700/70 bg-white/80 dark:bg-zinc-950/55 hover:bg-indigo-50 dark:hover:bg-zinc-800';

// A row (its vertical padding is the list's own), the open row and the
// hover of the others.
export const LIST_ROW = 'relative flex justify-between items-center gap-2 pl-2.5 pr-5 rounded-md cursor-pointer';
export const LIST_ROW_OPEN =
  'bg-indigo-100 dark:bg-zinc-700/55 before:absolute before:left-0 before:top-1 before:bottom-1 before:w-[3px] before:rounded-full before:bg-indigo-700 dark:before:bg-amber-400';
export const LIST_ROW_HOVER = 'hover:bg-indigo-100/70 dark:hover:bg-zinc-700/35';

export const LIST_PAGES = 'flex justify-center items-center gap-4 pt-3 border-t border-indigo-100 dark:border-zinc-700/40';
export const LIST_PAGE_INPUT =
  'w-16 text-center rounded-lg bg-white/80 dark:bg-zinc-950/55 border-indigo-200 dark:border-zinc-700/70';
