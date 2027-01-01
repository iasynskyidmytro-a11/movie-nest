import { afterEach, beforeEach } from "vitest";
import { MONITOR, type Monitor, type ReportedError } from "@/lib/monitoring";

/**
 * A monitoring that only remembers what it is told, for the tests that ask what
 * the app counts. `writes` says whether a line of the log is written, `fails` that
 * the monitoring itself throws at every call.
 */
export function rememberEvents() {
    const events: string[] = [], lines: string[] = [], errors: ReportedError[] = [], fromTmdb: object[] = [], mailProblems: string[] = [];
    const answer = { writes: true, fails: false };
    const take = <T>(list: T[], one: T) => {
        if (answer.fails) throw new RangeError("FAKE, out of the monitoring");
        list.push(one);
        return answer.writes;
    };
    const monitor: Monitor = {
        count: (name) => { take(events, name); },
        line: (text) => take(lines, text),
        error: (error) => take(errors, error),
        tmdbFailed: (err) => { take(fromTmdb, err); },
        mailFailed: (problem) => { take(mailProblems, problem); },
        beginStop: () => {},
        stop: async () => {},
    };
    const holder = globalThis as unknown as Record<symbol, Monitor | undefined>;
    beforeEach(() => {
        for (const list of [events, lines, errors, fromTmdb, mailProblems]) list.length = 0;
        Object.assign(answer, { writes: true, fails: false });
        holder[MONITOR] = monitor;
    });
    afterEach(() => { delete holder[MONITOR]; });
    return {
        lines, errors, fromTmdb, mailProblems, answer,
        /** How often each event was counted whose name begins so. */
        counted: (...starts: string[]): Record<string, number> => {
            const counts: Record<string, number> = {};
            for (const name of events) if (starts.some((start) => name.startsWith(start))) counts[name] = (counts[name] ?? 0) + 1;
            return counts;
        },
        forget: () => { events.length = 0; },
    };
}
