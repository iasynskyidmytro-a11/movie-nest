// "Already in the library" colour wash on cards and rows, so users spot those
// items without reading badges: emerald for Nest, sky for Planned
// (internally: wishlist).
//   - SOFT: on a near-neutral background (/discover list view, the films in
//     the /franchises pane).
//   - STRONG: on an already tinted panel (the /franchises and /top-movies
//     sidebars), where SOFT washes out. Has hover variants so the tint
//     survives the row's own hover class.
// The predicates stay at the call sites (single film vs franchise aggregate);
// this module holds only the shared colour tokens.
export const IN_NEST_TINT_SOFT =
  'bg-emerald-100/60 dark:bg-emerald-500/[0.08]';

export const IN_WISHLIST_TINT_SOFT =
  'bg-sky-200/60 dark:bg-sky-500/[0.08]';

export const IN_NEST_TINT_STRONG =
  'bg-emerald-100/70 dark:bg-emerald-500/[0.12] hover:bg-emerald-200/70 dark:hover:bg-emerald-500/[0.18]';

// The Planned counterpart, for the /top-movies Top 100 sidebar rows.
export const IN_WISHLIST_TINT_STRONG =
  'bg-sky-100/80 dark:bg-sky-500/[0.12] hover:bg-sky-200/70 dark:hover:bg-sky-500/[0.18]';
