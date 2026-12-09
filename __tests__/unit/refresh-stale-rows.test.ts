import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/prisma', () => ({
  prisma: {
    mediaItem: {
      findMany: vi.fn(),
    },
  },
}));

import {
  parsePositiveInt,
  parseArgs,
  selectStaleRows,
} from '@/scripts/refresh-stale-rows';
import { prisma } from '@/lib/prisma';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('parsePositiveInt', () => {
  it('parses valid positive integers', () => {
    expect(parsePositiveInt('1', '--limit')).toBe(1);
    expect(parsePositiveInt('100', '--limit')).toBe(100);
    expect(parsePositiveInt('99999', '--limit')).toBe(99999);
  });

  it('rejects zero (must be strictly positive)', () => {
    expect(() => parsePositiveInt('0', '--limit')).toThrow('positive integer');
  });

  it('rejects negative numbers', () => {
    expect(() => parsePositiveInt('-5', '--limit')).toThrow('positive integer');
  });

  it('rejects non-numeric strings', () => {
    expect(() => parsePositiveInt('abc', '--older-than')).toThrow('positive integer');
    expect(() => parsePositiveInt('', '--limit')).toThrow('positive integer');
  });

  it('includes the flag name in the error for diagnosability', () => {
    expect(() => parsePositiveInt('xyz', '--older-than')).toThrow('--older-than');
    expect(() => parsePositiveInt('xyz', '--limit')).toThrow('--limit');
  });
});

describe('parseArgs', () => {
  it('returns sensible defaults when no flags passed', () => {
    const args = parseArgs(['node', 'script']);
    expect(args.type).toBeUndefined();
    expect(args.olderThan).toBeUndefined();
    expect(args.limit).toBeUndefined();
    expect(args.dryRun).toBe(false);
    expect(args.verbose).toBe(false);
  });

  it('parses all flags together', () => {
    const args = parseArgs([
      'node', 'script',
      '--type=tv',
      '--older-than=90',
      '--limit=200',
      '--dry-run',
      '--verbose',
    ]);
    expect(args.type).toBe('tv');
    expect(args.olderThan).toBe(90);
    expect(args.limit).toBe(200);
    expect(args.dryRun).toBe(true);
    expect(args.verbose).toBe(true);
  });

  it('rejects invalid --type', () => {
    expect(() => parseArgs(['node', 'script', '--type=person'])).toThrow('movie');
  });

  it('rejects invalid --older-than (validated through parsePositiveInt)', () => {
    expect(() => parseArgs(['node', 'script', '--older-than=0'])).toThrow('positive');
  });

  it('rejects invalid --limit', () => {
    expect(() => parseArgs(['node', 'script', '--limit=-1'])).toThrow('positive');
  });

  it('rejects unknown args', () => {
    expect(() => parseArgs(['node', 'script', '--bogus'])).toThrow('Unknown arg');
  });
});

describe('selectStaleRows', () => {
  it('always filters tmdbDeletedAt: null (skips already soft-deleted rows)', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);

    await selectStaleRows({ dryRun: false, verbose: false });

    const call = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!;
    expect(call.where).toMatchObject({ tmdbDeletedAt: null });
  });

  it('orders by tmdbSyncedAt ASC NULLS FIRST (never-synced first)', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);

    await selectStaleRows({ dryRun: false, verbose: false });

    const call = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!;
    expect(call.orderBy).toEqual({
      tmdbSyncedAt: { sort: 'asc', nulls: 'first' },
    });
  });

  it('adds mediaType filter when --type is set', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);

    await selectStaleRows({ type: 'movie', dryRun: false, verbose: false });

    const call = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!;
    expect(call.where).toMatchObject({
      tmdbDeletedAt: null,
      mediaType:     'movie',
    });
  });

  it('adds OR { tmdbSyncedAt: null OR < cutoff } when --older-than is set', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);
    const t0 = Date.now();

    await selectStaleRows({ olderThan: 90, dryRun: false, verbose: false });

    const call = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!;
    const where = call.where as any;
    expect(where.tmdbDeletedAt).toBeNull();
    expect(where.OR).toBeDefined();
    expect(where.OR).toHaveLength(2);
    expect(where.OR[0]).toEqual({ tmdbSyncedAt: null });
    expect(where.OR[1].tmdbSyncedAt.lt).toBeInstanceOf(Date);
    // Cutoff should be ~90 days before now (within ±1 second of test execution)
    const cutoff = (where.OR[1].tmdbSyncedAt.lt as Date).getTime();
    const expected = t0 - 90 * 86_400_000;
    expect(Math.abs(cutoff - expected)).toBeLessThan(1000);
  });

  it('passes Prisma `take` when --limit is set', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);

    await selectStaleRows({ limit: 50, dryRun: false, verbose: false });

    const call = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!;
    expect(call.take).toBe(50);
  });

  it('omits `take` when --limit is not set (refresh all rows)', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);

    await selectStaleRows({ dryRun: false, verbose: false });

    const call = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!;
    expect(call.take).toBeUndefined();
  });

  it('combines multiple filters into one query', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);

    await selectStaleRows({
      type:      'tv',
      olderThan: 30,
      limit:     100,
      dryRun:    false,
      verbose:   false,
    });

    expect(prisma.mediaItem.findMany).toHaveBeenCalledTimes(1);
    const call = vi.mocked(prisma.mediaItem.findMany).mock.calls[0][0]!;
    expect(call.where).toMatchObject({
      tmdbDeletedAt: null,
      mediaType:     'tv',
    });
    expect((call.where as any).OR).toBeDefined();
    expect(call.take).toBe(100);
  });

  it('returns empty array when no rows match', async () => {
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue([] as any);

    const rows = await selectStaleRows({ dryRun: false, verbose: false });

    expect(rows).toEqual([]);
  });

  it('returns matched rows as-is from Prisma', async () => {
    const fakeRows = [
      { tmdbId: 1, mediaType: 'movie', title: 'A', tmdbSyncedAt: null },
      { tmdbId: 2, mediaType: 'movie', title: 'B', tmdbSyncedAt: new Date('2026-01-01') },
    ];
    vi.mocked(prisma.mediaItem.findMany).mockResolvedValue(fakeRows as any);

    const rows = await selectStaleRows({ dryRun: false, verbose: false });

    expect(rows).toEqual(fakeRows);
  });
});
