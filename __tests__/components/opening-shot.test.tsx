/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { OpeningShot } from '@/components/opening-shot';
import type { MovieFromSearch } from '@/types/movie';

// The time limit of the opening shot. The shot is the real one; the pane is the
// little of media-details.tsx that it looks for. Replaced, as jsdom has none of
// it: the animations, which end at once, the decoding of a picture, which here
// never ends, the canvas and the places of the elements. The clock is a false one.
// What the page of the list does with the shot: dashboard-list-position.test.tsx.

const TITLE = 'The Long Way Home';
const details = { id: 'tmdb-movie-1', title: TITLE, posterPath: '/poster.jpg', backdropPath: '/frame.jpg' } as unknown as MovieFromSearch;

const place = () => new DOMRect(0, 0, 300, 40);
const places = () => [place()] as unknown as DOMRectList;
const { getClientRects } = Element.prototype;

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.animate = () => ({ cancel: () => {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.getClientRects = places;
  Range.prototype.getClientRects = places;
  Range.prototype.getBoundingClientRect = place;
  HTMLImageElement.prototype.decode = () => new Promise(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Element.prototype.getClientRects = getClientRects;
  Reflect.deleteProperty(Element.prototype, 'animate');
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  Reflect.deleteProperty(HTMLImageElement.prototype, 'decode');
});

describe('the opening shot of a Random Pick', () => {
  it.each([
    ['the details of the title', null],
    ['its picture', details],
  ])('waits 1.2 seconds for %s and then goes on to the page without', async (_, arrived) => {
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onComplete = vi.fn();
    render(
      <div>
        <div data-shot-content="tmdb-movie-1">
          <div data-shot-header><div><h2>{TITLE}</h2></div></div>
          <div data-shot-info><p>Overview</p></div>
          <div data-shot-poster><p>Poster</p></div>
        </div>
        <OpeningShot pick={1} libraryId="tmdb-movie-1" details={arrived} onComplete={onComplete} />
      </div>,
    );
    const titleOfShot = () => document.querySelector('.opening-shot h2')?.textContent;

    await vi.advanceTimersByTimeAsync(1150);
    expect(titleOfShot()).toBeUndefined();
    expect(onComplete).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    expect(titleOfShot()).toBe(TITLE);
    expect(onComplete).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
  });
});
