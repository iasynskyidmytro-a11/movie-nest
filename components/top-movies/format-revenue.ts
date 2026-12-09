// Compact USD formatter for the box-office card line. Returns "" for missing
// or non-positive values so the caller can fall back to a label
// ("Box Office") for old or yet-to-backfill rows.
export function formatRevenue(value: number | null): string {
  if (value == null || value <= 0) return '';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

// Box office always in billions, for the Top 100 list, so the column reads
// as one scale: $2.9B, $0.8B. One decimal; a smaller sum gets as many as its
// first digit needs ($0.05B, $0.003B) - by-year tops of old years reach down
// to a few million. Same "" for missing or non-positive values.
export function formatRevenueBillions(value: number | null): string {
  if (value == null || value <= 0) return '';
  const billions = value / 1_000_000_000;
  // Decimals from the sum rounded to its first digit, so $96M is $0.1B, not $0.10B.
  const decimals = Math.max(1, -Math.floor(Math.log10(Number(billions.toPrecision(1)))));
  return `$${billions.toFixed(decimals)}B`;
}
