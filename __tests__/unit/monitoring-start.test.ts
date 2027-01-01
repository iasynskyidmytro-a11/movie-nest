import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { countCacheRead, countEvent, mayWriteLine, MONITOR, noteTmdbFailure, reportError, type Monitor, type ReportedError } from "@/lib/monitoring";

/** What the app has of the monitoring before it is started, and what the start puts there. */

const made = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/create-prisma-client", () => ({ createPrismaClient: (settings: unknown) => { made.push(settings); return {}; } }));
vi.mock("@/lib/app-version", () => ({ appVersion: () => "commit abc1234" }));

const holder = globalThis as unknown as Record<symbol, Monitor | undefined>;
const ERROR: ReportedError = { operation: "[x] failed", kind: "Error", description: null, query: null, places: [], code: null, err: new Error("FAKE") };

beforeEach(() => {
    vi.useFakeTimers();
    made.length = 0;
});
afterEach(() => {
    delete holder[MONITOR];
    vi.useRealTimers();
});

describe("without the monitoring", () => {
    it("nothing is counted, and every line is written", () => {
        countEvent("mail.sent");
        countCacheRead("title", "stored");
        noteTmdbFailure(new Error("FAKE"));

        expect([mayWriteLine("a line"), reportError(ERROR)]).toEqual([true, true]);
    });
});

describe("a monitoring that throws", () => {
    const FAILS = new Proxy({} as Monitor, { get() { throw new RangeError("FAKE"); } });
    const throwing = { count: undefined, line: undefined, error: undefined, tmdbFailed: undefined } as Record<string, unknown>;
    for (const name of Object.keys(throwing)) throwing[name] = () => { throw new RangeError("FAKE"); };

    it.each([["at every call", throwing as unknown as Monitor], ["when it is looked at", FAILS]])("%s: whoever asks goes on, every line is written, and the log says it once", async (_when, monitor) => {
        const said = vi.spyOn(console, "error").mockImplementation(() => {});
        vi.resetModules();
        const app = await import("@/lib/monitoring");
        holder[MONITOR] = monitor;

        for (let i = 0; i < 3; i++) {
            app.countEvent("mail.sent");
            app.countCacheRead("title", "stored");
            app.noteTmdbFailure(new Error("FAKE"));
            expect([app.mayWriteLine("a line"), app.reportError(ERROR)]).toEqual([true, true]);
        }

        expect(said.mock.calls).toEqual([["[monitoring] an event could not be taken, and what is counted is not complete from now on: RangeError"]]);
        said.mockRestore();
    });
});

describe("the start", () => {
    it("one for the process, also when its module is loaded a second time by another bundle", async () => {
        (await import("@/lib/monitoring/start")).startMonitoring();
        const first = holder[MONITOR];
        vi.resetModules();

        (await import("@/lib/monitoring/start")).startMonitoring();

        expect(first).toBeDefined();
        expect(holder[MONITOR]).toBe(first);
        // One connection of its own, whose statements end soon.
        expect(made).toEqual([{ connections: 1, statementTimeoutMs: 2000, lockTimeoutMs: 1000 }]);
    });

    it("then what the app tells reaches it", async () => {
        (await import("@/lib/monitoring/start")).startMonitoring();
        const counted = vi.spyOn(holder[MONITOR]!, "count");

        countEvent("mail.sent");
        countCacheRead("watch_providers", "old_served");

        expect(counted.mock.calls).toEqual([["mail.sent"], ["cache.watch_providers.old_served"]]);
        expect(Array.from({ length: 5 }, () => reportError(ERROR))).toEqual([true, true, true, false, false]);
        expect(Array.from({ length: 5 }, () => mayWriteLine("a line"))).toEqual([true, true, true, false, false]);
    });
});
