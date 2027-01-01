import { randomUUID } from "node:crypto";
import type { CounterName } from "@/lib/monitoring/counter-names";

/** A row of MonitoringCounter with a running total: see prisma/schema.prisma. */
export type TotalRow = { period: "hour" | "total"; name: string; series: string; startsAt: number; value: number };

const HOUR_MS = 60 * 60 * 1000;
const HOURS_KEPT = 48;

/**
 * The counters of one process. Each runs from the start of the process and is
 * never set back, and what is written is its value at the end of an hour. So a
 * write whose outcome is not known is repeated as it is, and one that arrives late
 * changes nothing.
 */
export class Counters {
    /** Two starts of the process must not write into each other's rows. */
    private readonly series = randomUUID();
    private readonly totals = new Map<CounterName, number>();
    /** What the database does not have yet, the oldest hour first. */
    private readonly unwritten = new Map<number, Map<CounterName, number>>();
    /** The last row of each counter that the database is known to have had. */
    private readonly stored = new Map<string, TotalRow>();
    private hour = 0;

    count(name: CounterName): void {
        // A clock that is set back does not go back to an hour before: the values
        // of a counter have to grow from hour to hour.
        this.hour = Math.max(this.hour, Math.floor(Date.now() / HOUR_MS) * HOUR_MS);
        const total = (this.totals.get(name) ?? 0) + 1;
        this.totals.set(name, total);
        let values = this.unwritten.get(this.hour);
        if (values === undefined) {
            values = new Map();
            this.unwritten.set(this.hour, values);
            this.handOnOldHours();
        }
        values.set(name, total);
    }

    /**
     * The totals of an hour that is 48 hours back go into the next one, unless that has
     * a later total already. The sum stays right; that it belonged to the hour before is
     * lost.
     *
     * By their age and not by their number: when the computer was asleep, the hour
     * before can be months back. A row that late could be missing in its day, which is
     * not worked out any more (`LATE_DAYS` in lib/monitoring/store.ts).
     */
    private handOnOldHours(): void {
        const hours = [...this.unwritten];
        for (const [i, [startsAt, values]] of hours.entries()) {
            if (startsAt > this.hour - HOURS_KEPT * HOUR_MS) return;
            const [, next] = hours[i + 1];
            for (const [name, total] of values) if (!next.has(name)) next.set(name, total);
            this.unwritten.delete(startsAt);
        }
    }

    /**
     * What is to be written. The first row of an hour takes the one before it along,
     * the one it is counted from: while this process could not reach the database,
     * another one may have deleted that as the row of a process that has ended.
     */
    rows(): TotalRow[] {
        const rows = [...this.unwritten].flatMap(([startsAt, values]) =>
            [...values].map(([name, value]) => ({ period: "hour" as const, name, series: this.series, startsAt, value })));
        const before = [...new Set(rows.map(({ name }) => name))]
            .flatMap((name) => this.stored.get(name) ?? [])
            .filter(({ name, startsAt }) => !this.unwritten.get(startsAt)?.has(name as CounterName));
        return [...before, ...rows];
    }

    get areWritten(): boolean {
        return this.unwritten.size === 0;
    }

    /** The database has these rows. What was counted meanwhile stays to be written. */
    written(rows: readonly TotalRow[]): void {
        for (const row of rows) {
            const { period, name, startsAt, value } = row;
            if (period !== "hour") continue;
            this.stored.set(name, row);
            const values = this.unwritten.get(startsAt);
            if (values?.get(name as CounterName) !== value) continue;
            values.delete(name as CounterName);
            if (values.size === 0) this.unwritten.delete(startsAt);
        }
    }
}
