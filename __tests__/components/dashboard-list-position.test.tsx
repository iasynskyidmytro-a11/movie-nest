/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Children, StrictMode, isValidElement, useEffect, type ReactElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';

// The list of /nest and /wishlist: which page it shows and which title is open
// after each operation.
// Dashboard, CountersBar and MediaList are the real ones. Replaced: the right
// pane (a title and its buttons), the type filter's Radix Select (a native
// one - jsdom has no `scrollIntoView`) and framer-motion, which jsdom cannot
// animate. The stand-in of AnimatePresence writes down the rows of EVERY
// render, so a render that shows the wrong page is seen even though the next
// one corrects it.

const seen = vi.hoisted(() => ({
  rows:   [] as string[][],
  rowProps: null as Record<string, unknown> | null,
  undo:   null as null | (() => void),
  toasts: [] as string[],
  // Every title the right pane was given, also for one render.
  panes:  [] as string[],
  // How often the server was asked for the page again.
  refreshes: 0,
}));

vi.mock('next/navigation', () => {
  const router = { refresh: () => { seen.refreshes++; } };
  return { useRouter: () => router };
});
vi.mock('@/hooks/use-toast', () => ({ toast: (t: { title: string }) => { seen.toasts.push(t.title); } }));
vi.mock('@/lib/franchise-name', () => ({ stripCollectionSuffix: (name: string) => name }));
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
  };
});
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select aria-label="Type" value={value} onChange={(e) => onValueChange(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue:   () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  // An option says what the real one does: its name, then its number.
  SelectItem:    ({ value, children }: { value: string; children: ReactNode }) => {
    const words = (node: ReactNode): string[] => Children.toArray(node).flatMap((part) =>
      isValidElement<{ children?: ReactNode }>(part) ? words(part.props.children) : [String(part)]);
    return <option value={value}>{words(children).join(' ')}</option>;
  },
}));
vi.mock('@/components/media-details', () => ({
  MediaDetails: ({ item, mode, onDelete, onMove, onUpdate }: {
    item: { id: string; title: string; inWatchList: boolean } | null;
    mode: 'nest' | 'wishlist';
    onDelete: (id: string) => void;
    onMove: (id: string, toWishlist: boolean) => void;
    onUpdate: (id: string, changes: { inWatchList: boolean }) => void;
  }) => {
    seen.panes.push(item ? item.title : '');
    return (
      <div>
        <div data-testid="open">{item ? item.title : ''}</div>
        <div data-testid="mark">{item ? String(item.inWatchList) : ''}</div>
        {item && <button onClick={() => onDelete(item.id)}>Delete</button>}
        {item && <button onClick={() => onMove(item.id, mode === 'nest')}>Move</button>}
        {item && <button onClick={() => onUpdate(item.id, { inWatchList: !item.inWatchList })}>Toggle watchlist</button>}
      </div>
    );
  },
}));

import { Dashboard } from '@/components/dashboard';
import { MediaStatusProvider, useMediaStatusStore } from '@/contexts/media-status-context';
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
    // Off the real scale: the list orders by one decimal, and from 0 to 10
    // this many titles would share their ratings.
    tmdbRating:  count - rank,
    inWatchList: rank % 8 !== 0,
  }));
  return byRating.map((_, i) => byRating[(i * STEP) % count]) as unknown as MovieFromSearch[];
}
const title = (rank: number) => `Title ${String(rank).padStart(3, '0')}`;
const without = (...ranks: number[]) => library(200).filter((m) => !ranks.some((rank) => m.title === title(rank)));

// The server: which details it was asked for, and what it answers to a write.
const server = {
  details: [] as string[],
  // Every write: method, address and body.
  writes:  [] as string[],
  // The details it has; none - 404.
  body:    null as null | object,
  // What it knows of a title by its TMDb id, for one added in a DeepDive window.
  media:   null as null | object,
  fails:   false,
  holds:   false,
  held:    [] as (() => void)[],
  // Lets the writes that wait be answered, and the app take the answers in.
  async answer() {
    const waiting = this.held.splice(0);
    await act(async () => { waiting.forEach((go) => go()); await new Promise((r) => setTimeout(r, 0)); });
  },
};

// What a DeepDive window does when a title changes its place there.
const statuses = { store: null as ReturnType<typeof useMediaStatusStore> | null };
function StoreForTests() {
  const store = useMediaStatusStore();
  useEffect(() => { statuses.store = store; }, [store]);
  return null;
}
const deepDive = (rank: number, status: { inNest: boolean; inWishlist: boolean }) =>
  act(() => statuses.store!.setStatus({ tmdbId: 1000 + rank, mediaType: rank % 5 === 4 ? 'tv' : 'movie', status }));
const GONE = { inNest: false, inWishlist: false };

// The room the list has, as a browser would report it: jsdom lays nothing out.
// A row is 33px and the gap 4, as in the app; the bar of the edit mode takes
// 70px of the box.
const EDIT_BAR = { height: '62px', marginBottom: '8px' };
const room = {
  height: 0,
  observers: new Set<{ box: Element | null; measure: () => void }>(),
  ofBox: () => [...room.observers].filter(({ box }) => box?.matches('.scrollbar-gutter-stable')),
  report: () => act(() => room.ofBox().forEach(({ measure }) => measure())),
  set(height: number) { room.height = height; room.report(); },
  setRows: (rows: number) => room.set(rows * 33 + (rows - 1) * 4),
};
function stylesOf(element: Element): Record<string, string> {
  if (element.tagName === 'LI') return { lineHeight: '24px' };
  if (element.tagName === 'UL') return { rowGap: '4px' };
  if (element.matches('.mb-2') && element.textContent?.includes('Select all')) return EDIT_BAR;
  if (element.matches('.scrollbar-gutter-stable')) {
    return { height: `${Math.max(0, room.height - (screen.queryByText('Select all') ? 70 : 0))}px` };
  }
  return {};
}

function open(mode: 'nest' | 'wishlist', media = library(200)) {
  const view = render(<MediaStatusProvider><StoreForTests /><Dashboard media={media} mode={mode} /></MediaStatusProvider>);
  return {
    ...view,
    give: (next: MovieFromSearch[]) =>
      view.rerender(<MediaStatusProvider><StoreForTests /><Dashboard media={next} mode={mode} /></MediaStatusProvider>),
  };
}

const rows      = () => Array.from(document.querySelectorAll('li')).map((li) => li.firstElementChild!.textContent);
const page      = () => Number(screen.getAllByRole('textbox').at(-1)!.getAttribute('placeholder'));
const openTitle = () => screen.getByTestId('open').textContent;
const click     = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
// Found once for all its clicks: looking a button up by its name is the slowest step here.
const next      = (times = 1) => { const button = screen.getByRole('button', { name: /^Next/ }); for (let i = 0; i < times; i++) fireEvent.click(button); };
const clickRow  = (rank: number) => fireEvent.click(screen.getByText(title(rank), { selector: 'li span' }));
const filterBy  = (value: string) => fireEvent.change(screen.getByLabelText('Type'), { target: { value } });
const search    = (value: string) => fireEvent.change(screen.getByLabelText('Search titles'), { target: { value } });
const press     = (key: string) => fireEvent.keyDown(window, { key });

// With Math.random at 0.5 the shuffle keeps its order: the picks are the
// titles as they were added, 0 and 73 by rating first. At 0 it turns the
// order round: the titles added last come first.
async function randomPick() {
  const button = screen.getByRole('button', { name: 'Random Pick' });
  fireEvent.click(button);
  await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('false'));
  // Let the effects of the last render run: they must not change the view.
  await act(async () => {});
}

beforeEach(() => {
  sessionStorage.clear();
  seen.rows = [];
  seen.undo = null;
  seen.toasts = [];
  seen.panes = [];
  seen.refreshes = 0;
  Object.assign(server, { details: [], writes: [], body: null, media: null, fails: false, holds: false, held: [] });
  room.observers.clear();
  room.height = 24 * 33 + 23 * 4;
  vi.stubGlobal('ResizeObserver', class {
    own: { box: Element | null; measure: () => void };
    constructor(callback: (entries: [], observer: unknown) => void) {
      this.own = { box: null, measure: () => callback([], this) };
    }
    observe(box: Element) { this.own.box = box; room.observers.add(this.own); }
    unobserve() { room.observers.delete(this.own); }
    disconnect() { room.observers.delete(this.own); }
  });
  // A person who asked for less motion: the opening shot of a Random Pick is
  // drawn with the Web Animations API, which jsdom does not have.
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const realStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const own = stylesOf(element);
    return new Proxy(realStyle(element, pseudo), {
      get(style, key): unknown {
        if (key in own) return own[key as string];
        const value: unknown = Reflect.get(style, key, style);
        return typeof value === 'function' ? value.bind(style) : value;
      },
    });
  });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method && url.startsWith('/api/media/')) {
      return new Response(JSON.stringify(server.media), { status: server.media ? 200 : 404 });
    }
    if (!init?.method) {
      server.details.push(url);
      const body = server.body;
      if (body && server.holds) await new Promise<void>((go) => server.held.push(go));
      return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 });
    }
    server.writes.push(`${init.method} ${url} ${init.body ?? ''}`);
    if (server.holds) await new Promise<void>((go) => server.held.push(go));
    return new Response('{"moved":1}', { status: server.fails ? 500 : 200 });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Most of what this file checks does not depend on the page: the paging, the
// filters, the search, the order, a delete, a Random Pick, the height of the
// window and the saved view have no branch by `mode`. Such a test is written
// with `once` (a group of them with `describeOnce`) and runs on /nest alone.
// What does depend on the page stays an `it` and runs on both: a move, a bulk
// move and their Undo - the direction, and the status each page takes for
// its own - a status that comes from a DeepDive window, and what one page
// must not take over from the other.
type Page = 'nest' | 'wishlist';
const PAGES: Page[] = ['nest', 'wishlist'];
const notHere = Object.assign(() => {}, { each: () => () => {} });
const onNestOnly = <T,>(page: Page, register: T): T => (page === 'nest' ? register : notHere as unknown as T);

describe.each(PAGES)('the list position on /%s', (mode) => {
  const once = onNestOnly(mode, it);

  once('shows each rating to one decimal, and 0 for a title without one', () => {
    const ratings = [7.148, 0, null];
    open(mode, library(3).map((m, i) => ({ ...m, tmdbRating: ratings[i] })));
    expect(Array.from(document.querySelectorAll('li')).map((li) => li.lastElementChild!.textContent)).toEqual(['7.1', '0.0', '0']);
  });

  once('turns pages by the buttons and by a number, and leaves the open title open', () => {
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

  once('returns to page 1 with nothing open when the filter changes, also to a shorter list', () => {
    open(mode);
    next(5);
    filterBy('watched');
    expect([page(), rows()[0], rows().length, openTitle()]).toEqual([1, title(0), 24, '']);
    expect(screen.getByText('/ 2')).toBeTruthy();
  });

  once('never renders the new list on the old page', () => {
    open(mode);
    next(1);
    const before = rows();
    seen.rows = [];
    filterBy('movies');
    const after = rows();
    expect(after).not.toEqual(before);
    expect(seen.rows.filter((r) => r.join() !== before.join() && r.join() !== after.join())).toEqual([]);
  });

  once('goes to the randomly picked title once, whatever order the titles were added in', async () => {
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

  once('returns to page 1 by a filter after a random pick', async () => {
    open(mode);
    click('Filtered List');
    await randomPick();
    await randomPick();
    expect(page()).toBe(4);
    filterBy('movies');
    expect([page(), rows()[0]]).toEqual([1, title(0)]);
  });

  once('goes to the title the arrow keys open, also from another page', () => {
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

  once('opens the neighbour of a deleted title on the same page', () => {
    open(mode);
    next(2);
    clickRow(53);
    click('Delete');
    expect([page(), openTitle(), rows()[0]]).toEqual([3, title(54), title(48)]);
  });

  once('goes to the last page left when the only row of the last one is deleted', () => {
    open(mode, library(193));
    next(8);
    expect(rows()).toEqual([title(192)]);
    clickRow(192);
    seen.rows = [];
    click('Delete');
    expect([page(), openTitle(), rows().at(-1)]).toEqual([8, title(191), title(191)]);
    expect(seen.rows.some((r) => r.length === 0)).toBe(false);
  });

  once('stays in range when the list gets shorter by itself', () => {
    const { give } = open(mode);
    next(8);
    expect(page()).toBe(9);
    give(library(100));
    expect([page(), rows()[0], openTitle()]).toEqual([5, title(96), title(0)]);
  });

  once('follows the open title, not its row number, when the list changes', () => {
    const { give } = open(mode);
    next(1);
    clickRow(24);
    give(library(200).filter((m) => m.title !== title(3)));
    expect([page(), rows().at(-1), openTitle()]).toEqual([1, title(24), title(24)]);
  });

  once('stays on the page when nothing on it is open and the list changes', () => {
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

  once('opens the first title after a sort and after the search is cleared, and none while searching', () => {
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

  once('shows an empty library and an empty search result', () => {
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

  once('moves the keyboard cursor over the page edge in the edit mode, with the right pane frozen', () => {
    open(mode);
    click('Edit Watchlist');
    for (let i = 0; i < 24; i++) press('ArrowDown');
    expect([page(), openTitle()]).toEqual([2, title(0)]);
    press('ArrowUp');
    expect(page()).toBe(1);
  });

  once('comes back to the page the user left, also when the open title is on another one', () => {
    const first = open(mode);
    next(2);
    clickRow(50);
    next(1);
    first.unmount();
    open(mode);
    expect([page(), rows()[0], openTitle()]).toEqual([4, title(72), title(50)]);
  });

  once('starts from the first page when the saved position makes no sense', () => {
    sessionStorage.setItem(`dashboard:${mode}`, JSON.stringify({ selectedId: 'tmdb-movie-1000', position: { index: 'x' } }));
    open(mode);
    expect([page(), rows()[0]]).toEqual([1, title(0)]);
  });

  once('names in a row at rest every value its exit sets', () => {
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

  // What "Recent" holds. A title is recent by the day it entered this list
  // (`bucketEnteredAt`); a row older than that date has only the day it was
  // added (`createdAt`). The rule is written twice - for the list in Dashboard,
  // for the number beside the filter's name in CountersBar - and the page must
  // not give two answers.
  const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  // As many titles as there are dates, "Title 000" with the first of them.
  const dated = (...dates: Pick<MovieFromSearch, 'createdAt' | 'bucketEnteredAt'>[]) =>
    library(dates.length).map((m) => ({ ...m, ...dates[Number(m.title.slice(-3))] }));
  // Recent for a window, as the page shows it: the titles listed, and the
  // number beside the filter's name.
  const recent = (window: '24h' | '7d' | '30d') => {
    filterBy(`recent:${window}`);
    const option = screen.getByLabelText('Type').querySelector(`[value="recent:${window}"]`)!;
    return { listed: rows(), counted: Number(option.textContent!.split(' ').at(-1)) };
  };

  once('lists under Recent a title moved here today, though it was added long ago, and counts the titles it lists', () => {
    open(mode, dated(
      { createdAt: ago(10 * DAY), bucketEnteredAt: ago(HOUR) },             // on the other list for days, moved here an hour ago
      { createdAt: ago(HOUR), bucketEnteredAt: '' },                        // an old row: only the day it was added is known
      { createdAt: ago(DAY + MINUTE), bucketEnteredAt: ago(DAY + MINUTE) }, // a minute too old
      {},                                                                   // no date at all
    ));
    expect(recent('24h')).toEqual({ listed: [title(0), title(1)], counted: 2 });
  });

  once('widens Recent to 7 and to 30 days, with the number keeping to the list', () => {
    open(mode, dated(
      { bucketEnteredAt: ago(HOUR) },
      { bucketEnteredAt: ago(7 * DAY - MINUTE) },
      { bucketEnteredAt: ago(7 * DAY + MINUTE) },
      { bucketEnteredAt: ago(30 * DAY - MINUTE) },
      { bucketEnteredAt: ago(30 * DAY + MINUTE) },
      {},
    ));
    expect(recent('24h')).toEqual({ listed: [title(0)], counted: 1 });
    expect(recent('7d')).toEqual({ listed: [title(0), title(1)], counted: 2 });
    expect(recent('30d')).toEqual({ listed: [title(0), title(1), title(2), title(3)], counted: 4 });
  });
});

describe.each(PAGES)('the open title on /%s', (mode) => {
  const once = onNestOnly(mode, it);
  const describeOnce = onNestOnly(mode, describe);
  const other = mode === 'nest' ? 'wishlist' : 'nest';
  const view  = () => [page(), openTitle()];

  async function bulkMove(...ranks: number[]) {
    click('Move multiple');
    ranks.forEach(clickRow);
    click(/^Move \d+ to/);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(server.held.length + Number(!server.holds)).toBeGreaterThan(0));
    if (!server.holds) await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  }

  describeOnce('a title that drops out of the filter', () => {
    it('stays open after a random pick from the Watchlist, and the list stays on its page', async () => {
      open(mode);
      filterBy('watchlist');
      next(2);
      const first = rows()[0];
      await randomPick();
      // Added second, not in the first three: 73 by rating (0 is not in the Watchlist).
      expect([openTitle(), page(), rows()[0]]).toEqual([title(73), 3, first]);
      next(1);
      expect(rows()).not.toContain(title(73));
      filterBy('all');
      expect(view()).toEqual([1, '']);
    });

    it('stays open when its Watchlist mark is taken off by hand, and is followed when it comes back', () => {
      open(mode);
      filterBy('watchlist');
      next(2);
      clickRow(60);
      click('Toggle watchlist');
      expect(view()).toEqual([3, title(60)]);
      expect(rows()).not.toContain(title(60));
      click('Toggle watchlist');
      expect(view()).toEqual([3, title(60)]);
      expect(rows()).toContain(title(60));
    });

    it('gives the arrow keys the page on screen to enter', () => {
      open(mode);
      filterBy('watchlist');
      next(2);
      clickRow(60);
      const down = () => { click('Toggle watchlist'); press('ArrowDown'); };
      down();
      expect(view()).toEqual([3, rows()[0]]);
      click('Toggle watchlist');
      press('ArrowUp');
      expect(view()).toEqual([3, rows().at(-1)]);
    });

    it('is replaced by the row the list stands at when it is deleted', () => {
      open(mode);
      filterBy('watchlist');
      next(2);
      clickRow(60);
      const after = rows()[rows().indexOf(title(60)) + 1];
      click('Toggle watchlist');
      click('Delete');
      expect(view()).toEqual([3, after]);
    });
  });

  describeOnce('a random pick', () => {
    const button  = () => screen.getByRole('button', { name: 'Random Pick' }) as HTMLButtonElement;
    const isBusy  = () => button().getAttribute('aria-disabled') === 'true';
    const watched = () => { filterBy('watched'); return rows(); };

    // From the Watchlist the first pick is 73 by rating, page 4 of all.
    beforeEach(() => { server.holds = true; });

    it('opens its title at the click, before the server has answered', async () => {
      open(mode);
      fireEvent.click(button());
      expect(view()).toEqual([4, title(73)]);
      expect(rows()).toContain(title(73));
      await server.answer();
      expect(view()).toEqual([4, title(73)]);
      expect(seen.toasts).toEqual([]);
    });

    it('takes the mark off the picked title, and off no other', async () => {
      open(mode);
      const before = watched();
      filterBy('all');
      fireEvent.click(button());
      expect(openTitle()).toBe(title(73));
      expect(screen.getByTestId('mark').textContent).toBe('false');
      await server.answer();
      expect(server.writes).toEqual(['PATCH /api/movies/tmdb-movie-1073 {"inWatchList":false}']);
      const after = new Set(watched());
      next(1);
      rows().forEach((row) => after.add(row));
      // 25 titles had no mark: 24 on the first page, and "before" is that page.
      expect(after.size).toBe(26);
      expect(after.has(title(73))).toBe(true);
      expect(before.every((row) => after.has(row))).toBe(true);
    });

    // So that browser Back has nothing old to show. The page also asks when it
    // is opened; that one is not counted.
    it('asks for the page again once the mark is saved, and not before', async () => {
      open(mode);
      const opened = seen.refreshes;
      fireEvent.click(button());
      expect(server.writes.length).toBe(1);
      expect(seen.refreshes).toBe(opened);
      await server.answer();
      expect(seen.refreshes).toBe(opened + 1);
    });

    it('opens one title after another from the filtered list, with nothing to wait for', () => {
      open(mode);
      click('Filtered List');
      const picks = [0, 73, 146, 19].map(() => { fireEvent.click(button()); return openTitle(); });
      expect(picks).toEqual([title(0), title(73), title(146), title(19)]);
      expect(server.held).toEqual([]);
    });

    it('takes one title off the Watchlist at a time', async () => {
      open(mode);
      button().focus();
      fireEvent.click(button());
      expect(isBusy()).toBe(true);
      fireEvent.click(button());
      expect(openTitle()).toBe(title(73));
      expect(server.writes.length).toBe(1);
      // Not `disabled`: a browser takes the focus off such a button.
      expect(button().disabled).toBe(false);
      await server.answer();
      expect(isBusy()).toBe(false);
      fireEvent.click(button());
      expect(openTitle()).toBe(title(146));
      expect(server.writes.length).toBe(2);
    });

    // What the user does next, and the view it leaves.
    const steps: [string, () => void, unknown[]][] = [
      ['another title', () => clickRow(75),                                     [4, title(75)]],
      ['an arrow key',  () => press('ArrowDown'),                               [4, title(74)]],
      ['another page',  () => next(2),                                          [6, title(73)]],
      ['a filter',      () => filterBy('movies'),                               [1, '']],
      ['a search',      () => search('Title 0'),                                [1, '']],
      ['another order', () => click(/^Sorted by rating/),                       [1, title(199)]],
      ['a delete',      () => click('Delete'),                                  [4, title(74)]],
    ];

    it.each(steps)('leaves %s taken after it alone when the server agrees late', async (_, step, left) => {
      open(mode);
      fireEvent.click(button());
      step();
      expect(view()).toEqual(left);
      await server.answer();
      expect(view()).toEqual(left);
    });

    describe('with its opening shot', () => {
      const shot = () => document.querySelector('.opening-shot');
      beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: true })); });
      afterEach(() => { Reflect.deleteProperty(Element.prototype, 'animate'); });

      // A shot that plays and does not come to its end by itself.
      const playForever = () => {
        const running = { cancel: () => {}, finished: new Promise(() => {}) };
        Element.prototype.animate = () => running as unknown as Animation;
      };

      // jsdom has no `animate`, so the shot fails at its first step.
      it('does not leave the pane covered when the shot cannot be drawn', async () => {
        const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
        open(mode);
        fireEvent.click(button());
        await act(async () => {});
        expect(failed).toHaveBeenCalledOnce();
        expect(shot()).toBeNull();
        expect(openTitle()).toBe(title(73));
      });

      it('takes the shot away with its title, for good', () => {
        playForever();
        open(mode);
        fireEvent.click(button());
        expect(shot()).not.toBeNull();
        clickRow(75);
        expect(shot()).toBeNull();
        clickRow(73);
        expect(openTitle()).toBe(title(73));
        expect(shot()).toBeNull();
      });

      it('takes the shot away at once at a click on it, and leaves its title open', () => {
        playForever();
        open(mode);
        fireEvent.click(button());
        fireEvent.click(shot()!);
        expect(shot()).toBeNull();
        expect(openTitle()).toBe(title(73));
      });
    });

    describe('refused by the server', () => {
      beforeEach(() => {
        server.fails = true;
        vi.spyOn(console, 'error').mockImplementation(() => {});
      });

      it('gives back the mark, the title and the page', async () => {
        open(mode);
        next(1);
        clickRow(30);
        fireEvent.click(button());
        expect(view()).toEqual([4, title(73)]);
        await server.answer();
        expect(view()).toEqual([2, title(30)]);
        expect(seen.toasts).toEqual(['Could not update watchlist']);
        expect(isBusy()).toBe(false);
        expect(watched()).not.toContain(title(73));
      });

      it.each(steps.filter(([name]) => name !== 'another page' && name !== 'a delete'))(
        'leaves %s taken after it alone', async (_, step, left) => {
          open(mode);
          fireEvent.click(button());
          step();
          await server.answer();
          expect(view()).toEqual(left);
        });

      it('leaves the page turned after it alone, and gives the title back', async () => {
        open(mode);
        clickRow(5);
        fireEvent.click(button());
        next(2);
        await server.answer();
        expect(view()).toEqual([6, title(5)]);
      });

      it('leaves the view alone once the edit mode has frozen it', async () => {
        open(mode);
        fireEvent.click(button());
        click('Edit Watchlist');
        await server.answer();
        expect(view()).toEqual([4, title(73)]);
      });
    });

    it('is still open when the user comes back, having left before the server answered', async () => {
      const { unmount } = open(mode);
      fireEvent.click(button());
      unmount();
      await server.answer();
      open(mode);
      expect(view()).toEqual([4, title(73)]);
    });
  });

  describe('an Undo pressed before the move is confirmed', () => {
    beforeEach(() => { server.holds = true; });

    it('opens the title again', async () => {
      open(mode);
      clickRow(5);
      click('Move');
      await act(async () => { seen.undo!(); });
      await server.answer();
      await server.answer();
      expect(view()).toEqual([1, title(5)]);
    });

    it('brings the row back and leaves a title opened since alone', async () => {
      open(mode);
      clickRow(5);
      click('Move');
      await act(async () => { seen.undo!(); });
      next(1);
      clickRow(30);
      await server.answer();
      await server.answer();
      expect(view()).toEqual([2, title(30)]);
      click(/Prev/);
      expect(rows()).toContain(title(5));
    });

    it('opens the title when the move itself is refused', async () => {
      server.fails = true;
      open(mode);
      clickRow(5);
      click('Move');
      await act(async () => { seen.undo!(); });
      await server.answer();
      expect(view()).toEqual([1, title(5)]);
    });

    it('outlives a refresh that was asked for before it', async () => {
      const { give } = open(mode);
      next(2);
      clickRow(53);
      click('Move');
      await server.answer();
      await act(async () => { seen.undo!(); });
      const back = rows();
      give(without(53));
      expect(view()).toEqual([3, title(53)]);
      expect(rows()).toEqual(back);
      await server.answer();
      give(library(200));
      expect(view()).toEqual([3, title(53)]);
      // From now on a refresh decides again.
      give(without(53));
      expect(view()).toEqual([3, title(54)]);
    });
  });

  once('keeps a Watchlist mark changed while the details were on their way', async () => {
    open(mode);
    server.holds = true;
    server.body = library(200).find((m) => m.title === title(5))!;
    clickRow(5);
    expect(screen.getByTestId('mark').textContent).toBe('true');
    click('Toggle watchlist');
    await server.answer();
    expect(screen.getByTestId('mark').textContent).toBe('false');
  });

  once('gives the arrow keys the page on screen when nothing is open, and nothing in an empty list', () => {
    open(mode);
    filterBy('movies');
    next(2);
    const [first, last] = [rows()[0], rows().at(-1)];
    press('ArrowUp');
    expect(view()).toEqual([3, last]);
    filterBy('all');
    filterBy('movies');
    next(2);
    press('ArrowDown');
    expect(view()).toEqual([3, first]);
    search('no such title');
    press('ArrowDown');
    press('ArrowUp');
    expect(openTitle()).toBe('');
  });

  describe('a title that leaves the library', () => {
    it('is replaced by the next one left after a bulk move, on the same page', async () => {
      open(mode);
      next(2);
      clickRow(53);
      await bulkMove(50, 53, 54);
      expect(view()).toEqual([3, title(55)]);
    });

    it('is replaced by its neighbour after a removal in a DeepDive window', () => {
      open(mode);
      next(2);
      clickRow(53);
      deepDive(53, GONE);
      expect(view()).toEqual([3, title(54)]);
      deepDive(54, { inNest: mode !== 'nest', inWishlist: mode === 'nest' });
      expect(view()).toEqual([3, title(55)]);
      expect(server.details.filter((url) => url.endsWith('-1053')).length).toBe(1);
    });

    once('is replaced by the next one left after a refresh without several titles', () => {
      const { give } = open(mode);
      next(2);
      clickRow(53);
      give(without(10, 20, 30, 53, 54));
      expect(openTitle()).toBe(title(55));
      expect(rows()).toContain(title(55));
    });

    once('does not pull back a list that was turned to another page', () => {
      open(mode);
      clickRow(5);
      next(3);
      deepDive(5, GONE);
      expect(view()).toEqual([4, title(6)]);
    });

  });

  it('moves with "Select all" the whole list, and under a filter and a search what they found on all its pages', async () => {
    const all = library(200);
    const moved = () => (JSON.parse(server.writes.at(-1)!.split(' ').slice(2).join(' ')) as { ids: string[] }).ids;
    const moveAll = async (count: number) => {
      click('Move multiple');
      click(/^Select all/);
      click(new RegExp(`^Move ${count} to`));
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Continue' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    };
    // Every 5th is a series; "Title 1.." are 100 of the 200.
    const found = all.filter((m) => m.mediaType === 'tv' && m.title.includes('Title 1'));
    open(mode);
    filterBy('series');
    search('title 1');

    await moveAll(20);

    expect(server.writes).toHaveLength(1);
    expect(server.writes[0]).toMatch(/^POST \/api\/movies\/move\/bulk /);
    expect(JSON.parse(server.writes[0].split(' ').slice(2).join(' '))).toMatchObject({ fromWishList: mode === 'wishlist' });
    expect(moved().sort()).toEqual(found.map((m) => m.id).sort());

    search('');
    filterBy('all');
    await moveAll(180);

    expect(moved().sort()).toEqual(all.filter((m) => !found.includes(m)).map((m) => m.id).sort());
    expect(rows()).toEqual([]);
  });

  it('lets one bulk move follow another', async () => {
    open(mode);
    await bulkMove(1, 2);
    click('Move multiple');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    click('Cancel');
    await bulkMove(3, 4);
    expect(rows().slice(0, 3)).toEqual([title(0), title(5), title(6)]);
  });

  it('lets Esc close the dialog and keep the ticks, and nothing at all while the move is on its way', async () => {
    server.fails = true;
    server.holds = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const escape = () => fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    open(mode);
    click('Move multiple');
    clickRow(1);
    clickRow(2);
    click(/^Move 2 to/);
    escape();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    click(/^Move 2 to/);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(server.held.length).toBe(1));
    escape();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    await server.answer();
    escape();
    expect(screen.getByRole('button', { name: /^Move 2 to/ })).toBeTruthy();
    press('Escape');
    expect(screen.getByRole('button', { name: 'Move multiple' })).toBeTruthy();
  });

  it('keeps its own Watchlist mark after an Undo, though its details had not come yet', async () => {
    open(mode);
    clickRow(8); // not in the Watchlist
    expect(screen.getByTestId('mark').textContent).toBe('false');
    server.media = { ...library(200).find((m) => m.title === title(8))!, inWatchList: true };
    click('Move');
    await act(async () => { seen.undo!(); });
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(openTitle()).toBe(title(8));
    expect(screen.getByTestId('mark').textContent).toBe('false');
  });

  it('stays as it is when other titles come and go', async () => {
    const { give } = open(mode);
    next(2);
    clickRow(53);
    await bulkMove(50, 60);
    deepDive(51, GONE);
    give(without(1, 2, 3));
    expect(openTitle()).toBe(title(53));
    expect(rows()).toContain(title(53));
  });

  it('stays none when titles come and go', async () => {
    const { give } = open(mode);
    filterBy('movies');
    filterBy('all');
    await bulkMove(1, 2);
    deepDive(3, GONE);
    give(without(4, 5));
    expect(openTitle()).toBe('');
  });

  describe('when the server refuses', () => {
    beforeEach(() => {
      server.fails = true;
      server.holds = true;
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    // A delete does not depend on the page; a move does.
    const buttons = mode === 'nest' ? ['Delete', 'Move'] : ['Move'];
    // One: a delete. Several: a bulk move.
    const counts = mode === 'nest' ? ['one', 'several'] : ['several'];

    it.each(buttons)('%s: the title and the page come back', async (button) => {
      open(mode);
      clickRow(5);
      next(2);
      click(button);
      expect(view()).toEqual([1, title(6)]);
      await server.answer();
      expect(view()).toEqual([3, title(5)]);
      click(/Prev/);
      click(/Prev/);
      expect(rows()).toContain(title(5));
    });

    it.each(buttons)('%s: a title opened meanwhile stays', async (button) => {
      open(mode);
      clickRow(5);
      click(button);
      next(1);
      clickRow(30);
      await server.answer();
      expect(view()).toEqual([2, title(30)]);
    });

    it.each(buttons)('%s: a filter set meanwhile stays, with nothing open', async (button) => {
      open(mode);
      clickRow(5);
      click(button);
      filterBy('movies');
      await server.answer();
      expect(view()).toEqual([1, '']);
    });

    once('Delete: a page turned meanwhile stays, the title comes back', async () => {
      open(mode);
      clickRow(5);
      click('Delete');
      next(3);
      await server.answer();
      expect(view()).toEqual([4, title(5)]);
    });

    once('two deletes: the first failure does not undo the second delete', async () => {
      open(mode);
      clickRow(5);
      click('Delete');
      click('Delete');
      expect(openTitle()).toBe(title(7));
      const [first, second] = server.held;
      server.held = [first];
      await server.answer();
      expect(openTitle()).toBe(title(7));
      server.held = [second];
      await server.answer();
      expect(openTitle()).toBe(title(6));
    });

    it('a bulk move: the title and the page come back', async () => {
      open(mode);
      next(2);
      clickRow(53);
      await bulkMove(53, 54);
      expect(openTitle()).toBe(title(55));
      await server.answer();
      // The dialog stays open for another try.
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
      expect(view()).toEqual([3, title(53)]);
      expect(rows()).toContain(title(53));
    });

    it.each(buttons)('%s: the title is listed once, also when a refresh has brought it back first', async (button) => {
      const { give } = open(mode);
      clickRow(5);
      click(button);
      // Asked for before the server had decided: the title is still in it.
      give([...library(200)]);
      await server.answer();
      expect(rows().filter((row) => row === title(5))).toEqual([title(5)]);
      expect(view()).toEqual([1, title(5)]);
    });

    it.each(counts)('puts %s of equal rating back to the same rows', async (count) => {
      open(mode, library(200).map((m) => ({ ...m, tmdbRating: 7 })));
      next(2);
      const before = rows();
      const ranks = [4, 9, 15].map((i) => Number(before[i]!.slice(-3)));
      clickRow(ranks[0]);
      if (count === 'one') click('Delete');
      else await bulkMove(...ranks);
      await server.answer();
      if (count === 'several') fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
      expect(rows()).toEqual(before);
      expect(view()).toEqual([3, title(ranks[0])]);
    });

    it('Undo: what was open before it comes back', async () => {
      server.fails = false;
      open(mode);
      clickRow(5);
      click('Move');
      await server.answer();
      next(3);
      clickRow(80);
      server.fails = true;
      await act(async () => { seen.undo!(); });
      expect(view()).toEqual([1, title(5)]);
      await server.answer();
      expect(view()).toEqual([4, title(80)]);
    });
  });

  describe('an empty library', () => {
    const key   = `dashboard:${mode}`;
    const saved = () => JSON.parse(sessionStorage.getItem(key) ?? 'null') as { selectedId: string | null };

    once('is not a closed title: the first titles to come are met as on a first visit', () => {
      const { give, unmount } = open(mode, []);
      expect(openTitle()).toBe('');
      expect(saved()).not.toHaveProperty('selectedId');
      give(library(200));
      expect(view()).toEqual([1, title(0)]);
      unmount();
      open(mode);
      expect(view()).toEqual([1, title(0)]);
    });

    once('keeps the order and the filters chosen while there was nothing to show', () => {
      const { unmount } = open(mode, []);
      click(/^Sorted by rating/);
      filterBy('series');
      unmount();
      // Still empty at the next visit.
      open(mode, []).unmount();
      expect(saved()).toMatchObject({ sortAsc: true, selectedFilter: 'series' });
      expect(saved()).not.toHaveProperty('selectedId');
      open(mode);
      expect([page(), rows()[0], openTitle()]).toEqual([1, title(199), title(199)]);
      expect(rows()[1]).toBe(title(194));
    });

    once('opens the first title of the filter set meanwhile when the first titles come', () => {
      const { give } = open(mode, []);
      filterBy('series');
      give(library(200));
      expect(view()).toEqual([1, title(4)]);
    });

    once('opens nothing during a search, also when the first titles come', () => {
      const { give, unmount } = open(mode, []);
      search('Title 1');
      give(library(200));
      expect([openTitle(), rows()[0]]).toEqual(['', title(100)]);
      unmount();
      open(mode);
      expect([openTitle(), rows()[0]]).toEqual(['', title(100)]);
    });

    once('opens nothing when the filter it was left with holds none of the first titles', () => {
      const { unmount } = open(mode, []);
      filterBy('series');
      unmount();
      open(mode, library(200).filter((m) => m.mediaType === 'movie'));
      expect([rows().length, openTitle()]).toEqual([0, '']);
    });

    once('meets new titles the same way after it has lost its last one', () => {
      const { give, unmount } = open(mode, library(1));
      click('Delete');
      give([]);
      expect(openTitle()).toBe('');
      give(library(200));
      expect(view()).toEqual([1, title(0)]);
      unmount();
      open(mode);
      expect(view()).toEqual([1, title(0)]);
    });

    once('gives the last title back when the server refuses to delete it', async () => {
      server.fails = true;
      server.holds = true;
      open(mode, library(1));
      click('Delete');
      expect(openTitle()).toBe('');
      await server.answer();
      expect(view()).toEqual([1, title(0)]);
    });

    it('gives all titles back with nothing open, as before a refused bulk move of them all', async () => {
      server.fails = true;
      server.holds = true;
      vi.spyOn(console, 'error').mockImplementation(() => {});
      open(mode, library(3));
      filterBy('movies');
      await bulkMove(0, 1, 2);
      await server.answer();
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
      expect([rows().length, openTitle()]).toEqual([3, '']);
    });

    once('keeps a selection that was closed on purpose closed', () => {
      const first = open(mode);
      filterBy('movies');
      first.unmount();
      const { give } = open(mode, []);
      expect(saved().selectedId).toBeNull();
      give(library(200));
      expect(view()).toEqual([1, '']);
    });

    once('keeps the order and the filter of a library that becomes empty, and forgets the title and the row', () => {
      const { give, unmount } = open(mode);
      click(/^Sorted by rating/);
      filterBy('movies');
      next(3);
      clickRow(Number(rows()[4]!.slice(-3)));
      give([]);
      expect(openTitle()).toBe('');
      expect(saved()).toMatchObject({ sortAsc: true, selectedFilter: 'movies' });
      expect(saved()).not.toHaveProperty('selectedId');
      expect(saved()).not.toHaveProperty('position');
      unmount();
      open(mode);
      expect([page(), openTitle(), rows()[0]]).toEqual([1, title(198), title(198)]);
    });

    once('in an old copy of the page does not touch the saved view', () => {
      const first = open(mode);
      next(2);
      clickRow(53);
      first.unmount();
      const before = { ...saved(), genreFilter: 'Drama' };
      sessionStorage.setItem(key, JSON.stringify(before));
      const { give } = open(mode, []);
      expect(openTitle()).toBe('');
      expect(saved()).toEqual(before);
      server.details = [];
      give(library(200));
      expect(view()).toEqual([3, title(53)]);
      expect(saved()).toEqual(before);
      expect(server.details).toEqual(['/api/movies/tmdb-movie-1053']);
    });

    once('is told from a library that has titles, but not yet the open one', () => {
      // Added in a DeepDive window: the copy of the page a browser Back shows
      // first does not have it.
      const first = open(mode);
      next(2);
      clickRow(53);
      first.unmount();
      server.details = [];
      const { give } = open(mode, without(53));
      give(library(200));
      expect(view()).toEqual([3, title(53)]);
      expect(server.details).toEqual(['/api/movies/tmdb-movie-1053']);
    });

    once.each([
      ['a filter', () => filterBy('movies'), [1, '']],
      ['another title', () => clickRow(50), [3, title(50)]],
    ])('follows %s the user chooses before the next copy comes', (_, step, left) => {
      const first = open(mode);
      next(2);
      clickRow(53);
      first.unmount();
      const { give } = open(mode, without(53));
      step();
      expect(view()).toEqual(left);
      give(library(200));
      expect(view()).toEqual(left);
    });

    once('is told from a filter with no results, which stays with nothing open', () => {
      const first = open(mode);
      search('no such title');
      first.unmount();
      open(mode);
      expect([rows().length, openTitle(), saved().selectedId]).toEqual([0, '', null]);
      click('Clear the search');
      expect(view()).toEqual([1, title(0)]);
    });
  });

  describe('the saved view', () => {
    once('opens the best-rated title on a first visit and asks for its details once', () => {
      open(mode);
      expect(view()).toEqual([1, title(0)]);
      expect(server.details).toEqual(['/api/movies/tmdb-movie-1000']);
    });

    once('comes back with nothing open, on the page it was left on, and asks for nothing', () => {
      const first = open(mode);
      filterBy('series');
      next(1);
      const left = rows();
      first.unmount();
      seen.panes = [];
      server.details = [];
      open(mode);
      expect(view()).toEqual([2, '']);
      expect(rows()).toEqual(left);
      expect(new Set(seen.panes)).toEqual(new Set(['']));
      expect(server.details).toEqual([]);
    });

    once('comes back in the order it was left in', () => {
      const first = open(mode);
      click(/^Sorted by rating/);
      next(2);
      const left = rows();
      fireEvent.click(screen.getByText(left[4]!, { selector: 'li span' }));
      first.unmount();
      open(mode);
      expect(rows()).toEqual(left);
      expect(view()).toEqual([3, left[4]]);
    });

    once('shows and asks for the saved title only, never for the best-rated one', () => {
      const first = open(mode);
      next(2);
      clickRow(53);
      first.unmount();
      seen.panes = [];
      server.details = [];
      open(mode);
      expect(new Set(seen.panes)).toEqual(new Set([title(53)]));
      expect(server.details).toEqual(['/api/movies/tmdb-movie-1053']);
    });

    once('comes back with a title that is filtered out still open', () => {
      const first = open(mode);
      filterBy('watchlist');
      next(2);
      clickRow(60);
      click('Toggle watchlist');
      const left = rows();
      first.unmount();
      open(mode, library(200).map((m) => (m.title === title(60) ? { ...m, inWatchList: false } : m)));
      expect(view()).toEqual([3, title(60)]);
      expect(rows()).toEqual(left);
    });

    once('opens the title that took the place of one that has left the library since', () => {
      const first = open(mode);
      next(2);
      clickRow(53);
      first.unmount();
      server.details = [];
      const { give } = open(mode, without(53));
      // The first copy of the page may be an old one. The next one tells.
      expect([page(), screen.queryByTestId('open')]).toEqual([3, null]);
      give(without(53));
      expect(view()).toEqual([3, title(54)]);
      expect(server.details).toEqual(['/api/movies/tmdb-tv-1054']);
    });

    it('belongs to this page only', () => {
      const first = open(mode);
      click(/^Sorted by rating/);
      next(2);
      first.unmount();
      const second = open(other);
      expect([page(), rows()[0], openTitle()]).toEqual([1, title(0), title(0)]);
      filterBy('movies');
      second.unmount();
      open(mode);
      expect([page(), rows()[0], openTitle()]).toEqual([3, title(151), title(199)]);
    });

    it('remembers what Random Pick chooses from, on this page only', async () => {
      const first = open(mode);
      click('Filtered List');
      clickRow(5);
      first.unmount();

      // The other page was never switched: its pick is from the Watchlist (0 is not in it).
      const second = open(other);
      await randomPick();
      expect(openTitle()).toBe(title(73));
      second.unmount();

      // Here the pick is from the whole list again - the title added first - and takes no mark off.
      server.writes = [];
      open(mode);
      await randomPick();
      expect([openTitle(), server.writes]).toEqual([title(0), []]);
    });

    once('takes over the server markup with no mismatch and no other title on the way', () => {
      const first = open(mode);
      next(2);
      clickRow(53);
      first.unmount();

      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const tree = <MediaStatusProvider><Dashboard media={library(200)} mode={mode} /></MediaStatusProvider>;
      seen.panes = [];
      const container = document.createElement('div');
      container.innerHTML = renderToString(tree);
      document.body.appendChild(container);
      // The server does not know the saved view: it sends no title for the pane.
      expect(seen.panes).toEqual([]);
      expect(container.querySelectorAll('li').length).toBe(24);

      render(tree, { container, hydrate: true });
      expect(view()).toEqual([3, title(53)]);
      expect(new Set(seen.panes)).toEqual(new Set([title(53)]));
      expect(errors).not.toHaveBeenCalled();
    });
  });
});

// Nothing here depends on the page: /nest stands for both.
describe('the number of rows', () => {
  const mode: Page = 'nest';
  const view     = () => [page(), openTitle()];
  const pages    = () => Number(screen.getByText(/^\/ \d+$/).textContent!.slice(2));
  const selected = () => screen.getByText('Selected:', { exact: false }).textContent;

  // How many rows fit a height - whole rows, the gap, the rounding - is counted in
  // `__tests__/unit/list-position.test.ts`. Here: the list and its pages follow that number.
  it('is as many as there is room for, with no upper limit and never less than one', () => {
    open(mode);
    for (const [count, of] of [[33, 7], [150, 2]]) {
      room.setRows(count);
      expect([rows().length, pages()]).toEqual([count, of]);
    }
    room.set(0);
    expect([rows().length, pages()]).toEqual([1, 200]);
  });

  it('is right from the first render the user can see', () => {
    room.setRows(33);
    open(mode);
    expect(rows().length).toBe(33);
    room.setRows(40);
    expect(rows().length).toBe(40);
  });

  it('follows the open title, and returns to the page when the height does', () => {
    open(mode);
    next(4);
    clickRow(118);
    const before = rows();
    // More rows, fewer, and back. Page by page size: `__tests__/unit/list-position.test.ts`.
    const shown = [33, 19, 24].map((count) => {
      room.setRows(count);
      expect(rows()).toContain(title(118));
      return page();
    });
    expect(shown).toEqual([4, 7, 5]);
    expect([rows(), openTitle()]).toEqual([before, title(118)]);
  });

  it('keeps the first row of a page turned to by hand in sight, and returns to it', () => {
    open(mode);
    clickRow(3);
    next(4);
    const before = rows();
    for (const count of [33, 19, 7, 60]) {
      room.setRows(count);
      expect(rows()).toContain(title(96));
      expect(openTitle()).toBe(title(3));
    }
    room.setRows(24);
    expect(rows()).toEqual(before);
    room.setRows(33);
    next(1);
    expect(rows()[0]).toBe(title(99));
    room.setRows(24);
    expect(rows()).toContain(title(99));
  });

  it('never shows a page past the end or an empty one on the way', () => {
    open(mode);
    next(8);
    seen.rows = [];
    for (const count of [45, 10, 70, 200, 24]) {
      room.setRows(count);
      expect(page()).toBeLessThanOrEqual(pages());
    }
    expect(seen.rows.every((shown) => shown.length > 0)).toBe(true);
  });

  it('changes nothing else: the filter, the search, the order, the open title', () => {
    open(mode);
    filterBy('movies');
    click(/^Sorted by rating/);
    search('Title 1');
    clickRow(193);
    server.details = [];
    const first = rows()[0];
    room.setRows(40);
    room.setRows(12);
    room.setRows(24);
    expect([rows()[0], openTitle()]).toEqual([first, title(193)]);
    expect((screen.getByLabelText('Search titles') as HTMLInputElement).value).toBe('Title 1');
    expect((screen.getByLabelText('Type') as HTMLSelectElement).value).toBe('movies');
    expect(server.details).toEqual([]);
  });

  it('opens nothing when nothing was open', () => {
    open(mode);
    filterBy('movies');
    next(3);
    room.setRows(40);
    room.setRows(9);
    expect(openTitle()).toBe('');
  });

  it('lets new rows be there at once, while another page still fades in', () => {
    const initial = () => seen.rowProps!.initial;
    open(mode);
    expect(initial()).toEqual({ opacity: 0, x: -20 });
    room.setRows(30);
    expect(initial()).toBe(false);
    room.setRows(28);
    expect(initial()).toBe(false);
    next(1);
    expect(initial()).toEqual({ opacity: 0, x: -20 });
  });

  it('takes a change of one row for a change of height, not for a deleted title', () => {
    const animated = () => seen.rowProps!.custom;
    open(mode);
    room.setRows(25);
    expect(animated()).toBe(false);
    clickRow(5);
    click('Delete');
    expect(animated()).toBe(true);
    room.setRows(24);
    expect(animated()).toBe(false);
  });

  it('does not render again while the number stays the same', () => {
    open(mode);
    room.setRows(30);
    const count = seen.rows.length;
    room.set(room.height + 20);
    room.report();
    room.report();
    expect([rows().length, seen.rows.length]).toEqual([30, count]);
  });

  it('is measured again for rows that come to an empty library or an empty search', () => {
    const { give } = open(mode, []);
    room.setRows(31);
    give(library(200));
    expect([rows().length, openTitle()]).toEqual([31, title(0)]);
    search('no such title');
    expect(room.ofBox().length).toBe(0);
    room.setRows(17);
    search('');
    expect(rows().length).toBe(17);
    room.setRows(18);
    expect(rows().length).toBe(18);
  });

  it('stays in the edit mode, follows the window there, and the ticks stay', () => {
    open(mode);
    next(2);
    const before = rows();
    click('Move multiple');
    expect(rows()).toEqual(before);
    clickRow(50);
    clickRow(60);
    room.setRows(33);
    expect([rows().length, selected()]).toEqual([33, 'Selected: 2 / 200']);
    room.setRows(10);
    expect([rows().length, selected()]).toEqual([10, 'Selected: 2 / 200']);
    room.setRows(24);
    expect([rows(), selected()]).toEqual([before, 'Selected: 2 / 200']);
    click('Cancel');
    expect(rows()).toEqual(before);
  });

  it('shows the open title again at the next visit in a window of another height', () => {
    room.setRows(33);
    const first = open(mode);
    next(3);
    clickRow(118);
    first.unmount();
    room.setRows(14);
    open(mode);
    expect(view()).toEqual([9, title(118)]);
    expect(rows()).toContain(title(118));
  });

  it('leaves no observer behind, also in StrictMode', () => {
    const { unmount } = render(
      <StrictMode><MediaStatusProvider><Dashboard media={library(200)} mode={mode} /></MediaStatusProvider></StrictMode>,
    );
    expect(room.ofBox().length).toBe(1);
    room.setRows(29);
    expect(rows().length).toBe(29);
    click('Edit Watchlist');
    expect(room.ofBox().length).toBe(1);
    unmount();
    expect(room.ofBox().length).toBe(0);
  });

  it('takes over the server markup with no mismatch, whatever the height', () => {
    room.setRows(37);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tree = <MediaStatusProvider><Dashboard media={library(200)} mode={mode} /></MediaStatusProvider>;
    const container = document.createElement('div');
    container.innerHTML = renderToString(tree);
    document.body.appendChild(container);
    expect(container.querySelectorAll('li').length).toBe(24);
    render(tree, { container, hydrate: true });
    expect([rows().length, ...view()]).toEqual([37, 1, title(0)]);
    expect(server.details.length).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  });
});

describe.each(PAGES)('the edit modes on /%s', (mode) => {
  const once = onNestOnly(mode, it);
  const isTicked = (rank: number) => screen.getByText(title(rank), { selector: 'li span' }).closest('li')!.querySelector('svg') !== null;
  const undo     = () => act(async () => { seen.undo!(); });
  const idOf     = (rank: number) => `tmdb-${rank % 5 === 4 ? 'tv' : 'movie'}-${1000 + rank}`;

  // Saves the draft, and gives what was sent.
  async function save() {
    server.writes = [];
    click(/^Save/);
    fireEvent.click(within(screen.getByRole('alertdialog')).getAllByRole('button').at(-1)!);
    await waitFor(() => expect(server.writes.length).toBe(1));
    const { add, remove } = JSON.parse(server.writes[0].slice(server.writes[0].indexOf('{')));
    return { add, remove };
  }

  // 5 is in the Watchlist, 8 and 16 are not.
  async function moveThenEdit(rank: number) {
    open(mode);
    clickRow(rank);
    click('Move');
    await server.answer();
    click('Edit Watchlist');
  }

  // So that browser Back has nothing old to show. The page also asks when it is
  // opened; that one is not counted.
  once('asks for the page again once the marks are saved, and not before', async () => {
    open(mode);
    const opened = seen.refreshes;
    click('Edit Watchlist');
    clickRow(8);
    server.holds = true;
    expect(await save()).toEqual({ add: [idOf(8)], remove: [] });
    expect(seen.refreshes).toBe(opened);
    await server.answer();
    expect(seen.refreshes).toBe(opened + 1);
  });

  it('shows the title an Undo brings back with its own mark, and keeps the ticks set meanwhile', async () => {
    await moveThenEdit(5);
    clickRow(3);
    clickRow(8);
    await undo();
    await waitFor(() => expect(rows()).toContain(title(5)));
    expect([isTicked(5), isTicked(3), isTicked(8)]).toEqual([true, false, true]);
    expect(await save()).toEqual({ add: [idOf(8)], remove: [idOf(3)] });
  });

  it('shows one that had no mark without it', async () => {
    await moveThenEdit(16);
    await undo();
    expect(isTicked(16)).toBe(false);
    clickRow(8);
    expect(await save()).toEqual({ add: [idOf(8)], remove: [] });
  });

  it('keeps what the user does to the returned title, also over a later refresh', async () => {
    const { give } = open(mode);
    clickRow(5);
    click('Move');
    await server.answer();
    click('Edit Watchlist');
    await undo();
    clickRow(5);
    expect(isTicked(5)).toBe(false);
    give([...library(200)]);
    expect(isTicked(5)).toBe(false);
    expect(await save()).toEqual({ add: [], remove: [idOf(5)] });
  });

  it('keeps it also over a refresh asked for before the Undo, which comes without the title', async () => {
    const { give } = open(mode);
    clickRow(5);
    click('Move');
    await server.answer();
    click('Edit Watchlist');
    await undo();
    clickRow(5);
    give(without(5));
    expect(rows()).toContain(title(5));
    expect(isTicked(5)).toBe(false);
    expect(await save()).toEqual({ add: [], remove: [idOf(5)] });
  });

  it('names how many titles are on their way, and keeps them ticked when the move is refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    server.holds = true;
    server.fails = true;
    open(mode);
    click('Move multiple');
    clickRow(3);
    clickRow(7);
    click(/^Move 2 to/);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(server.held.length).toBe(1));
    expect(rows()).not.toContain(title(3));
    expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: /^Moving 2 items/ })).toBeTruthy();
    await server.answer();
    expect(rows()).toContain(title(3));
    expect(within(screen.getByRole('alertdialog')).getByText(/^Move 2 items to/)).toBeTruthy();
  });

  once('drops the tick of a title that another tab has deleted', () => {
    const { give } = open(mode);
    click('Move multiple');
    clickRow(3);
    clickRow(7);
    give(without(7));
    expect(screen.getByRole('button', { name: /^Move 1 to/ })).toBeTruthy();
  });

  once('shows the real marks when an earlier save is refused, and keeps the ticks set meanwhile', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    open(mode);
    click('Edit Watchlist');
    clickRow(3);
    clickRow(8);
    server.holds = true;
    server.fails = true;
    await save();
    click('Edit Watchlist');
    clickRow(9);
    await server.answer();
    expect([isTicked(3), isTicked(8)]).toEqual([true, false]);
    Object.assign(server, { holds: false, fails: false });
    const ticked = isTicked(9);
    expect(await save()).toEqual(ticked ? { add: [idOf(9)], remove: [] } : { add: [], remove: [idOf(9)] });
  });

  it('leaves the title out of what is saved when the Undo is refused', async () => {
    await moveThenEdit(5);
    clickRow(3);
    server.fails = true;
    await undo();
    await waitFor(() => expect(rows()).not.toContain(title(5)));
    server.fails = false;
    expect(await save()).toEqual({ add: [], remove: [idOf(3)] });
  });

  once.each([
    ['a delete',      () => { clickRow(5); click('Delete'); }, 5],
    ['a random pick', () => click('Random Pick'),              73],
  ])('gives the title back ticked when %s is refused meanwhile', async (_, begin, rank) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    server.holds = true;
    server.fails = true;
    open(mode);
    begin();
    click('Edit Watchlist');
    const first = 24 * Math.floor(rank / 24);
    clickRow(first + 2);
    await server.answer();
    expect(isTicked(rank)).toBe(true);
    Object.assign(server, { holds: false, fails: false });
    expect(await save()).toEqual({ add: [], remove: [idOf(first + 2)] });
  });

  it('brings a title back unticked among those to be moved, and keeps the others ticked', async () => {
    open(mode);
    clickRow(5);
    click('Move');
    await server.answer();
    click('Move multiple');
    clickRow(3);
    clickRow(7);
    await undo();
    await waitFor(() => expect(rows()).toContain(title(5)));
    expect(screen.getByRole('button', { name: /^Move 2 to/ })).toBeTruthy();
  });

  once.each(['Edit Watchlist', 'Move multiple'])('%s: another order opens nothing, and nothing opens on leaving the mode', (name) => {
    open(mode);
    next(1);
    clickRow(30);
    click(name);
    server.details = [];
    click(/^Sorted by rating/);
    expect([page(), rows()[0], openTitle()]).toEqual([1, title(199), '']);
    click('Cancel');
    expect(openTitle()).toBe('');
    expect(server.details).toEqual([]);
    click(/^Sorted by rating/);
    expect(openTitle()).toBe(title(0));
  });

  once('opens nothing when the search is cleared in an edit mode', () => {
    open(mode);
    click('Edit Watchlist');
    search('Title 1');
    click('Clear the search');
    expect([page(), rows()[0], openTitle()]).toEqual([1, title(0), '']);
  });
});
