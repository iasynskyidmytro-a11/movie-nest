/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { MovieFromSearch } from '@/types/movie';

// The poster of the details pane: which files the browser is offered, and that
// the loading state keeps the same column. The sizes themselves come from CSS,
// which jsdom does not lay out - they are checked in a browser.

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock('@/contexts/deep-dive-context', () => ({ useDeepDive: () => ({ push: () => {} }) }));

import { MediaDetails } from '@/components/media-details';
import { DashboardSkeleton } from '@/components/dashboard-skeleton';
import { POSTER_COLUMN, POSTER_COLUMN_FIXED, POSTER_SIZES, POSTER_SIZES_FIXED } from '@/lib/details-poster';

const film = (changes: Partial<MovieFromSearch> = {}) => ({
  id: 'tmdb-movie-1', tmdbId: 1, mediaType: 'movie', title: 'A Film', posterPath: '/poster.jpg', ...changes,
}) as MovieFromSearch;
const poster = () => screen.queryByAltText('A Film poster');
const columnOf = (element: Element | null) => element?.closest('.shrink-0')?.className ?? '';

describe('the poster of the details pane', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('leaves the choice between w500 and w780 to the browser', () => {
    render(<MediaDetails item={film()} />);

    const image = poster()!;
    expect(image.getAttribute('srcset')).toBe(
      'https://image.tmdb.org/t/p/w500/poster.jpg 500w, https://image.tmdb.org/t/p/w780/poster.jpg 780w',
    );
    expect(image.getAttribute('sizes')).toBe(POSTER_SIZES);
    expect(image.getAttribute('src')).toBe('https://image.tmdb.org/t/p/w500/poster.jpg');
    // Safari starts on `src` as soon as it is set, so it has to come last.
    expect(image.getAttributeNames().at(-1)).toBe('src');
  });

  it('shows a poster known only by its address as it is', () => {
    render(<MediaDetails item={film({ posterPath: null, poster: 'https://image.tmdb.org/t/p/w500/other.jpg' })} />);

    expect(poster()!.getAttribute('src')).toBe('https://image.tmdb.org/t/p/w500/other.jpg');
    expect(poster()!.hasAttribute('srcset')).toBe(false);
  });

  it('keeps the frame of a title without a poster', () => {
    const { container } = render(<MediaDetails item={film({ posterPath: null })} />);

    expect(poster()).toBeNull();
    expect(columnOf(container.querySelector('[class*="aspect-[2/3]"]'))).toContain(POSTER_COLUMN);
  });

  it('has the same column in the loading state', () => {
    const pane = render(<MediaDetails item={film()} />);
    expect(columnOf(poster())).toContain(POSTER_COLUMN);
    pane.unmount();

    const { container } = render(<DashboardSkeleton />);
    expect(columnOf(container.querySelector('[class*="aspect-[2/3]"]'))).toContain(POSTER_COLUMN);
  });

  it('keeps one width in the DeepDive window', () => {
    render(<MediaDetails item={film()} compact showActions={false} />);

    expect(columnOf(poster()).split(' ')).toContain(POSTER_COLUMN_FIXED);
    expect(columnOf(poster())).not.toContain(POSTER_COLUMN);
    expect(poster()!.getAttribute('sizes')).toBe(POSTER_SIZES_FIXED);
  });
});
