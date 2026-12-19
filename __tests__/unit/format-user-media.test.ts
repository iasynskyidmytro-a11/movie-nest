import { describe, it, expect } from 'vitest';
import { formatUserMedia, formatUserMediaSlim, type UserMediaWithMediaItem } from '@/lib/format-user-media';

// A library row with its title. The mappers read only the fields they
// project, and these tests are about the two dates of the row, so the title
// is its identity and nothing else - hence the cast.
function buildRow(dates: { createdAt?: Date; bucketEnteredAt?: Date | null } = {}) {
  return {
    inWatchList:     true,
    inWishList:      false,
    createdAt:       new Date('2026-04-01T00:00:00.000Z'),
    bucketEnteredAt: null,
    ...dates,
    mediaItem: { tmdbId: 603, mediaType: 'movie', title: 'The Matrix' },
  } as UserMediaWithMediaItem;
}

describe('formatUserMediaSlim — bucketEnteredAt', () => {
  it('serializes a non-null bucketEnteredAt to ISO string', () => {
    const ts = new Date('2026-05-05T12:34:56.789Z');
    const out = formatUserMediaSlim(buildRow({ bucketEnteredAt: ts }));

    expect(out.bucketEnteredAt).toBe('2026-05-05T12:34:56.789Z');
  });

  it('falls back to empty string when bucketEnteredAt is null (legacy row)', () => {
    const out = formatUserMediaSlim(buildRow({ bucketEnteredAt: null }));

    expect(out.bucketEnteredAt).toBe('');
  });

  it('always serializes createdAt to ISO regardless of bucketEnteredAt', () => {
    const created = new Date('2026-04-01T08:00:00.000Z');
    const out = formatUserMediaSlim(
      buildRow({ createdAt: created, bucketEnteredAt: null }),
    );

    expect(out.createdAt).toBe('2026-04-01T08:00:00.000Z');
  });
});

describe('formatUserMedia (full payload) — bucketEnteredAt', () => {
  it('passes the Date through unchanged (Next handles serialization)', () => {
    const ts = new Date('2026-05-05T12:34:56.789Z');
    const out = formatUserMedia(buildRow({ bucketEnteredAt: ts }));

    expect(out.bucketEnteredAt).toBe(ts);
  });

  it('returns null when the column is null', () => {
    const out = formatUserMedia(buildRow({ bucketEnteredAt: null }));

    expect(out.bucketEnteredAt).toBeNull();
  });
});
