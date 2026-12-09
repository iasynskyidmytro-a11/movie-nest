import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isCreditsStale, isDetailsStale } from '@/lib/person-cache';

const NOW = new Date('2026-05-10T12:00:00Z').getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000);

describe('isDetailsStale', () => {
  it('null syncedAt → stale', () => {
    expect(isDetailsStale({ detailsSyncedAt: null })).toBe(true);
  });

  it('within 90d → fresh', () => {
    expect(isDetailsStale({ detailsSyncedAt: daysAgo(89) })).toBe(false);
  });

  it('beyond 90d → stale', () => {
    expect(isDetailsStale({ detailsSyncedAt: daysAgo(91) })).toBe(true);
  });
});

describe('isCreditsStale — two-tier TTL by popularity', () => {
  it('null syncedAt → stale (regardless of popularity)', () => {
    expect(isCreditsStale({ creditsSyncedAt: null, popularity: 99 })).toBe(true);
    expect(isCreditsStale({ creditsSyncedAt: null, popularity: null })).toBe(true);
  });

  describe('hot tier (popularity >= 5) — 30d TTL', () => {
    it('synced 29 days ago → fresh', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(29), popularity: 5.0 }),
      ).toBe(false);
    });

    it('synced 31 days ago → stale', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(31), popularity: 5.0 }),
      ).toBe(true);
    });

    it('high-popularity actor synced 31 days ago → stale', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(31), popularity: 50 }),
      ).toBe(true);
    });
  });

  describe('cold tier (popularity < 5 or null) — 90d TTL', () => {
    it('low-popularity actor synced 31 days ago → still fresh (under 90d cap)', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(31), popularity: 4.9 }),
      ).toBe(false);
    });

    it('null-popularity actor synced 31 days ago → still fresh', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(31), popularity: null }),
      ).toBe(false);
    });

    it('low-popularity actor synced 89 days ago → fresh', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(89), popularity: 1 }),
      ).toBe(false);
    });

    it('low-popularity actor synced 91 days ago → stale', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(91), popularity: 1 }),
      ).toBe(true);
    });

    it('null-popularity actor synced 91 days ago → stale', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(91), popularity: null }),
      ).toBe(true);
    });
  });

  describe('threshold boundary', () => {
    it('popularity exactly 5 with 31-day-old credits → stale (hot tier)', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(31), popularity: 5 }),
      ).toBe(true);
    });

    it('popularity 4.99 with 31-day-old credits → fresh (cold tier)', () => {
      expect(
        isCreditsStale({ creditsSyncedAt: daysAgo(31), popularity: 4.99 }),
      ).toBe(false);
    });
  });
});
