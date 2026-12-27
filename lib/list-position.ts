// Where the /nest and /wishlist list stands (components/dashboard.tsx).
// The page is never stored: it is computed from one row that has to stay on
// screen, so there is no second copy of it to keep in step.

/**
 * `id`: the title the list follows - the page is the one that holds it,
 * wherever it moves. Null while the user only turns pages. It is the anchor
 * of the list, not the open title: paging away leaves that one open.
 * `index`: the row the list stands at when it follows nothing, or when the
 * title it follows is not in the list (filtered out, deleted).
 */
export interface ListPosition {
  index: number;
  id:    string | null;
}

export const LIST_START: ListPosition = { index: 0, id: null };

/**
 * How many rows of one line fit into `height`, all in the same pixels; at
 * least one. The tenth of a pixel is for the rounding of layout.
 */
export function rowsThatFit(height: number, rowHeight: number, gap: number): number {
  return Math.max(1, Math.floor((height + gap + 0.1) / (rowHeight + gap)));
}

/**
 * The order of the list: by the rating as a row shows it, to one decimal, so
 * titles that show the same number keep the order given. No rating counts as 0.
 */
export function orderByRating<T extends { tmdbRating?: number | null }>(
  items:     readonly T[],
  ascending: boolean,
): T[] {
  return items
    .map((item) => ({ item, shown: Number((item.tmdbRating ?? 0).toFixed(1)) }))
    .sort((a, b) => (ascending ? a.shown - b.shown : b.shown - a.shown))
    .map(({ item }) => item);
}

/**
 * The row and the page a position means in this list. A row past the end
 * becomes the last one. An empty list is page 1 of 0.
 */
export function resolvePosition(
  items:    readonly { id: string }[],
  position: ListPosition,
  pageSize: number,
): { index: number; page: number; totalPages: number } {
  const followed = position.id === null
    ? -1
    : items.findIndex((item) => item.id === position.id);
  const index = followed !== -1
    ? followed
    : Math.max(0, Math.min(position.index, items.length - 1));
  return {
    index,
    page:       Math.floor(index / pageSize) + 1,
    totalPages: Math.ceil(items.length / pageSize),
  };
}

/**
 * The title to open when the open one leaves the library: the next title of
 * the list as it was (`before`) that is still there (`after`), else the
 * previous one. A title that was open but not listed has no place of its own:
 * the one at `row`, where the list stands. Null when nothing is listed.
 */
export function neighbourOf(
  id:     string,
  before: readonly { id: string }[],
  after:  readonly { id: string }[],
  row:    number,
): string | null {
  const left = new Set(after.map((item) => item.id));
  const at   = before.findIndex((item) => item.id === id);
  if (at !== -1) {
    const next     = before.slice(at + 1).find((item) => left.has(item.id));
    const previous = before.slice(0, at).reverse().find((item) => left.has(item.id));
    const found    = next ?? previous;
    if (found) return found.id;
  }
  return after[Math.max(0, Math.min(row, after.length - 1))]?.id ?? null;
}

/**
 * The position after turning to `page`: its first row - or the open title,
 * when that page holds it.
 */
export function positionOnPage(
  items:    readonly { id: string }[],
  page:     number,
  pageSize: number,
  openId:   string | null,
): ListPosition {
  const index  = (page - 1) * pageSize;
  const isOpen = (item: { id: string }) => item.id === openId;
  return { index, id: items.slice(index, index + pageSize).some(isOpen) ? openId : null };
}
