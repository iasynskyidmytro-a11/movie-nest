import { beforeEach, describe, expect, it, vi } from 'vitest';

// Whose turn it is to read a library list. What a list holds is shown on a real
// database, in `__tests__/postgres/library-list-postgres.test.ts`.

const database = vi.hoisted(() => ({
  /** The reads that were begun and not ended yet, oldest first. */
  running: [] as Array<{ end: (rows: object[]) => void; fail: (error: Error) => void }>,
  begun: 0,
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: () => new Promise((end, fail) => {
      database.begun++;
      database.running.push({ end, fail });
    }),
  },
}));

vi.mock('@/lib/auth/require-user', () => ({ requireUserId: async () => 'ann' }));
vi.mock('@/components/dashboard-wrapper', () => ({ DashboardWrapper: () => null }));

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const begunAfter = async (action: () => void = () => {}) => {
  action();
  await settled();
  return database.begun;
};

/** How many people have a queue of their own in the memory of the server. */
const ownQueues = () =>
  (globalThis as unknown as Record<symbol, { own: Map<string, unknown> }>)[Symbol.for('movienest.libraryList.queues')].own.size;

beforeEach(() => {
  Object.assign(database, { running: [], begun: 0 });
});

describe('readLibraryList', () => {
  it('reads one list at a time, over both pages and every copy of the module', async () => {
    // /nest and /wishlist are two bundles, each with a copy of its own.
    const nest = await import('@/lib/library-list');
    vi.resetModules();
    const wishlist = await import('@/lib/library-list');
    expect(wishlist.readLibraryList).not.toBe(nest.readLibraryList);

    const ended: string[] = [];
    const reads = [
      nest.readLibraryList('ann', { inWishList: false }).then(() => ended.push('ann, Nest')),
      wishlist.readLibraryList('bob', { inWishList: true }).then(() => ended.push('bob, Planned')),
      wishlist.readLibraryList('ann', { inWishList: true }).then(() => ended.push('ann, Planned')),
    ];

    expect(await begunAfter()).toBe(1);
    expect(await begunAfter(() => database.running[0].end([]))).toBe(2);
    expect(await begunAfter(() => database.running[1].end([]))).toBe(3);
    database.running[2].end([]);
    await Promise.all(reads);
    expect(ended).toEqual(['ann, Nest', 'bob, Planned', 'ann, Planned']);
    expect(ownQueues()).toBe(0);
  });

  it('is what /nest and /wishlist read their lists with: of the two, opened at once, one waits for the other', async () => {
    const pages = [await import('@/app/(app)/nest/page'), await import('@/app/(app)/wishlist/page')].map((page) => page.default());

    expect(await begunAfter()).toBe(1);
    expect(await begunAfter(() => database.running[0].end([]))).toBe(2);
    database.running[1].end([]);

    expect((await Promise.all(pages)).map((page): unknown => page.props)).toEqual([{ media: [], mode: 'nest' }, { media: [], mode: 'wishlist' }]);
  });

  it('lets nobody wait behind the many reads of another person, and keeps the queue of a person only while it is used', async () => {
    const { readLibraryList } = await import('@/lib/library-list');
    const ended: string[] = [];
    const ask = (who: string, name = who) => readLibraryList(who, { inWishList: false }).then(() => ended.push(name), () => ended.push(`${name} failed`));
    const end = () => begunAfter(() => database.running.at(-1)!.end([]));

    const reads = [1, 2, 3].map((n) => ask('ann', `ann ${n}`));
    await settled();
    reads.push(ask('bob'), ask('cat'));
    expect(ownQueues()).toBe(3);

    await end();                                                              // ann 1
    await end();                                                              // bob
    expect([ended, ownQueues()]).toEqual([['ann 1', 'bob'], 2]);
    await end();                                                              // cat
    expect(ownQueues()).toBe(1);
    await begunAfter(() => database.running.at(-1)!.fail(new Error('gone'))); // ann 2
    expect(ownQueues()).toBe(1);
    reads.push(ask('ann', 'ann 4'));
    await end();                                                              // ann 3
    await end();                                                              // ann 4
    await Promise.all(reads);

    expect(ended).toEqual(['ann 1', 'bob', 'cat', 'ann 2 failed', 'ann 3', 'ann 4']);
    expect([database.begun, ownQueues()]).toEqual([6, 0]);
  });

  it('gives its turn on when a read fails, and the failure to the page that asked', async () => {
    const { readLibraryList } = await import('@/lib/library-list');
    const failing = readLibraryList('ann', { inWishList: false });
    failing.catch(() => {});
    const next = readLibraryList('bob', { inWishList: false });
    expect(await begunAfter()).toBe(1);

    database.running[0].fail(new Error('the database is gone'));

    await expect(failing).rejects.toThrow('the database is gone');
    expect(await begunAfter()).toBe(2);
    database.running[1].end([]);
    await expect(next).resolves.toEqual([]);
  });

  it('gives its turn on after 30 seconds without an answer, and a late answer changes nothing', async () => {
    vi.useFakeTimers();
    try {
      const { readLibraryList } = await import('@/lib/library-list');
      const silent = readLibraryList('ann', { inWishList: false });
      const refused = expect(silent).rejects.toThrow('was not read in 30000 ms');
      const next = readLibraryList('bob', { inWishList: false });

      await vi.advanceTimersByTimeAsync(29_999);
      expect(database.begun).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await refused;
      expect(database.begun).toBe(2);

      database.running[0].fail(new Error('the connection was closed'));
      database.running[1].end([]);
      await expect(next).resolves.toEqual([]);
      expect([vi.getTimerCount(), ownQueues()]).toEqual([0, 0]);
    } finally {
      vi.useRealTimers();
    }
  });
});
