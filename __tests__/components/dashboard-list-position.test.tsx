/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Children, type ReactElement, type ReactNode } from 'react';

// The list of /nest and /wishlist: which page it shows after each operation.
// Dashboard, CountersBar and MediaList are the real ones. Replaced: the right
// pane (a title and its buttons), the type filter's Radix Select (a native
// one - jsdom has no pointer capture) and framer-motion, which jsdom cannot
// animate. The stand-in of AnimatePresence writes down the rows of EVERY
// render, so a render that shows the wrong page is seen even though the next
// one corrects it.

const seen = vi.hoisted(() => ({
  rows:   [] as string[][],
  rowProps: null as Record<string, unknown> | null,
  undo:   null as null | (() => void),
}));

vi.mock('next/navigation', () => {
  const router = { refresh: () => {} };
  return { useRouter: () => router };
});
vi.mock('@/hooks/use-toast', () => ({ toast: () => {} }));
vi.mock('@/lib/franchises-service', () => ({ stripCollectionSuffix: (name: string) => name }));
vi.mock('@/lib/library-actions', () => ({
  UNDO_TOAST_MS: 1000,
  undoToastAction: (onUndo: () => void) => { seen.undo = onUndo; },
}));
vi.mock('framer-motion', () => {
  const MOTION_ONLY = ['initial', 'animate', 'exit', 'variants', 'custom', 'layout', 'whileHover', 'transition'];
  const strip = (props: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(props).filter(([key]) => !MOTION_ONLY.includes(key)));
  return {
    motion: {
      div: (props: Record<string, unknown>) => <div {...strip(props)} />,
      li:  (props: Record<string, unknown>) => { seen.rowProps = props; return <li {...strip(props)} />; },
    },
    AnimatePresence: ({ children }: { children: ReactNode }) => {
      seen.rows.push(Children.toArray(children).map((row) => {
        const [title] = (row as ReactElement<{ children: ReactElement<{ children: string }>[] }>).props.children;
        return title.props.children;
      }));
      return <>{children}</>;
    },
    MotionConfig: ({ children }: { children: ReactNode }) => <>{children}</>,
    useAnimation: () => ({ start: async () => {} }),
  };
});
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select aria-label="Type" value={value} onChange={(e) => onValueChange(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue:   () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem:    ({ value }: { value: string }) => <option value={value}>{value}</option>,
}));
vi.mock('@/components/media-details', () => ({
  MediaDetails: ({ item, mode, onDelete, onMove }: {
    item: { id: string; title: string } | null;
    mode: 'nest' | 'wishlist';
    onDelete: (id: string) => void;
    onMove: (id: string, toWishlist: boolean) => void;
  }) => (
    <div>
      <div data-testid="open">{item ? item.title : ''}</div>
      {item && <button onClick={() => onDelete(item.id)}>Delete</button>}
      {item && <button onClick={() => onMove(item.id, mode === 'nest')}>Move</button>}
    </div>
  ),
}));

import { Dashboard } from '@/components/dashboard';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import type { MovieFromSearch } from '@/types/movie';

// `count` titles named after their place by rating ("Title 000" is the best),
// given in the order they were added, which is a different one.
// Every 5th is a series, every 8th is not in the watchlist.
const STEP = 73;
function library(count: number): MovieFromSearch[] {
  const byRating = Array.from({ length: count }, (_, rank) => ({
    id:          `tmdb-${rank % 5 === 4 ? 'tv' : 'movie'}-${1000 + rank}`,
    mediaType:   rank % 5 === 4 ? 'tv' : 'movie',
    title:       `Title ${String(rank).padStart(3, '0')}`,
    genre:       'Drama',
    year:        '2000',
    imdbRating:  (9.99 - rank * 0.02).toFixed(2),
    tmdbRating:  9.99 - rank * 0.02,
    inWatchList: rank % 8 !== 0,
  }));
  return byRating.map((_, i) => byRating[(i * STEP) % count]) as unknown as MovieFromSearch[];
}
const title = (rank: number) => `Title ${String(rank).padStart(3, '0')}`;

// The window height, as the list asks for it: up to 1080px it shows 19 rows.
const screenHeight = {
  low: false,
  listeners: new Set<() => void>(),
  setLow(low: boolean) { this.low = low; act(() => this.listeners.forEach((l) => l())); },
};

function open(mode: 'nest' | 'wishlist', media = library(200)) {
  const view = render(<MediaStatusProvider><Dashboard media={media} mode={mode} /></MediaStatusProvider>);
  return {
    ...view,
    give: (next: MovieFromSearch[]) =>
      view.rerender(<MediaStatusProvider><Dashboard media={next} mode={mode} /></MediaStatusProvider>),
  };
}

const rows      = () => Array.from(document.querySelectorAll('li')).map((li) => li.firstElementChild!.textContent);
const page      = () => Number(screen.getAllByRole('textbox').at(-1)!.getAttribute('placeholder'));
const openTitle = () => screen.getByTestId('open').textContent;
const click     = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const next      = (times = 1) => { for (let i = 0; i < times; i++) click(/^Next/); };
const clickRow  = (rank: number) => fireEvent.click(screen.getByText(title(rank), { selector: 'li span' }));
const filterBy  = (value: string) => fireEvent.change(screen.getByLabelText('Type'), { target: { value } });
const search    = (value: string) => fireEvent.change(screen.getByLabelText('Search titles'), { target: { value } });
const press     = (key: string) => fireEvent.keyDown(window, { key });

// With Math.random at 0.5 the shuffle keeps its order: the picks are the
// titles as they were added, 0 and 73 by rating first. At 0 it turns the
// order round: the titles added last come first.
async function randomPick() {
  const button = screen.getByRole('button', { name: /Random Pick/ });
  fireEvent.click(button);
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
}

beforeEach(() => {
  sessionStorage.clear();
  seen.rows = [];
  seen.undo = null;
  screenHeight.low = false;
  screenHeight.listeners.clear();
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return screenHeight.low; },
    addEventListener:    (_: string, l: () => void) => screenHeight.listeners.add(l),
    removeEventListener: (_: string, l: () => void) => screenHeight.listeners.delete(l),
  }));
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
    new Response('{}', { status: init?.method ? 200 : 404 })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['nest', 'wishlist'] as const)('the list position on /%s', (mode) => {
  it('turns pages by the buttons and by a number, and leaves the open title open', () => {
    open(mode);
    expect([page(), rows()[0], rows().length]).toEqual([1, title(0), 24]);

    next(2);
    expect([page(), rows()[0], openTitle()]).toEqual([3, title(48), title(0)]);
    click(/Prev/);
    expect([page(), rows()[0]]).toEqual([2, title(24)]);

    const input = screen.getAllByRole('textbox').at(-1)!;
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect([page(), rows().length, rows().at(-1)]).toEqual([9, 8, title(199)]);
  });

  it('returns to page 1 with nothing open when the filter changes, also to a shorter list', () => {
    open(mode);
    next(5);
    filterBy('watched');
    expect([page(), rows()[0], rows().length, openTitle()]).toEqual([1, title(0), 24, '']);
    expect(screen.getByText('/ 2')).toBeTruthy();
  });

  it('never renders the new list on the old page', () => {
    open(mode);
    next(1);
    const before = rows();
    seen.rows = [];
    filterBy('movies');
    const after = rows();
    expect(after).not.toEqual(before);
    expect(seen.rows.filter((r) => r.join() !== before.join() && r.join() !== after.join())).toEqual([]);
  });

  it('goes to the randomly picked title once, whatever order the titles were added in', async () => {
    vi.mocked(Math.random).mockReturnValue(0);
    open(mode);
    click('Filtered List');
    for (let i = 0; i < 5; i++) {
      const before = rows();
      seen.rows = [];
      await randomPick();
      const picked = openTitle()!;
      expect(rows()).toContain(picked);
      expect(page()).toBe(Math.floor(Number(picked.slice(-3)) / 24) + 1);
      // Straight there: no other page on the way.
      expect(seen.rows.filter((r) => r.join() !== before.join() && r.join() !== rows().join())).toEqual([]);
    }
  });

  it('returns to page 1 by a filter after a random pick', async () => {
    open(mode);
    click('Filtered List');
    await randomPick();
    await randomPick();
    expect(page()).toBe(4);
    filterBy('movies');
    expect([page(), rows()[0]]).toEqual([1, title(0)]);
  });

  it('goes to the title the arrow keys open, also from another page', () => {
    open(mode);
    clickRow(23);
    press('ArrowDown');
    expect([page(), openTitle()]).toEqual([2, title(24)]);
    next(3);
    press('ArrowUp');
    expect([page(), openTitle()]).toEqual([1, title(23)]);
    press('ArrowDown');
    press('ArrowDown');
    expect([page(), openTitle()]).toEqual([2, title(25)]);
  });

  it('opens the neighbour of a deleted title on the same page', () => {
    open(mode);
    next(2);
    clickRow(53);
    click('Delete');
    expect([page(), openTitle(), rows()[0]]).toEqual([3, title(54), title(48)]);
  });

  it('goes to the last page left when the only row of the last one is deleted', () => {
    open(mode, library(193));
    next(8);
    expect(rows()).toEqual([title(192)]);
    clickRow(192);
    seen.rows = [];
    click('Delete');
    expect([page(), openTitle(), rows().at(-1)]).toEqual([8, title(191), title(191)]);
    expect(seen.rows.some((r) => r.length === 0)).toBe(false);
  });

  it('stays in range when the list gets shorter by itself', () => {
    const { give } = open(mode);
    next(8);
    expect(page()).toBe(9);
    give(library(100));
    expect([page(), rows()[0], openTitle()]).toEqual([5, title(96), title(0)]);
  });

  it('follows the open title, not its row number, when the list changes', () => {
    const { give } = open(mode);
    next(1);
    clickRow(24);
    give(library(200).filter((m) => m.title !== title(3)));
    expect([page(), rows().at(-1), openTitle()]).toEqual([1, title(24), title(24)]);
  });

  it('stays on the page when nothing on it is open and the list changes', () => {
    const { give } = open(mode);
    next(2);
    give(library(200).filter((m) => m.title !== title(3)));
    expect([page(), rows()[0]]).toEqual([3, title(49)]);
  });

  it('brings the moved title and its page back on Undo', async () => {
    open(mode);
    next(2);
    clickRow(71);
    click('Move');
    expect([page(), openTitle()]).toEqual([3, title(72)]);
    next(2);
    await act(async () => { seen.undo!(); });
    await waitFor(() => expect(openTitle()).toBe(title(71)));
    expect([page(), rows().at(-1)]).toEqual([3, title(71)]);
  });

  it('keeps the open title on the page when the number of rows changes', () => {
    open(mode);
    next(8);
    clickRow(195);
    screenHeight.setLow(true);
    expect([page(), rows().includes(title(195)), openTitle()]).toEqual([11, true, title(195)]);
    screenHeight.setLow(false);
    expect([page(), rows().length, openTitle()]).toEqual([9, 8, title(195)]);
  });

  it('opens the first title after a sort and after the search is cleared, and none while searching', () => {
    open(mode);
    next(2);
    click(/^Sorted by rating/);
    expect([page(), rows()[0], openTitle()]).toEqual([1, title(199), title(199)]);
    next(1);
    search('Title 1');
    expect([page(), rows()[0], openTitle()]).toEqual([1, title(199), '']);
    click('Clear the search');
    expect([page(), openTitle()]).toEqual([1, title(199)]);
  });

  it('shows an empty library and an empty search result', () => {
    const { unmount } = open(mode, []);
    expect([rows().length, openTitle()]).toEqual([0, '']);
    expect(screen.queryByRole('button', { name: /^Next/ })).toBeNull();
    unmount();

    open(mode);
    next(4);
    search('no such title');
    expect([rows().length, openTitle()]).toEqual([0, '']);
    search('');
    expect([page(), rows().length]).toEqual([1, 24]);
  });

  it('moves the keyboard cursor over the page edge in the edit mode, with the right pane frozen', () => {
    open(mode);
    click('Edit Watchlist');
    for (let i = 0; i < 24; i++) press('ArrowDown');
    expect([page(), openTitle()]).toEqual([2, title(0)]);
    press('ArrowUp');
    expect(page()).toBe(1);
  });

  it('comes back to the page the user left, also when the open title is on another one', () => {
    const first = open(mode);
    next(2);
    clickRow(50);
    next(1);
    first.unmount();
    open(mode);
    expect([page(), rows()[0], openTitle()]).toEqual([4, title(72), title(50)]);
  });

  it('starts from the first page when the saved position makes no sense', () => {
    sessionStorage.setItem(`dashboard:${mode}`, JSON.stringify({ selectedId: 'tmdb-movie-1000', position: { index: 'x' } }));
    open(mode);
    expect([page(), rows()[0]]).toEqual([1, title(0)]);
  });

  it('names in a row at rest every value its exit sets', () => {
    open(mode);
    const { variants, animate } = seen.rowProps as {
      variants: { exit: (animate: boolean) => Record<string, unknown> };
      animate:  Record<string, unknown>;
    };
    for (const animated of [true, false]) {
      const { transition: _, ...set } = variants.exit(animated);
      expect(Object.keys(animate)).toEqual(expect.arrayContaining(Object.keys(set)));
    }
    expect(animate.pointerEvents).toBe('inherit');
  });
});
