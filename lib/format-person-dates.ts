/**
 * A person's dates on the People page: birth and death days in American
 * English ("November 27, 1964") and the age in whole years. Dates arrive as
 * calendar days, "YYYY-MM-DD", and are read as such - never through
 * `new Date(text)`, which would shift a day by the viewer's time zone.
 * `today` is passed in, as in `lib/format-last-active.ts`, so rendering
 * stays free of side inputs.
 */

type Day = { year: number; month: number; day: number };

/** A real calendar day, or null: "1964-00-00", February 30 and free text are not days. */
function parseDay(value: string | null | undefined): Day | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
        return null;
    }
    return { year, month, day };
}

const LONG_DATE = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
});

/** "1964-11-27" -> "November 27, 1964". A value that is not a calendar day is returned as it came. */
export function formatPersonDate(value: string): string {
    const parsed = parseDay(value);
    if (!parsed) return value;
    return LONG_DATE.format(new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)));
}

/**
 * The catalog sometimes has no day of death for a person who died long
 * ago. An age above this, counted to today, is not shown.
 */
const OLDEST_LIVING_AGE = 120;

/**
 * Whole years from the birthday to `today` (the viewer's own calendar day) -
 * or to the day of death, for a person who has one. Null when it cannot be
 * told: a date is missing or is not a calendar day, the end lies before the
 * birthday, or a person without a day of death would be older than anybody
 * alive.
 */
export function personAge(birthday: string | null, deathday: string | null, today: Date): number | null {
    const born = parseDay(birthday);
    if (!born) return null;

    let end: Day;
    if (deathday) {
        const died = parseDay(deathday);
        if (!died) return null;
        end = died;
    } else {
        end = { year: today.getFullYear(), month: today.getMonth() + 1, day: today.getDate() };
    }

    const birthdayReached = end.month > born.month || (end.month === born.month && end.day >= born.day);
    const age = end.year - born.year - (birthdayReached ? 0 : 1);
    if (age < 0) return null;
    if (!deathday && age > OLDEST_LIVING_AGE) return null;
    return age;
}
