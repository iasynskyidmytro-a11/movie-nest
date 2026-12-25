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
  'bg-emerald-300/40 dark:bg-emerald-500/20 hover:bg-emerald-300/65 dark:hover:bg-emerald-500/30';

// The Planned counterpart, for the /top-movies Top 100 sidebar rows.
export const IN_WISHLIST_TINT_STRONG =
  'bg-sky-300/50 dark:bg-sky-500/25 hover:bg-sky-300/75 dark:hover:bg-sky-500/35';
