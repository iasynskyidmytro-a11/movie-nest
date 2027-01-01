import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Repetitions } from "@/lib/monitoring/repetitions";

/** Which lines of the log are written when a failure repeats itself: docs/MONITORING.md. */

const MINUTE = 60_000;
let repetitions: Repetitions;
const written = (times: number, text = "a failed", stack?: string) =>
    Array.from({ length: times }, () => repetitions.mayWrite(text, stack)).filter(Boolean).length;

beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1) });
    repetitions = new Repetitions();
});
afterEach(() => { vi.useRealTimers(); });

describe("the lines of a failure that repeats itself", () => {
    it("10,000 equal ones: three in full, then one with the number of the others", () => {
        expect(written(10_000)).toBe(3);

        expect(repetitions.takeSummaries()).toEqual(["a failed - 9997 more since the last line about it"]);
        expect(repetitions.takeSummaries()).toEqual([]);
    });

    it("a new stack is worth a line, up to five of them", () => {
        expect(written(4, "a failed", "one")).toBe(3);

        for (const stack of ["two", "three", "four", "five"]) expect(written(2, "a failed", stack)).toBe(1);
        expect(written(2, "a failed", "six")).toBe(0);
    });

    it("another failure is told apart", () => {
        written(10);

        expect(written(1, "b failed")).toBe(1);
    });

    it("told anew after 60 minutes of silence, not before, and not while a number is still to be written", () => {
        written(10);
        vi.advanceTimersByTime(60 * MINUTE);
        expect(written(1)).toBe(0);

        repetitions.takeSummaries();
        vi.advanceTimersByTime(60 * MINUTE - 1);
        expect(written(1)).toBe(0);

        repetitions.takeSummaries();
        vi.advanceTimersByTime(60 * MINUTE);
        expect(written(10)).toBe(3);
    });

    it("more than 200 different failures share the lines of one, and all are counted", () => {
        for (let i = 0; i < 200; i++) expect(written(1, `${i} failed`)).toBe(1);

        const more = Array.from({ length: 1000 }, (_, i) => written(1, `${200 + i} failed`)).filter(Boolean).length;

        expect(more).toBe(3);
        expect(repetitions.takeSummaries()).toEqual(["[monitoring] more than 200 different failures - 997 more since the last line about it"]);
    });

    it("a failure that is silent for an hour makes place for another", () => {
        for (let i = 0; i < 200; i++) written(1, `${i} failed`);
        vi.advanceTimersByTime(60 * MINUTE);
        repetitions.takeSummaries();

        for (let i = 0; i < 200; i++) expect(written(5, `new ${i} failed`)).toBe(3);
    });
});
