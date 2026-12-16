/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { FramesCard, type BackdropFrames } from '@/components/backdrop-frames';

// Which frames the card shows. Whether the second row is displayed is a media
// query, which jsdom does not apply - that is checked in a browser.

// The title's own backdrop first, then `others` frames.
const frames = (others: number | null) => ({
  list:   others === null ? null : Array.from({ length: others + 1 }, (_, i) => ({ path: `/${i}.jpg`, votes: 0 })),
  status: others === null ? 'loading' : 'ready',
  load:   () => {},
}) as unknown as BackdropFrames;

function card(others: number | null, twoRows?: boolean) {
  const { container } = render(<FramesCard frames={frames(others)} onOpen={() => {}} twoRows={twoRows} />);
  const cells = Array.from(container.querySelectorAll('.aspect-video'));
  return {
    pictures: cells.map((cell) => cell.querySelector('img')?.getAttribute('src')?.split('/').at(-1) ?? null),
    // The cells that only a large window displays.
    second:   cells.filter((cell) => cell.classList.contains('hidden')).length,
  };
}

describe('FramesCard', () => {
  afterEach(cleanup);

  it('adds a second row and leaves the first one as it is', () => {
    const one = card(12);
    const two = card(12, true);

    expect(one).toEqual({ pictures: ['1.jpg', '2.jpg', '3.jpg', '4.jpg'], second: 0 });
    expect(two.pictures).toEqual([...one.pictures, '5.jpg', '6.jpg', '7.jpg', '8.jpg']);
    expect(two.second).toBe(4);
  });

  it('shows no second row that would not be full', () => {
    expect(card(7, true)).toEqual(card(7));
    expect(card(8, true).pictures).toHaveLength(8);
  });

  it('keeps the room of the second row while the frames load', () => {
    expect(card(null, true)).toEqual({ pictures: Array(8).fill(null), second: 4 });
    expect(card(null).pictures).toHaveLength(4);
  });
});
