import { describe, it, expect } from "vitest";
import { formatExactTime, formatLastActive } from "@/lib/format-last-active";

const MIN  = 60 * 1000;
const HOUR = 60 * MIN;

// Built from local parts, so the calendar-day rules hold in any time zone
// the tests run in. A Thursday, 15:00.
const NOW = new Date(2026, 10, 26, 15, 0, 0);
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const at  = (year: number, month: number, day: number, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute);

describe("formatLastActive", () => {
    it.each([
        ["this very moment",           0],
        ["a minute ago",               1 * MIN],
        ["five minutes ago (the write interval)", 5 * MIN],
        ["just under ten minutes ago", 10 * MIN - 1],
    ])("%s: Active now", (_name, elapsed) => {
        expect(formatLastActive(ago(elapsed), NOW)).toBe("Active now");
    });

    it("a time slightly in the future (two clocks never agree): Active now, not a negative number", () => {
        expect(formatLastActive(new Date(NOW.getTime() + 30 * 1000), NOW)).toBe("Active now");
    });

    it.each([
        [10 * MIN,          "Last active 10 minutes ago"],
        [10 * MIN + 59_000, "Last active 10 minutes ago"],
        [45 * MIN,          "Last active 45 minutes ago"],
        [HOUR - 1,          "Last active 59 minutes ago"],
    ])("minutes: %d ms ago -> %s", (elapsed, text) => {
        expect(formatLastActive(ago(elapsed), NOW)).toBe(text);
    });

    it.each([
        [HOUR,              "Last active 1 hour ago"],
        [HOUR + 59 * MIN,   "Last active 1 hour ago"],
        [2 * HOUR,          "Last active 2 hours ago"],
        [23 * HOUR + 59 * MIN, "Last active 23 hours ago"],
    ])("hours: %d ms ago -> %s", (elapsed, text) => {
        expect(formatLastActive(ago(elapsed), NOW)).toBe(text);
    });

    it("yesterday evening, less than a day ago: still counted in hours", () => {
        expect(formatLastActive(at(2026, 11, 25, 22, 0), NOW)).toBe("Last active 17 hours ago");
    });

    it("a full day or more, on the previous calendar day: yesterday", () => {
        expect(formatLastActive(at(2026, 11, 25, 15, 0), NOW)).toBe("Last active yesterday");
        expect(formatLastActive(at(2026, 11, 25, 0, 5), NOW)).toBe("Last active yesterday");
    });

    it.each([
        [at(2026, 11, 24, 23, 59), "Last active 2 days ago"],
        [at(2026, 11, 23, 9, 0),   "Last active 3 days ago"],
        [at(2026, 11, 20, 15, 0),  "Last active 6 days ago"],
    ])("earlier this week: counted in calendar days (%s -> %s)", (then, text) => {
        expect(formatLastActive(then, NOW)).toBe(text);
    });

    it("a week or more ago: the date, without the year while it is the same year", () => {
        expect(formatLastActive(at(2026, 11, 19, 15, 0), NOW)).toBe("Last active on Nov 19");
        expect(formatLastActive(at(2026, 11, 12, 8, 30), NOW)).toBe("Last active on Nov 12");
    });

    it("another year: the date with the year", () => {
        expect(formatLastActive(at(2025, 12, 30, 8, 30), new Date(2026, 0, 10, 12, 0))).toBe("Last active on Dec 30, 2025");
    });

    it("the day and month changing does not confuse 'yesterday'", () => {
        // 1 December, 00:30, last seen on 29 November 23:00: two calendar days back.
        expect(formatLastActive(at(2026, 11, 29, 23, 0), new Date(2026, 11, 1, 0, 30))).toBe("Last active 2 days ago");
        // ...and on 30 November at 00:10, a little over a day back: yesterday.
        expect(formatLastActive(at(2026, 11, 30, 0, 10), new Date(2026, 11, 1, 0, 30))).toBe("Last active yesterday");
    });

    it("takes the time as text too - that is how the API sends it", () => {
        expect(formatLastActive(ago(2 * HOUR).toISOString(), NOW)).toBe("Last active 2 hours ago");
    });

    it.each(["", "not a date", "2026-13-45T99:00:00Z"])("something that is not a time (%j): says so instead of showing nonsense", (value) => {
        expect(formatLastActive(value, NOW)).toBe("Last active time unknown");
    });

    it("never uses a long dash", () => {
        const samples = [0, 20 * MIN, 3 * HOUR, 30 * HOUR, 5 * 24 * HOUR, 40 * 24 * HOUR, 500 * 24 * HOUR];
        for (const elapsed of samples) {
            expect(formatLastActive(ago(elapsed), NOW)).not.toMatch(/[–—]/);
        }
    });
});

describe("formatExactTime", () => {
    it("a full date and time for the tooltip", () => {
        expect(formatExactTime(at(2026, 11, 26, 18, 5))).toMatch(/^Nov 26, 2026, 6:05\s?PM$/);
    });

    it("text in, same result", () => {
        const moment = at(2026, 11, 26, 18, 5);
        expect(formatExactTime(moment.toISOString())).toBe(formatExactTime(moment));
    });

    it("not a time: nothing, rather than 'Invalid Date'", () => {
        expect(formatExactTime("nope")).toBe("");
    });
});
