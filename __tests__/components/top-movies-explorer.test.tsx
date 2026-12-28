/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const nav = vi.hoisted(() => ({ params: new URLSearchParams('mediaType=movie&mode=all-time&sort=rating&size=10') }));
vi.mock('next/navigation', () => ({
  useRouter:       () => ({ replace: () => {} }),
  useSearchParams: () => nav.params,
}));
// Leaving the page is replaced by a recorder; what it does is covered in
// `__tests__/unit/log-out.test.ts`.
vi.mock('@/lib/log-out', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/log-out')>()),
  leaveThroughSessionExpired: vi.fn(),
}));

import { TopMoviesExplorer } from '@/components/top-movies/top-movies-explorer';
import { DeepDiveProvider } from '@/contexts/deep-dive-context';
import { MediaStatusProvider } from '@/contexts/media-status-context';
import { leaveThroughSessionExpired } from '@/lib/log-out';
import { serverAnswers, type Reply } from '../helpers/fetch-replies';
import { topMovieItem } from '../helpers/media-fixtures';

// What /top-movies says when a list could not be loaded, and the way out it offers.

const button = (name: string) => screen.queryByRole('button', { name });

function openPage(...replies: Reply[]) {
  serverAnswers(...replies);
  render(
    <MediaStatusProvider>
      <DeepDiveProvider>
        <TopMoviesExplorer />
      </DeepDiveProvider>
    </MediaStatusProvider>,
  );
  return screen.findByText('Failed to load all-time top movies.');
}

beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(leaveThroughSessionExpired).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a top that could not be loaded', () => {
  it('the session is not accepted: says so and offers the way to the sign-in instead of Retry', async () => {
    await openPage({ status: 401, body: { error: 'Not authenticated' } });

    expect(screen.queryByText("We couldn't verify your session. Sign in again to continue.")).not.toBeNull();
    expect(screen.queryByText(/UNAUTHENTICATED/)).toBeNull();
    expect(button('Retry')).toBeNull();
    expect(leaveThroughSessionExpired).not.toHaveBeenCalled();

    fireEvent.click(button('Sign in')!);
    expect(leaveThroughSessionExpired).toHaveBeenCalledTimes(1);
  });

  it('any other refusal keeps the words of the server, and Retry loads the list', async () => {
    await openPage(
      { status: 500, body: { error: 'Internal error' } },
      { status: 200, body: { sort: 'rating', items: [topMovieItem({ title: 'First Film' })] } },
    );
    expect(screen.queryByText('Internal error')).not.toBeNull();
    expect(button('Sign in')).toBeNull();

    fireEvent.click(button('Retry')!);

    expect(await screen.findByText('First Film')).toBeTruthy();
    expect(button('Retry')).toBeNull();
  });

  it.each<[string, Reply]>([
    ['the page of a proxy', new Response('<html>502 Bad Gateway</html>', { status: 502 })],
    ['no answer at all', 'network-error'],
    ['an answer that cannot be read', new Response('<html></html>', { status: 200 })],
  ])('%s: a neutral sentence, without the technical reason', async (_name, reply) => {
    await openPage(reply);

    expect(screen.queryByText('Please try again.')).not.toBeNull();
    expect(button('Retry')).not.toBeNull();
  });
});
