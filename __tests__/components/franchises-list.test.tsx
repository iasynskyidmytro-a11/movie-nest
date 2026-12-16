/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

// The list of /franchises: how many rows a page has, and where the list stands
// when that changes. jsdom lays nothing out, so the box gets a made-up height.

vi.mock('@/lib/franchises-service', () => ({ stripCollectionSuffix: (name: string) => name }));

import { FranchisesList } from '@/components/franchises/franchises-list';

const ROW = 33;
const GAP = 4;
const room = { height: 0, report: () => {} };
const heightOf = (rows: number) => rows * ROW + (rows - 1) * GAP;
const resize = (rows: number) => act(() => { room.height = heightOf(rows); room.report(); });

const franchises = (count: number) => Array.from({ length: count }, (_, i) => ({
  collectionId: i + 1, name: `Franchise ${String(i + 1).padStart(3, '0')}`, ownedNestCount: 0, totalParts: 3, ownedPercent: 0,
})) as unknown as Parameters<typeof FranchisesList>[0]['rows'];

function List({ count }: { count: number }) {
  const [rows] = useState(() => franchises(count));
  const [selected, setSelected] = useState<number | null>(null);
  return <FranchisesList rows={rows} totalCount={count} selectedId={selected} onSelect={setSelected} filter="popular" />;
}
const shown = () => screen.getAllByRole('listitem').map((row) => row.textContent!.slice(10, 13));
const pages = () => document.querySelector('input[placeholder]:not([aria-label])')!.parentElement!;
const page  = () => `${pages().querySelector('input')!.placeholder} ${pages().textContent}`;

describe('FranchisesList', () => {
  beforeEach(() => {
    room.height = heightOf(10);
    vi.stubGlobal('ResizeObserver', class {
      constructor(report: () => void) { room.report = report; }
      observe() {}
      disconnect() {}
    });
    const read = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const own = read(element, pseudo);
      const faked: Record<string, string> = element.tagName === 'UL' ? { rowGap: `${GAP}px` }
        : element.tagName === 'LI' ? { lineHeight: '24px' }
        : element.className.includes?.('scrollbar-gutter-stable') ? { height: `${room.height}px` } : {};
      return new Proxy(own, { get: (style, key) => {
        if (typeof key === 'string' && key in faked) return faked[key];
        const value = Reflect.get(style, key, style);
        return typeof value === 'function' ? value.bind(style) : value;
      } });
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('has as many rows as there is room for, and counts the pages from them', () => {
    render(<List count={45} />);
    expect(shown()).toHaveLength(10);
    expect(page()).toBe('1 / 5');

    resize(20);
    expect(shown()).toHaveLength(20);
    expect(page()).toBe('1 / 3');
  });

  it('keeps the row it stands at when the height changes, and returns to the page', () => {
    render(<List count={45} />);
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    expect([page(), shown()[0]]).toEqual(['3 / 5', '021']);

    resize(8);
    expect(page()).toBe('3 / 6');
    expect(shown()).toContain('021');

    resize(10);
    expect([page(), shown()[0]]).toEqual(['3 / 5', '021']);
  });

  it('shows the pagination of a single page too', () => {
    render(<List count={4} />);
    expect(page()).toBe('1 / 1');
    expect(screen.getByRole('button', { name: /next/i })).toHaveProperty('disabled', true);
  });
});
