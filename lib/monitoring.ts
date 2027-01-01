import { errorKind } from "@/lib/error-kind";
import type { CacheKind, CacheResult, CounterName } from "@/lib/monitoring/counter-names";
import type { BuiltPlace } from "@/lib/source-position";

/**
 * All that the rest of the app knows of the monitoring: count an event, report an
 * error, ask whether a line of the log is written once more. How it works:
 * docs/MONITORING.md.
 *
 * It runs in the web server in production alone, where `startMonitoring`
 * (lib/monitoring/start.ts) puts the collector on `globalThis`: each bundle has a
 * copy of this module, and `server.js` is outside of all of them. In development,
 * in a test and in a script there is none: nothing is counted, and every line is
 * written.
 *
 * None of these calls waits for anything, and none throws, whatever is wrong with the
 * monitoring itself: a request, a mail or a limit must not end otherwise because of it.
 */

/** An error, in the words and places that `lib/error-details.ts` lets through. */
export type ReportedError = {
    /** What failed, in fixed words of the code: no id, nothing from a request. */
    operation:   string;
    kind:        string;
    description: string | null;
    query:       string | null;
    places:      readonly BuiltPlace[];
    /** The code that a page showed for it. */
    code:        string | null;
    err:         unknown;
};

/** What `server.js` uses of it as well: `count`, `line`, `beginStop` and `stop`. */
export interface Monitor {
    count(name: CounterName): void;
    line(text: string): boolean;
    error(error: ReportedError): boolean;
    tmdbFailed(err: object): void;
    /** `problem`: in words that may leave the app. */
    mailFailed(problem: string): void;
    /** The process has been told to stop: no work of its own begins any more. What comes until `stop` is collected. */
    beginStop(): void;
    /** Writes what is left, in a limited time. */
    stop(): Promise<void>;
}

export const MONITOR = Symbol.for("movienest.monitoring");

let failureIsSaid = false;

/** Asks the monitoring, when there is one. `otherwise`: the answer when there is none, and when it fails. */
function ask<T>(question: (monitor: Monitor) => T, otherwise: T): T {
    try {
        const monitor = (globalThis as unknown as Record<symbol, Monitor | undefined>)[MONITOR];
        return monitor === undefined ? otherwise : question(monitor);
    } catch (err) {
        // Once: what fails here fails with every request.
        if (!failureIsSaid) {
            failureIsSaid = true;
            console.error(`[monitoring] an event could not be taken, and what is counted is not complete from now on: ${errorKind(err)}`);
        }
        return otherwise;
    }
}

export function countEvent(name: CounterName): void {
    ask((monitor) => monitor.count(name), undefined);
}

export function countCacheRead(kind: CacheKind, result: CacheResult): void {
    countEvent(`cache.${kind}.${result}`);
}

/** Whether a line is written. The first ones like it are; after them their number is, once a minute. */
export function mayWriteLine(text: string): boolean {
    return ask((monitor) => monitor.line(text), true);
}

/** Counts the error. Returns whether its line is written in full. */
export function reportError(error: ReportedError): boolean {
    return ask((monitor) => monitor.error(error), true);
}

/** Notes that no mail can be sent, for the owner to be told. `mail.sent` ends it. */
export function reportMailProblem(problem: string): void {
    ask((monitor) => monitor.mailFailed(problem), undefined);
}

/** Notes that an error came from asking TMDb: a failed connection does not say whom it was for. */
export function noteTmdbFailure(err: unknown): void {
    if (typeof err === "object" && err !== null) ask((monitor) => monitor.tmdbFailed(err), undefined);
}
