import type { SortKey, TopMovieItem } from './top-movie-card';

const oneDecimal = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** "38.1K", "936.5M", "2.0B"; a number below a thousand stays whole. */
function short(value: number): string {
  const whole = Math.round(value);
  return whole < 1000 ? String(whole) : oneDecimal.format(whole);
}

// The number that a top goes by, for a row or a tile: "38.1K votes", "$2.9B",
// "+$2.7B", "+1.1K%". "" when it is not known, and for Top Rated, whose rating
// every surface shows in its own way.
export function formatRankedBy(
  sort: SortKey,
  { voteCount, budget, revenue }: Pick<TopMovieItem, 'voteCount' | 'budget' | 'revenue'>,
): string {
  if (sort === 'votes') return voteCount == null ? '' : `${short(voteCount)} votes`;
  if (sort === 'revenue') return revenue ? `$${short(revenue)}` : '';
  if (sort === 'rating' || !budget || revenue == null) return '';
  const profit = revenue - budget;
  return sort === 'profit' ? `+$${short(profit)}` : `+${short((profit / budget) * 100)}%`;
}

// Box office always in billions, for the list, so the column reads
// as one scale: $2.9B, $0.8B. One decimal; a smaller sum gets as many as its
// first digit needs ($0.05B, $0.003B) - by-year tops of old years reach down
// to a few million. "" for missing or non-positive values.
export function formatRevenueBillions(value: number | null): string {
  if (value == null || value <= 0) return '';
  const billions = value / 1_000_000_000;
  // Decimals from the sum rounded to its first digit, so $96M is $0.1B, not $0.10B.
  const decimals = Math.max(1, -Math.floor(Math.log10(Number(billions.toPrecision(1)))));
  return `$${billions.toFixed(decimals)}B`;
}
