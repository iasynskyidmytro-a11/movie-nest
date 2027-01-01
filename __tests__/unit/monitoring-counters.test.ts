import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { COUNTER_NAMES, type CounterName } from "@/lib/monitoring/counter-names";
import { Counters, type TotalRow } from "@/lib/monitoring/counters";

/**
 * The running totals of a process. The database here is the rule that the real one
 * is given: a row keeps the larger value (`monitoring-postgres.test.ts`).
 */

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2030, 0, 1);
const [A, B] = ["tmdb.calls", "mail.sent"] as const satisfies readonly CounterName[];

beforeEach(() => { vi.useFakeTimers({ now: START }); });
afterEach(() => { vi.useRealTimers(); });

/** Keeps the larger value of a row. */
class Table {
    readonly rows = new Map<string, TotalRow>();

    write(rows: readonly TotalRow[]): void {
        for (const row of rows) {
            const key = `${row.name} ${row.series} ${row.startsAt}`;
            if ((this.rows.get(key)?.value ?? 0) < row.value) this.rows.set(key, row);
        }
    }

    /** What each hour brought. */
    hours(name: CounterName): Map<number, number> {
        const hours = new Map<number, number>();
        const last = new Map<string, number>();
        for (const row of [...this.rows.values()].filter((one) => one.name === name).sort((a, b) => a.startsAt - b.startsAt)) {
            const increment = row.value - (last.get(row.series) ?? 0);
            expect(increment).toBeGreaterThanOrEqual(0);
            last.set(row.series, row.value);
            hours.set(row.startsAt, (hours.get(row.startsAt) ?? 0) + increment);
        }
        return hours;
    }

    sum = (name: CounterName) => [...this.hours(name).values()].reduce((sum, value) => sum + value, 0);
}

function count(counters: Counters, name: CounterName, times: number): void {
    for (let i = 0; i < times; i++) counters.count(name);
}

describe("the names", () => {
    it("there are not more than the memory is reckoned for, and none twice", () => {
        expect(COUNTER_NAMES.length).toBeLessThanOrEqual(100);
        expect(new Set(COUNTER_NAMES).size).toBe(COUNTER_NAMES.length);
        expect(COUNTER_NAMES.filter((name) => !/^[a-z_]+(?:\.[a-z0-9_]+)+$/.test(name))).toEqual([]);
    });
});

describe("the counters of a process", () => {
    it("a row is the total since the start of the process at the end of an hour", () => {
        const counters = new Counters();
        count(counters, A, 3);
        vi.setSystemTime(START + HOUR);
        count(counters, A, 2);
        count(counters, B, 1);

        expect(counters.rows()).toEqual([
            { period: "hour", name: A, series: expect.any(String), startsAt: START, value: 3 },
            { period: "hour", name: A, series: expect.any(String), startsAt: START + HOUR, value: 5 },
            { period: "hour", name: B, series: expect.any(String), startsAt: START + HOUR, value: 1 },
        ]);
    });

    it("what is written is not written again, and what was counted meanwhile stays", () => {
        const counters = new Counters();
        count(counters, A, 3);
        count(counters, B, 1);
        const rows = counters.rows();
        count(counters, A, 1);

        counters.written(rows);

        expect(counters.rows()).toEqual([expect.objectContaining({ name: A, value: 4 })]);
    });

    it("another start of the process in the same hour counts in rows of its own", () => {
        const table = new Table();
        for (const times of [3, 2]) {
            const counters = new Counters();
            count(counters, A, times);
            table.write(counters.rows());
        }

        expect(table.rows.size).toBe(2);
        expect(table.sum(A)).toBe(5);
    });

    it("a clock that is set back does not give a smaller total to a later hour", () => {
        const counters = new Counters();
        count(counters, A, 3);
        vi.setSystemTime(START - 2 * HOUR);
        count(counters, A, 2);

        expect(counters.rows()).toEqual([expect.objectContaining({ startsAt: START, value: 5 })]);
    });

    it("60 hours without a database: 48 are kept, the sum is right, and the oldest hour kept has what those before it brought", () => {
        const counters = new Counters();
        for (let hour = 0; hour < 60; hour++) {
            vi.setSystemTime(START + hour * HOUR);
            count(counters, A, 10);
            // One that moved in the first hour alone.
            if (hour === 0) count(counters, B, 7);
        }
        const table = new Table();
        table.write(counters.rows());

        expect(table.hours(A).size).toBe(48);
        expect(table.hours(A).get(START + 12 * HOUR)).toBe(130);
        expect([...table.hours(A).values()].slice(1)).toEqual(Array(47).fill(10));
        expect(table.sum(A)).toBe(600);
        expect(table.hours(B)).toEqual(new Map([[START + 12 * HOUR, 7]]));
    });
});

describe("a process that could not write for a long time", () => {
    it("the first row of an hour takes the one before it along, as the database had it; the rows after it do not", () => {
        const counters = new Counters();
        count(counters, A, 500);
        counters.written(counters.rows());
        vi.setSystemTime(START + HOUR);
        count(counters, A, 1);
        const rows = counters.rows();

        expect(rows.map(({ startsAt, value }) => [startsAt, value])).toEqual([[START, 500], [START + HOUR, 501]]);

        counters.written(rows);
        count(counters, A, 1);
        expect(counters.rows().map(({ startsAt, value }) => [startsAt, value])).toEqual([[START + HOUR, 502]]);
    });

    it("asleep for ten days: what was not written goes to the hour of the return, and no row is older than the days that are worked out again", () => {
        const counters = new Counters();
        const table = new Table();
        const write = () => { const rows = counters.rows(); table.write(rows); counters.written(rows); };
        count(counters, A, 5);
        write();
        count(counters, A, 7);
        count(counters, B, 4);
        const back = START + 10 * 24 * HOUR;
        vi.setSystemTime(back);
        count(counters, A, 1);
        write();

        expect(table.hours(A)).toEqual(new Map([[START, 5], [back, 8]]));
        expect(table.hours(B)).toEqual(new Map([[back, 4]]));
    });
});

describe("random failures", () => {
    /** Always the same numbers for a seed: mulberry32. */
    function random(seed: number): () => number {
        let state = seed;
        return () => {
            state = (state + 0x6d2b79f5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    it("500 histories of refused, unanswered and late writings, of outages and restarts: every sum is right", () => {
        for (let seed = 1; seed <= 500; seed++) {
            const next = random(seed);
            const table = new Table();
            const late: TotalRow[][] = [];
            const counted = { [A]: 0, [B]: 0 };
            let counters = new Counters();
            let now = START;
            for (let step = 0; step < 120; step++) {
                now += Math.floor(next() * (next() < 0.05 ? 60 : 3) * HOUR);
                vi.setSystemTime(now);
                for (const name of [A, B]) {
                    const times = Math.floor(next() * 4);
                    counted[name] += times;
                    count(counters, name, times);
                }
                const rows = counters.rows();
                const outcome = next();
                if (outcome < 0.4) { table.write(rows); counters.written(rows); }
                else if (outcome < 0.55) table.write(rows);         // carried out, the answer is lost
                else if (outcome < 0.7) late.push(rows);            // carried out much later, or never
                if (next() < 0.2 && late.length > 0) table.write(late.splice(Math.floor(next() * late.length), 1)[0]);
                if (next() < 0.03) { table.write(counters.rows()); counters = new Counters(); }
            }
            table.write(counters.rows());
            for (const rows of late) table.write(rows);

            expect([seed, table.sum(A), table.sum(B)]).toEqual([seed, counted[A], counted[B]]);
        }
    });
});
