import { useLayoutEffect, type RefObject } from "react";
import { rowsThatFit } from "@/lib/list-position";

// How many rows a page of the sidebar lists has - /nest and /wishlist
// (MediaList), /franchises (FranchisesList).

// The padding above and below a row in `--design-px` (app/globals.css), as in its
// class `py-[calc(4.5*var(--design-px))]`.
const ROW_PADDING = 4.5;

// How many rows the box of the list has room for; null when it cannot be read
// (the list is hidden, or empty). Read from the box and the styles, none of
// which the number of rows changes - so measuring again gives the same answer.
// A title of two lines makes its page a little higher than the box.
//
// The edit mode of MediaList has a bar above the box and lower rows, which make
// up for it. Both are left out of account: entering it must not move the rows
// the user is about to tick.
function readRowsThatFit(box: HTMLElement, bar: HTMLElement | null): number | null {
  const list = box.querySelector('ul');
  const row  = list?.querySelector('li');
  if (!list || !row) return null;
  const height     = parseFloat(getComputedStyle(box).height);
  const lineHeight = parseFloat(getComputedStyle(row).lineHeight);
  if (Number.isNaN(height) || Number.isNaN(lineHeight)) return null;
  const designPx  = parseFloat(getComputedStyle(row).getPropertyValue('--design-px')) || 1;
  const barStyle  = bar && getComputedStyle(bar);
  const barHeight = barStyle ? parseFloat(barStyle.height) + (parseFloat(barStyle.marginBottom) || 0) : 0;
  return rowsThatFit(
    height + barHeight,
    lineHeight + 2 * ROW_PADDING * designPx,
    parseFloat(getComputedStyle(list).rowGap) || 0,
  );
}

/**
 * Reports how many rows of one line fit into `boxRef`: before the first paint,
 * then whenever the number changes. The box holds a `ul` with a row gap.
 * `barRef`: a bar above the box that is not to count, shown while `isBarShown`.
 */
export function useRowsThatFit({ boxRef, barRef, hasRows, isBarShown = false, onChange }: {
  boxRef:      RefObject<HTMLElement | null>;
  barRef?:     RefObject<HTMLElement | null>;
  hasRows:     boolean;
  isBarShown?: boolean;
  onChange:    (rows: number) => void;
}): void {
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box || !hasRows) return;
    let reported: number | null = null;
    const measure = () => {
      const rows = readRowsThatFit(box, barRef?.current ?? null);
      if (rows === null || rows === reported) return;
      reported = rows;
      onChange(rows);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [boxRef, barRef, hasRows, isBarShown, onChange]);
}
