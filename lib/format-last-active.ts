/**
 * "Last active ..." for the session list in Settings. Deliberately coarse:
 * the stored time is written at most once per five minutes per session
 * (`lib/auth/sessions.ts`), so the last ten minutes are "Active now".
 * `now` is passed in (the moment the list loaded), which keeps rendering
 * free of side inputs and makes this testable.
 */

const MINUTE = 60 * 1000;
const HOUR   = 60 * MINUTE;
const DAY    = 24 * HOUR;

const ACTIVE_NOW_WITHIN_MS = 10 * MINUTE;

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Whole calendar days between the two moments, in the viewer's own time zone. */
const calendarDaysBetween = (earlier: Date, later: Date) => Math.round((startOfDay(later) - startOfDay(earlier)) / DAY);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function formatLastActive(lastActiveAt: Date | string, now: Date): string {
    const then = lastActiveAt instanceof Date ? lastActiveAt : new Date(lastActiveAt);
    if (Number.isNaN(then.getTime())) return "Last active time unknown";

    const elapsed = now.getTime() - then.getTime();
    // Also covers a time slightly in the future (two clocks never agree).
    if (elapsed < ACTIVE_NOW_WITHIN_MS) return "Active now";
    if (elapsed < HOUR) return `Last active ${plural(Math.floor(elapsed / MINUTE), "minute")} ago`;
    if (elapsed < DAY) return `Last active ${plural(Math.floor(elapsed / HOUR), "hour")} ago`;

    const days = calendarDaysBetween(then, now);
    if (days <= 1) return "Last active yesterday";
    if (days < 7) return `Last active ${days} days ago`;

    const sameYear = then.getFullYear() === now.getFullYear();
    const date = new Intl.DateTimeFormat("en-US", {
        month: "short",
        day:   "numeric",
        ...(sameYear ? {} : { year: "numeric" }),
    }).format(then);
    return `Last active on ${date}`;
}

/** The exact moment, for a tooltip: "Nov 26, 2026, 6:05 PM". */
export function formatExactTime(value: Date | string): string {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(date);
}
