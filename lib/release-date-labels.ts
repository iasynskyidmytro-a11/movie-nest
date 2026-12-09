// Labels for a film that is not out yet: its release date ("18 Dec 2026")
// and the time left ("in 16 days"). Shared by the /franchises pane and the
// DeepDive franchise window, which both list a franchise's coming films.
// Dates are TMDb's `YYYY-MM-DD`; anything else (none, malformed) means the
// date is not announced yet.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const RELEASE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function formatReleaseDate(iso: string | null): string {
  if (!iso || !RELEASE_DATE_RE.test(iso)) return 'Date TBA';
  return `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
}

// "in 15 days" / "in 13 months" / "in 2 years" - from today, in UTC like
// the server's released / not-released split.
export function releaseCountdown(iso: string | null): string {
  if (!iso || !RELEASE_DATE_RE.test(iso)) return 'TBA';
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  const days = Math.round((Date.parse(iso) - today) / 86_400_000);
  if (days <= 1) return days <= 0 ? 'today' : 'tomorrow';
  if (days < 60) return `in ${days} days`;
  if (days < 365) return `in ${Math.round(days / 30)} months`;
  const years = Math.round(days / 365);
  return `in ${years} year${years === 1 ? '' : 's'}`;
}
