import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ReportedError } from "@/lib/monitoring";
import type { Channels } from "@/lib/monitoring/channels";
import { Collector } from "@/lib/monitoring/collector";
import { COUNTER_NAMES } from "@/lib/monitoring/counter-names";
import type { TotalRow } from "@/lib/monitoring/counters";
import type { IncidentDetails, StoredVariant, WantedIncident } from "@/lib/monitoring/incidents";
import type { IncidentToTell } from "@/lib/monitoring/notices";
import { STATEMENTS, type MonitoringStore } from "@/lib/monitoring/store";

/**
 * What a process collects and when it writes it, with a clock that the test moves.
 * The database is a stand-in with the rules of the statements; the statements
 * themselves run in `monitoring-postgres.test.ts`.
 */

const source = vi.hoisted(() => ({ sourcePositions: vi.fn() }));
vi.mock("@/lib/source-position", async (importOriginal) => ({ ...(await importOriginal<object>()), ...source }));

const [SECOND, MINUTE, HOUR, DAY] = [1000, 60_000, 3_600_000, 86_400_000];
const START = Date.UTC(2030, 0, 1, 12);
const COMMON = "app\nmany different errors\nvarious";

type Row = { id: string; key: string; openKey: string | null; createdAt: number; variants: StoredVariant[]; codes: string[]; codesDropped: boolean; lastSeenAt: string; toldAt: Date | null };
/** How a statement ends: carried out, refused, carried out with a lost answer, carried out later, or never answered. */
type Outcome = "done" | "refused" | "unanswered" | "late" | "silent";

class Database {
    incidents: Row[] = [];
    readonly totals = new Map<string, TotalRow>();
    readonly asked: Array<{ what: string; at: number; statements: number }> = [];
    atOnce = 0;
    mostAtOnce = 0;
    outcome: (what: string) => Outcome = () => "done";
    /** How long an answer takes. */
    delayMs = 0;
    readonly late: Array<() => void> = [];

    private usedAt = -Infinity;

    private async run<T>(what: string, statements: number, work: () => T): Promise<T> {
        // The client looks first whether a connection that was idle for 15 s still works.
        this.asked.push({ what, at: Date.now(), statements: statements + (Date.now() - this.usedAt >= 15_000 ? 1 : 0) });
        this.usedAt = Date.now();
        this.mostAtOnce = Math.max(this.mostAtOnce, ++this.atOnce);
        const outcome = this.outcome(what);
        await (this.delayMs === 0 ? Promise.resolve() : new Promise((resolve) => { setTimeout(resolve, this.delayMs); }));
        if (outcome === "silent") await new Promise((resolve) => { setTimeout(resolve, 5 * MINUTE); });
        this.atOnce--;
        if (outcome === "late") this.late.push(work);
        const result = outcome === "done" || outcome === "unanswered" ? work() : undefined;
        if (outcome !== "done") throw new Error("FAKE");
        return result as T;
    }

    /** The sum of the totals, or of those of one incident. */
    sum = (id?: string) => [...this.totals.values()].reduce((sum, { period, name, value }) =>
        period === "total" && (id === undefined || name === id) ? sum + value : sum, 0);
    open = (key: string) => this.incidents.find(({ openKey }) => openKey === key);
    store = (): MonitoringStore => this as unknown as MonitoringStore;
    /** An incident that another process has opened. */
    openElsewhere = (key: string) => this.incidents.push({ id: `OTHER ${key}`, key, openKey: key, createdAt: Date.now(), variants: [], codes: ["other"], codesDropped: false, lastSeenAt: new Date().toISOString(), toldAt: null });

    writeTotals = (rows: readonly TotalRow[]) => this.run("totals", STATEMENTS.single, () => {
        for (const row of rows) {
            const key = `${row.name} ${row.series} ${row.startsAt}`;
            if ((this.totals.get(key)?.value ?? 0) < row.value) this.totals.set(key, row);
        }
    });

    findOpen = (keys: readonly string[]) => this.run("find", STATEMENTS.single, () => this.idsOf(keys));

    private idsOf(keys: readonly string[]): Map<string, string> {
        return new Map(this.incidents.flatMap(({ openKey, id }) => (openKey !== null && keys.includes(openKey) ? [[openKey, id] as const] : [])));
    }

    create = (wanted: readonly WantedIncident[]) => this.run("create", STATEMENTS.transaction, () => {
        let places = 50 - this.incidents.filter(({ key, createdAt }) => key !== COMMON && createdAt > Date.now() - DAY).length;
        for (const { id, key, variants, codes, codesDropped, lastSeenAt, needsPlace } of wanted) {
            if (this.open(key) || (needsPlace && places-- <= 0)) continue;
            this.incidents.push({ id, key, openKey: key, createdAt: Date.now(), variants, codes, codesDropped, lastSeenAt, toldAt: null });
        }
        return this.idsOf(wanted.map(({ key }) => key));
    });

    writeDetails = (details: readonly IncidentDetails[]) => this.run("details", STATEMENTS.single, () => new Set(details.flatMap(({ id, variants, codes, codesDropped, lastSeenAt }) => {
        const incident = this.incidents.find((one) => one.id === id && one.openKey !== null);
        if (!incident) return [];
        const kept = incident.variants.map((old) => variants.find((one) => one.id === old.id) ?? old);
        incident.variants = [...kept, ...variants.filter((one) => !kept.includes(one))].slice(0, 5);
        incident.codes = [...incident.codes.filter((code) => !codes.includes(code)), ...codes].slice(-50);
        incident.codesDropped ||= codesDropped;
        if (incident.lastSeenAt < lastSeenAt) incident.lastSeenAt = lastSeenAt;
        return [id];
    })));

    closeSilent = () => this.run("close", STATEMENTS.single, () => {
        for (const incident of this.incidents) if (Date.parse(incident.lastSeenAt) < Date.now() - DAY) incident.openKey = null;
    });
    findToTell = () => this.run("to tell", STATEMENTS.single, () => this.incidents.filter(({ openKey, toldAt }) => openKey !== null || toldAt === null).map((one): IncidentToTell => ({
        id: one.id, operation: one.key.split("\n")[1], kind: one.key.split("\n")[2], openedAt: new Date(one.createdAt), lastSeenAt: new Date(one.lastSeenAt),
        toldAt: one.toldAt, isOpen: one.openKey !== null, errors: this.sum(one.id), version: one.variants[0]?.version ?? null, description: null, place: one.variants[0]?.stack[0] ?? null,
    })));
    markTold = (ids: readonly string[]) => this.run("told", STATEMENTS.single, () => {
        for (const incident of this.incidents) if (ids.includes(incident.id)) incident.toldAt = new Date();
    });

    writeDays = () => this.run("days", STATEMENTS.single, () => true);
    deleteOldHours = () => this.run("old hours", STATEMENTS.single, () => true);
    deleteOldDays = () => this.run("old days", STATEMENTS.single, () => true);
    deleteOldTotals = () => this.run("old totals", STATEMENTS.single, () => true);
    deleteOldIncidents = () => this.run("old incidents", STATEMENTS.single, () => true);
    writeState = () => this.run("state", STATEMENTS.single, () => {});
}

let database: Database;
let collector: Collector;
const lines: string[] = [];
/** Time goes on step by step, and what waits for an answer goes on between two steps. */
async function pass(ms: number, step = SECOND): Promise<void> {
    for (const end = Date.now() + ms; Date.now() < end;) {
        vi.advanceTimersByTime(Math.min(step, end - Date.now()));
        await new Promise((resolve) => { setImmediate(resolve); });
    }
}

function started(on = database, channels?: Channels): Collector {
    const one = new Collector(on.store(), "abc1234", channels);
    one.start();
    return one;
}

/** Reports an error of the code; returns whether its line is written. */
function fail(operation: string, more: Partial<ReportedError> = {}, to = collector): boolean {
    return to.error({ operation, kind: "TypeError", description: null, query: null, places: [], code: null, err: new TypeError("FAKE"), ...more });
}
/** Reports it as often as said. */
function failTimes(times: number, operation: string, more: Partial<ReportedError> = {}): number {
    return Array.from({ length: times }, () => fail(operation, more)).filter(Boolean).length;
}
const keyOf = (operation: string) => `app\n${operation}\nTypeError`;
const placeAt = (line: number) => ({ file: `${process.cwd()}/.next/server/chunks/x.js`, line, column: 1 });

/** Stops the process; what that asked the database, and how long it took. */
async function end(ms = 3 * SECOND): Promise<{ asked: string[]; statements: number; tookMs: number }> {
    const before = database.asked.length, from = Date.now();
    let endedAt = Infinity;
    void collector.stop().then(() => { endedAt = Date.now(); });
    await pass(ms, 100);
    const asked = database.asked.slice(before);
    return { asked: asked.map(({ what }) => what), statements: asked.reduce((sum, { statements }) => sum + statements, 0), tookMs: endedAt - from };
}
const OWN = /^\[monitoring\]/;
const ownLines = () => lines.filter((line) => OWN.test(line));

/** The most statements in any 60 seconds. */
const mostInAMinute = () => Math.max(...database.asked.map(({ at }) =>
    database.asked.filter((one) => one.at >= at && one.at < at + MINUTE).reduce((sum, { statements }) => sum + statements, 0)));

beforeEach(() => {
    vi.useFakeTimers({ now: START, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    lines.length = 0;
    for (const method of ["error", "warn"] as const) vi.spyOn(console, method).mockImplementation((line: string) => { lines.push(line); });
    source.sourcePositions.mockReset();
    source.sourcePositions.mockImplementation((places: unknown[]) => ({ stack: places.map(() => "lib/x.ts:1:1"), complete: true }));
    database = new Database();
    collector = started();
});
afterEach(() => {
    expect(database.mostAtOnce).toBeLessThanOrEqual(1);
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("many errors", () => {
    it("10,000 equal ones are one incident with that count, three lines in full and then one a minute, and no more queries than one", async () => {
        await pass(5 * MINUTE);
        fail("other");
        await pass(5 * MINUTE);
        const forOne = database.asked.length;

        expect(failTimes(10_000, "a failed")).toBe(3);
        await pass(5 * MINUTE);

        expect(database.incidents.map(({ key }) => key)).toEqual([keyOf("other"), keyOf("a failed")]);
        expect(database.sum(database.open(keyOf("a failed"))!.id)).toBe(10_000);
        expect(lines).toEqual(["a failed: TypeError - 9997 more since the last line about it"]);
        expect(database.asked.length - forOne).toBeLessThanOrEqual(forOne);
    });

    it("1,000 different ones are 50 incidents and the common one, which names some of them, and the counts add up to 1,000", async () => {
        for (let i = 0; i < 1000; i++) {
            fail(`${i} failed`);
            if (i % 10 === 0) await pass(SECOND);
        }
        await pass(5 * MINUTE);

        expect(database.incidents).toHaveLength(51);
        expect(database.sum()).toBe(1000);
        const common = database.open(COMMON)!;
        expect(database.sum(common.id)).toBe(950);
        expect(common.variants).toHaveLength(5);
        expect(common.variants[0]).toMatchObject({ operation: expect.stringMatching(/^\d+ failed$/), kind: "TypeError", version: "abc1234" });
        expect(mostInAMinute()).toBeLessThanOrEqual(15);
    });

    it("a failure without an incident of its own asks for one again after an hour", async () => {
        for (let i = 0; i < 60; i++) fail(`${i} failed`);
        await pass(2 * MINUTE);
        expect(database.open(keyOf("59 failed"))).toBeUndefined();
        for (const incident of database.incidents) incident.createdAt -= DAY;

        fail("59 failed");
        await pass(58 * MINUTE);
        expect(database.open(keyOf("59 failed"))).toBeUndefined();

        await pass(MINUTE);
        fail("59 failed");
        await pass(MINUTE);
        expect(database.sum(database.open(keyOf("59 failed"))!.id)).toBe(1);
        expect(database.sum()).toBe(62);
    });

    it("a failure that asks for an incident again and gets none takes no second of the five places in the common one", async () => {
        for (let i = 0; i < 50; i++) database.openElsewhere(`${i}`);
        for (let hour = 0; hour < 6; hour++) {
            for (const incident of database.incidents) incident.createdAt = Date.now();
            fail("a failed", { places: [placeAt(1)] });
            await pass(61 * MINUTE, 10 * SECOND);
        }
        fail("b failed", { places: [placeAt(1)] });
        await pass(2 * MINUTE);

        const { variants, id } = database.open(COMMON)!;
        expect(variants.map(({ operation }) => operation)).toEqual(["a failed", "b failed"]);
        expect(database.sum(id)).toBe(7);
    });

    it("an incident keeps five stacks and the last 50 codes, and says that there were more", async () => {
        for (let i = 1; i <= 51; i++) fail("a failed", { places: [placeAt(Math.min(i, 7))], code: String(i) });
        await pass(MINUTE);

        const { variants, codes, codesDropped } = database.open(keyOf("a failed"))!;
        expect(variants).toHaveLength(5);
        expect([codes.length, codes[0], codes.at(-1), codesDropped]).toEqual([50, "2", "51", true]);
    });

    it("what is not the code's is counted and makes no incident", async () => {
        const failed = new TypeError("fetch failed");
        collector.tmdbFailed(failed);
        for (const err of [failed, Object.assign(new Error("x"), { name: "PrismaClientInitializationError" })]) fail("a failed", { err });
        await pass(2 * MINUTE);

        expect(database.incidents).toEqual([]);
        expect([...database.totals.values()].filter(({ name }) => name.startsWith("errors.")).map(({ name, value }) => [name, value]))
            .toEqual([["errors.tmdb", 1], ["errors.database", 1]]);
    });
});

describe("when it is written", () => {
    it("a new incident at once, the next one when there are statements left for it, the count with the minute", async () => {
        await pass(5 * MINUTE + 5 * SECOND);
        fail("a failed");
        await pass(SECOND);
        expect(database.open(keyOf("a failed"))).toBeDefined();

        fail("b failed");
        await pass(8 * SECOND);
        expect(database.open(keyOf("b failed"))).toBeUndefined();
        await pass(2 * MINUTE);
        expect(database.open(keyOf("b failed"))).toBeDefined();
        expect(database.sum()).toBe(2);
    });

    it("not more than 15 statements in a minute, whatever comes, the work of the day included, and 15 more at the end", async () => {
        for (let i = 0; i < 1800; i++) {
            if (i % 3 === 0) fail(`${i % 700} failed`, { code: String(i) });
            await pass(SECOND);
        }
        expect(mostInAMinute()).toBeLessThanOrEqual(15);
        const { statements } = await end();

        expect(statements).toBeLessThanOrEqual(15);
        expect(database.sum()).toBe(600);
    });

    it("the place in the source of a new incident is found later when there was no time for it, and is written then", async () => {
        source.sourcePositions.mockReturnValue({ stack: [".next/server/chunks/x.js:1:1"], complete: false });
        fail("a failed", { places: [placeAt(1)] });
        await pass(MINUTE);
        expect(database.open(keyOf("a failed"))!.variants.map(({ stack }) => stack)).toEqual([[".next/server/chunks/x.js:1:1"]]);

        source.sourcePositions.mockReturnValue({ stack: ["lib/x.ts:1:1"], complete: true });
        await pass(MINUTE);
        expect(database.open(keyOf("a failed"))!.variants.map(({ stack }) => stack)).toEqual([["lib/x.ts:1:1"]]);

        source.sourcePositions.mockClear();
        failTimes(100, "a failed", { places: [placeAt(1)] });
        await pass(MINUTE);
        expect(source.sourcePositions).not.toHaveBeenCalled();
    });

    it("the work of the day has its turn also when every minute brings an error and no answer comes at once", async () => {
        database.delayMs = 20;
        for (let minute = 0; minute < 15; minute++) {
            fail("a failed", { code: String(minute) });
            await pass(MINUTE);
        }

        const done = database.asked.map(({ what }) => what);
        expect(["days", "old hours", "old days", "old totals", "old incidents", "state"].map((what) => done.filter((one) => one === what).length)).toEqual([1, 1, 1, 1, 1, 1]);
        expect(mostInAMinute()).toBeLessThanOrEqual(15);
        expect(database.sum()).toBe(15);
    });

    it("the work of the day is done once a day, the days and their mark before the deletion of the hours", async () => {
        await pass(DAY, MINUTE);

        const chores = database.asked.map(({ what }) => what).filter((what) => !["totals", "find", "create", "details", "close"].includes(what));
        const day = ["days", "state", "old hours", "old days", "old totals", "old incidents"];
        expect(chores).toEqual([...day, ...day]);
    });

    it.each(["days", "state"])("work of the day that fails three times (%s) is left until the next day, no hour is deleted, and the counts are written all the same", async (failing) => {
        database.outcome = (what) => (what === failing ? "refused" : "done");
        collector.count("mail.sent");
        await pass(HOUR);

        expect(database.asked.filter(({ what }) => what === failing)).toHaveLength(3);
        expect(database.asked.filter(({ what }) => what === "old hours")).toEqual([]);
        expect([...database.totals.values()].find(({ name }) => name === "mail.sent")?.value).toBe(1);
    });

    const PUT_OFF = /^\[monitoring\] the daily work is put off until the next day \(UTC\): "the deletion of old hours" failed 3 times in a row, the last time with Error\b/;

    it("the log says of the work of the day that it is put off, once a day, and nothing of the counts, which are written", async () => {
        database.outcome = (what) => (what === "old hours" ? "refused" : "done");
        await pass(HOUR);
        expect(ownLines()).toEqual([expect.stringMatching(PUT_OFF)]);

        await pass(DAY, MINUTE);
        expect(ownLines()).toEqual([expect.stringMatching(PUT_OFF), expect.stringMatching(PUT_OFF)]);
    });

    it("the work of the day is said to be done again when it was done to its end, not when counts were written", async () => {
        database.outcome = (what) => (what === "old hours" ? "refused" : "done");
        await pass(HOUR);
        database.outcome = () => "done";
        collector.count("mail.sent");
        await pass(HOUR);
        expect(ownLines()).toEqual([expect.stringMatching(PUT_OFF)]);

        await pass(DAY, MINUTE);
        expect(ownLines().slice(1)).toEqual(["[monitoring] the daily work is done again"]);
    });

    it("work of the day that fails once and is done with the next minute needs no line", async () => {
        let failures = 0;
        database.outcome = (what) => (what === "days" && failures++ < 1 ? "refused" : "done");
        await pass(HOUR);

        expect(database.asked.filter(({ what }) => what === "old incidents")).toHaveLength(1);
        expect(ownLines()).toEqual([]);
    });

    /** The next answers of a step are refusals, as many as said; after them it goes well. */
    const refuse = (times: Record<string, number>) => {
        database.outcome = (what) => ((times[what] ?? 0) > 0 && times[what]-- > 0 ? "refused" : "done");
    };
    const timesAsked = (step: string) => database.asked.filter(({ what }) => what === step).length;

    it("failures of different steps are not added up: each step has its three tries, and the work is done on the same day", async () => {
        refuse({ days: 2, "old hours": 1, "old days": 2 });
        await pass(HOUR);

        expect(["days", "state", "old hours", "old days", "old totals", "old incidents"].map(timesAsked)).toEqual([3, 1, 2, 3, 1, 1]);
        expect(ownLines()).toEqual([]);
    });

    it("after failures of another step the line names the one that failed three times, and that one has been tried three times", async () => {
        refuse({ days: 2, "old hours": Infinity });
        await pass(HOUR);

        expect(["days", "old hours", "old days"].map(timesAsked)).toEqual([3, 3, 0]);
        expect(ownLines()).toEqual([expect.stringMatching(PUT_OFF)]);
    });

    it("a deletion of many batches: only failures without a batch between them are failures in a row", async () => {
        const answers = ["refused", "refused", "batch", "refused", "refused", "batch"];
        const deleteBatch = database.deleteOldHours;
        database.outcome = (what) => (what === "old hours" && answers[0] === "refused" ? "refused" : "done");
        database.deleteOldHours = async () => {
            try {
                await deleteBatch();
                return answers.length === 0;
            } finally {
                answers.shift();
            }
        };
        await pass(HOUR);

        expect(["old hours", "old incidents"].map(timesAsked)).toEqual([7, 1]);
        expect(ownLines()).toEqual([]);
    });

    it("counts that cannot be written and work that is put off are told of apart, each with a beginning and an end of its own", async () => {
        database.outcome = (what) => (what === "days" ? "refused" : "done");
        await pass(30 * MINUTE);
        database.outcome = () => "refused";
        await pass(30 * MINUTE);
        database.outcome = () => "done";
        await pass(30 * MINUTE);

        expect(ownLines()).toEqual([
            expect.stringMatching(/^\[monitoring\] the daily work is put off until the next day \(UTC\): "the days" failed 3 times in a row/),
            expect.stringMatching(/^\[monitoring\] what was collected cannot be written/),
            expect.stringMatching(/^\[monitoring\] what was collected is written again/),
        ]);
    });
});

describe("an incident that is closed", () => {
    it("one more error opens another one, with a count of its own", async () => {
        failTimes(3, "a failed", { places: [placeAt(1)] });
        await pass(2 * MINUTE);
        const first = database.open(keyOf("a failed"))!;
        first.openKey = null;
        await pass(5 * MINUTE);

        fail("a failed");
        await pass(MINUTE);

        const second = database.open(keyOf("a failed"))!;
        expect(second.id).not.toBe(first.id);
        expect([database.sum(first.id), database.sum(second.id)]).toEqual([3, 1]);
    });

    it("closed while the answer to the last count was lost: the count stays with it, and only what came later goes to the new one", async () => {
        failTimes(3, "a failed");
        await pass(2 * MINUTE);
        const first = database.open(keyOf("a failed"))!;
        for (const outcome of ["unanswered", "refused"] as const) {
            failTimes(2, "a failed");
            database.outcome = (what) => (what === "totals" ? outcome : "done");
            await pass(MINUTE);
        }
        database.outcome = () => "done";
        first.openKey = null;

        failTimes(5, "a failed");
        await pass(3 * MINUTE);

        expect([database.sum(first.id), database.sum(database.open(keyOf("a failed"))!.id)]).toEqual([7, 5]);
    });

    it("opened again it goes on under its id, and its count grows on: by another process, and by the error of this one", async () => {
        failTimes(3, "a failed");
        await pass(2 * MINUTE);
        const incident = database.open(keyOf("a failed"))!;

        incident.openKey = null;
        await pass(2 * MINUTE);
        incident.openKey = incident.key;
        failTimes(5, "a failed");
        await pass(2 * MINUTE);
        expect(database.sum(incident.id)).toBe(8);

        // The creation finds the closed one and opens it instead of making another.
        incident.openKey = null;
        database.create = async () => {
            incident.openKey = incident.key;
            return new Map([[incident.key, incident.id]]);
        };
        failTimes(2, "a failed");
        await pass(2 * MINUTE);

        expect(database.incidents).toHaveLength(1);
        expect(database.sum(incident.id)).toBe(10);
    });

    it("a failure that was silent for an hour is forgotten, and when it comes back it adds to the count of its incident", async () => {
        failTimes(3, "a failed");
        await pass(2 * HOUR);
        failTimes(2, "a failed");
        await pass(2 * MINUTE);

        expect(database.incidents).toHaveLength(1);
        expect([...database.totals.values()].filter(({ period }) => period === "total").map(({ value }) => value)).toEqual([3, 2]);
    });
});

describe("the database fails", () => {
    it("one line when writing begins to fail and one when it works again, and nothing is lost", async () => {
        await pass(5 * MINUTE);
        database.outcome = () => "refused";
        failTimes(20, "a failed");
        await pass(30 * MINUTE);
        expect(lines.filter((line) => OWN.test(line))).toEqual([expect.stringMatching(/^\[monitoring\] what was collected cannot be written and stays in memory; it is tried again every minute: Error\b/)]);

        database.outcome = () => "done";
        await pass(2 * MINUTE);
        expect(lines.filter((line) => OWN.test(line)).slice(1)).toEqual([expect.stringMatching(/^\[monitoring\] what was collected is written again, after \d+ min$/)]);
        expect(database.sum()).toBe(20);
    });

    it("one that fails every other minute gives not more than two lines about the same thing in ten minutes", async () => {
        let asked = 0;
        database.outcome = () => (Math.floor(asked++ / 3) % 2 === 0 ? "refused" : "done");
        await pass(HOUR);

        const about = (what: string) => ownLines().filter((line) => line.startsWith(`[monitoring] ${what}`)).length;
        expect(about("what was collected")).toBeLessThanOrEqual(12);
        expect(about("the closing of incidents")).toBeLessThanOrEqual(12);
        expect(about("what was collected") + about("the closing of incidents")).toBe(ownLines().length);
    });

    it("one that does not answer is not asked again before the first query has ended", async () => {
        await pass(5 * MINUTE);
        const before = database.asked.length;
        database.outcome = () => "silent";
        await pass(4 * MINUTE);
        expect(database.asked).toHaveLength(before + 1);

        database.outcome = () => "done";
        collector.count("mail.sent");
        await pass(5 * MINUTE);
        expect([...database.totals.values()].find(({ name }) => name === "mail.sent")?.value).toBe(1);
    });

    it("an outage with more failures than are kept: 50 wait for their incident, the others share one, and all are counted", async () => {
        database.outcome = () => "refused";
        for (let i = 0; i < 500; i++) fail(`${i} failed`);
        await pass(3 * MINUTE);

        database.outcome = () => "done";
        await pass(3 * MINUTE);

        expect(database.incidents).toHaveLength(51);
        expect(database.sum(database.open(COMMON)!.id)).toBe(450);
        expect(database.sum()).toBe(500);
    });

    it("150 histories of every kind of failure, of closed and reopened incidents and of restarts: each error is counted once", async () => {
        vi.mocked(console.error).mockImplementation(() => {});
        for (let seed = 1; seed <= 150; seed++) {
            await collector.stop();
            database = new Database();
            collector = started();
            let state = seed;
            const next = () => { state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((state ^ (state >>> 13)) >>> 0) / 4294967296; };
            let reported = 0;
            for (let step = 0; step < 40; step++) {
                const bad = next() < 0.5;
                database.outcome = () => (bad && next() < 0.6 ? (["refused", "unanswered", "late"] as const)[Math.floor(next() * 3)] : "done");
                for (let i = Math.floor(next() * 12); i > 0; i--) {
                    fail(`${Math.floor(next() * 80)} failed`);
                    reported++;
                }
                if (next() < 0.1) await pass(70 * MINUTE, MINUTE);
                else await pass(Math.floor(next() * 100) * SECOND, 10 * SECOND);
                if (next() < 0.2 && database.late.length > 0) database.late.shift()!();
                const one = database.incidents[Math.floor(next() * database.incidents.length)];
                if (one && next() < 0.3) one.openKey = one.openKey === null && !database.open(one.key) ? one.key : null;
                if (next() < 0.05) {
                    database.outcome = () => "done";
                    await pass(3 * MINUTE);
                    await collector.stop();
                    collector = started();
                }
            }
            database.outcome = () => "done";
            await pass(3 * MINUTE);
            for (const work of database.late) work();

            expect([seed, database.sum()]).toEqual([seed, reported]);
        }
    }, 60_000);
});

describe("what the owner is told", () => {
    let messages: string[];
    let answer: () => Promise<string | null>;
    const channels: Channels = { telegram: (text) => { messages.push(text); return answer(); }, heartbeat: null, telegramCheck: null };
    const asked = (...names: string[]) => database.asked.filter(({ what }) => names.includes(what)).map(({ what }) => what);
    const titles = () => messages.splice(0).map((text) => text.split("\n")[2]);

    beforeEach(async () => {
        messages = [];
        answer = async () => null;
        collector.beginStop();
        database = new Database();
        collector = started(database, channels);
        // The work of the day comes first.
        await pass(5 * MINUTE);
    });

    // The minute in which an incident is written has no statement left to read it.
    it("a new incident within two minutes, marked at once; a minute without a reason asks nothing for it", async () => {
        expect(asked("close", "to tell", "told")).toEqual(["close", "to tell"]);

        fail("a failed");
        await pass(2 * MINUTE);
        expect(messages).toEqual([expect.stringContaining(`Incident: ${database.incidents[0].id}\nService: Application\nWhere: a failed\nError: TypeError\n`)]);
        expect(asked("close", "to tell", "told")).toEqual(["close", "to tell", "to tell", "told"]);

        failTimes(50, "a failed");
        await pass(50 * MINUTE);
        expect(asked("close", "to tell", "told")).toHaveLength(4);
        expect(messages).toHaveLength(1);
    });

    it("an error that goes on stays one incident; 24 hours without one close it, and the next one is new and told of", async () => {
        fail("a failed");
        for (let hour = 0; hour < 5; hour++) {
            await pass(23 * HOUR, MINUTE);
            fail("a failed");
            await pass(MINUTE);
        }
        expect(database.incidents).toHaveLength(1);
        expect(titles().filter((title) => title === "🔴 New incident")).toHaveLength(1);

        await pass(26 * HOUR, MINUTE);
        expect(database.incidents[0].openKey).toBeNull();
        titles();
        fail("a failed");
        await pass(2 * MINUTE);
        expect(database.incidents.map(({ openKey }) => openKey)).toEqual([null, keyOf("a failed")]);
        expect(titles()).toEqual(["🔴 New incident"]);
        expect(database.sum(database.incidents[1].id)).toBe(1);
    });

    it("without Telegram incidents are closed all the same, and nothing is read for it", async () => {
        collector.beginStop();
        database = new Database();
        collector = started();
        fail("a failed");
        await pass(26 * HOUR, MINUTE);

        expect(database.incidents[0].openKey).toBeNull();
        expect(asked("to tell", "told")).toEqual([]);
    });

    it("the database is down: that is told out of the memory, and its recovery; what Telegram took meanwhile is marked after it", async () => {
        fail("a failed");
        let take: () => void = () => {};
        answer = () => new Promise((resolve) => { take = () => resolve(null); });
        await pass(2 * MINUTE);
        database.outcome = () => "refused";
        await pass(MINUTE);
        take();
        answer = async () => null;
        await pass(5 * MINUTE);
        expect(titles()).toEqual(["🔴 New incident", "🔴 A service fails"]);
        expect(asked("told")).toEqual([]);

        database.outcome = () => "done";
        await pass(2 * MINUTE);
        expect(titles()).toEqual(["🟢 A service works again"]);
        expect(asked("told")).toEqual(["told"]);
    });

    it("a statement that is put off because the minute has none left is no failure of the database", async () => {
        for (let i = 0; i < 1000; i++) {
            fail(`${i} failed`);
            if (i % 5 === 0) await pass(SECOND);
        }
        await pass(5 * MINUTE);

        expect(mostInAMinute()).toBeLessThanOrEqual(15);
        expect(database.sum()).toBe(1000);
        expect(messages.join("\n")).not.toContain("PostgreSQL");
        expect(database.incidents.every(({ toldAt }) => toldAt !== null)).toBe(true);
    });

    it("TMDb and the mail, as the app tells of them", async () => {
        for (let i = 0; i < 7; i++) { collector.count("tmdb.ended.timeout"); await pass(MINUTE); }
        collector.mailFailed("FAKE KIND");
        await pass(MINUTE);
        collector.count("tmdb.ended.ok");
        collector.count("mail.sent");
        await pass(MINUTE);

        expect(titles()).toEqual(["🔴 A service fails", "🔴 A service fails", "News: 2"]);
    });

    it("Telegram that is slow or does not answer holds nothing up", async () => {
        answer = () => new Promise(() => {});
        fail("a failed");
        await pass(2 * MINUTE);
        const before = database.asked.length;
        failTimes(5, "b failed");
        await pass(10 * MINUTE);

        expect(messages).toHaveLength(1);
        expect(database.asked.length - before).toBeGreaterThanOrEqual(10);
        expect(database.sum()).toBe(6);
    });

    it("incidents that cannot be closed are told of, and the numbers are written", async () => {
        database.outcome = (what) => (what === "close" ? "refused" : "done");
        await pass(HOUR);
        fail("a failed");
        await pass(5 * MINUTE);

        expect(titles()).toEqual(["🔴 New incident"]);
        expect(database.sum()).toBe(1);
        expect(ownLines()).toEqual(["[monitoring] the closing of incidents fails and is tried again: Error"]);
    });

    it("a restart tells what nobody was told, and not again what was", async () => {
        fail("a failed");
        await pass(2 * MINUTE);
        answer = async () => "HTTP 500";
        fail("b failed");
        await pass(2 * MINUTE);
        expect(titles()).toEqual(["🔴 New incident", "🔴 New incident"]);
        await end();
        answer = async () => null;
        collector = started(database, channels);
        await pass(5 * MINUTE);

        expect(messages).toEqual([expect.stringContaining("Where: b failed")]);
    });

    it("nothing is sent after the stop signal, and the last write asks nothing for it", async () => {
        fail("a failed");
        collector.mailFailed("FAKE KIND");
        const { asked: last } = await end();

        expect(messages).toEqual([]);
        expect(last.filter((what) => ["close", "to tell", "told"].includes(what))).toEqual([]);
    });
});

describe("the end of the process", () => {
    it("what is left is written, and the timers are gone", async () => {
        await pass(90 * SECOND);
        failTimes(5, "a failed");
        collector.count("mail.sent");

        const stopped = collector.stop();
        await pass(SECOND);
        await stopped;

        expect(database.sum()).toBe(5);
        expect([...database.totals.values()].find(({ name }) => name === "mail.sent")?.value).toBe(1);
        expect(lines).toEqual(["a failed: TypeError - 2 more since the last line about it"]);
        expect(vi.getTimerCount()).toBe(0);
    });

    const INCOMPLETE = (why: string) => `[monitoring] the last write before the end was not completed (${why}): what was collected since the one before it can be missing`;

    it("an incident that waited for the statements of the next minute is written at the end all the same", async () => {
        await pass(5 * MINUTE + 5 * SECOND);
        fail("a failed");
        await pass(5 * SECOND);
        fail("b failed", { code: "123" });
        await pass(15 * SECOND);
        expect([database.open(keyOf("a failed")), database.open(keyOf("b failed"))]).toEqual([expect.anything(), undefined]);
        expect(mostInAMinute()).toBeLessThanOrEqual(15);

        const { statements } = await end();

        const second = database.open(keyOf("b failed"))!;
        expect([second.codes, database.sum(second.id), database.sum()]).toEqual([["123"], 1, 2]);
        expect(statements).toBeLessThanOrEqual(15);
        expect(ownLines()).toEqual([]);
    });

    it("errors that get no place are written at the end as well, into the common incident", async () => {
        for (let i = 0; i < 50; i++) fail(`${i} failed`);
        await pass(5 * MINUTE + 30 * SECOND);
        failTimes(3, "one more failed");

        const { statements } = await end();

        expect(database.sum(database.open(COMMON)!.id)).toBe(3);
        expect(statements).toBeLessThanOrEqual(15);
        expect(ownLines()).toEqual([]);
    });

    it("the last write comes once and after the one under way, and nothing is written after it", async () => {
        await pass(5 * MINUTE - 500);
        database.delayMs = 400;
        fail("a failed");
        await pass(600, 100);
        expect(database.atOnce).toBe(1);

        fail("b failed");
        void collector.stop();
        await end();
        const { length } = database.asked;
        fail("c failed");
        await collector.stop();
        await pass(5 * MINUTE);

        expect(database.sum()).toBe(2);
        expect(database.asked).toHaveLength(length);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
        ["the numbers of that minute", "totals"],
        ["its first step", "days"],
    ])("a stop during the work of the day (%s): what is under way ends, no further step begins, and the last write has the time", async (_name, underWay) => {
        await pass(MINUTE - SECOND);
        database.delayMs = 400;
        while (database.atOnce === 0 || database.asked.at(-1)!.what !== underWay) await pass(100, 100);
        fail("a failed");
        collector.count("mail.sent");

        const { asked, statements, tookMs } = await end();

        expect(asked).toEqual(["find", "create", "totals"]);
        expect([database.sum(), [...database.totals.values()].find(({ name }) => name === "mail.sent")?.value]).toEqual([1, 1]);
        expect(statements).toBeLessThanOrEqual(15);
        expect(tookMs).toBeLessThanOrEqual(2000);
        expect(ownLines()).toEqual([]);
    });

    it("from the signal to the last write nothing begins, not the minute, not the work of the day, not a new incident; what comes meanwhile is written at the end", async () => {
        await pass(MINUTE - 5 * SECOND);
        const { length } = database.asked;
        collector.beginStop();
        for (let i = 0; i < 3; i++) {
            fail("a failed", { code: String(i) });
            collector.count("mail.sent");
            await pass(MINUTE);
        }
        expect(database.asked).toHaveLength(length);

        const { asked } = await end();

        expect(asked).toEqual(["find", "create", "totals"]);
        expect([database.sum(), database.open(keyOf("a failed"))!.codes]).toEqual([3, ["0", "1", "2"]]);
        expect([...database.totals.values()].find(({ name }) => name === "mail.sent")?.value).toBe(3);
        expect(ownLines()).toEqual([]);
    });

    it.each([
        ["the numbers of the minute, before the work of the day", MINUTE, "totals"],
        ["a step of the work of the day",                         MINUTE, "days"],
        ["a new incident, and the minute waits behind it",        5 * MINUTE, "create"],
    ])("a signal while a write is under way (%s): it ends, and no other begins before the last one", async (_name, tick, underWay) => {
        await pass(tick - 500);
        database.delayMs = 400;
        if (underWay === "create") fail("a failed");
        while (Date.now() < START + tick || database.atOnce === 0 || database.asked.at(-1)!.what !== underWay) await pass(100, 100);
        const { length } = database.asked;

        collector.beginStop();
        await pass(SECOND, 100);
        fail("b failed");
        await pass(9 * SECOND, 100);

        expect(database.asked).toHaveLength(length);
        expect(database.atOnce).toBe(0);
        const { statements } = await end();
        expect(database.sum()).toBe(underWay === "create" ? 2 : 1);
        expect(statements).toBeLessThanOrEqual(15);
        expect(ownLines()).toEqual([]);
    });

    it("the last write has the codes, the stack and the time of every kind of incident, with 15 statements", async () => {
        const place = (line: number) => ({ places: [placeAt(line)] });
        fail("known failed", { ...place(1), code: "1" });
        await pass(MINUTE);
        database.openElsewhere(COMMON);
        for (const name of ["elsewhere failed", ...Array.from({ length: 47 }, (_, i) => String(i))]) database.openElsewhere(keyOf(name));
        await pass(20 * SECOND);

        collector.beginStop();
        // One place is left of the 50 of these 24 hours.
        for (const operation of ["known failed", "elsewhere failed", "new failed", "last failed"]) {
            fail(operation, { ...place(2), code: "2" });
            await pass(SECOND);
        }
        const { statements } = await end();

        const stored = (key: string) => {
            const { id, codes, variants, lastSeenAt } = database.open(key)!;
            return { count: database.sum(id), codes, stacks: variants.map(({ stack }) => stack), lastSeenAt: Date.parse(lastSeenAt) - START };
        };
        const FOUND = ["lib/x.ts:1:1"];
        const signal = MINUTE + 20 * SECOND;
        expect(stored(keyOf("known failed"))).toEqual({ count: 2, codes: ["1", "2"], stacks: [FOUND, FOUND], lastSeenAt: signal });
        expect(stored(keyOf("elsewhere failed"))).toEqual({ count: 1, codes: ["other", "2"], stacks: [FOUND], lastSeenAt: signal + SECOND });
        expect(stored(keyOf("new failed"))).toEqual({ count: 1, codes: ["2"], stacks: [FOUND], lastSeenAt: signal + 2 * SECOND });
        expect(stored(COMMON)).toEqual({ count: 1, codes: ["other", "2"], stacks: [FOUND], lastSeenAt: signal + 3 * SECOND });
        expect(statements).toBe(15);
        expect(ownLines()).toEqual([]);
    });

    it("the numbers are written and the codes are not: the log says that something can be missing", async () => {
        database.openElsewhere(keyOf("a failed"));
        await pass(90 * SECOND);
        collector.beginStop();
        fail("a failed", { code: "1" });
        database.outcome = (what) => (what === "details" ? "refused" : "done");

        await end();

        expect([database.sum(), database.open(keyOf("a failed"))!.codes]).toEqual([1, ["other"]]);
        expect(ownLines()).toEqual([expect.stringMatching(/^\[monitoring\] the last write before the end was not completed \(Error\b.*\): what was collected since the one before it can be missing$/)]);
    });

    it("what a request that is still running brings during the last write is not said to be written", async () => {
        await pass(90 * SECOND);
        fail("a failed");
        database.outcome = (what) => {
            if (what === "totals") fail("b failed");
            return "done";
        };

        await end();

        expect([database.sum(), database.open(keyOf("b failed"))]).toEqual([1, undefined]);
        expect(ownLines()).toEqual([INCOMPLETE("not all of it was taken")]);
    });

    it("a database that does not answer holds the end for two seconds, not longer, and the log says that something can be missing", async () => {
        await pass(90 * SECOND);
        collector.count("mail.sent");
        database.outcome = () => "silent";

        const { tookMs, asked } = await end();

        expect(tookMs).toBe(2000);
        expect(asked).toHaveLength(1);
        expect(ownLines()).toEqual([INCOMPLETE("no end within 2 s")]);
    });

    it("the same when the write under way has got no answer: no second query beside it", async () => {
        await pass(5 * MINUTE - SECOND);
        database.outcome = () => "silent";
        await pass(1500, 500);
        expect(database.atOnce).toBe(1);

        const { tookMs, asked } = await end(2 * SECOND);

        expect(tookMs).toBe(2000);
        expect(asked).toEqual([]);
        expect(ownLines()).toEqual([INCOMPLETE("no end within 2 s")]);
    });

    it("a database that cannot be reached does not hold the end, and the log says that something can be missing", async () => {
        await pass(5 * MINUTE);
        database.outcome = () => "refused";
        fail("a failed");
        await pass(2 * MINUTE);
        expect(ownLines()).toHaveLength(1);

        const { tookMs } = await end();

        expect(tookMs).toBeLessThanOrEqual(100);
        expect(ownLines().slice(1)).toEqual([expect.stringMatching(/^\[monitoring\] the last write before the end was not completed \(Error\b.*\): what was collected since the one before it can be missing$/)]);
    });

    it("more than 15 statements can write: the numbers that fit are written, and the log says that something can be missing", async () => {
        fail("known failed");
        await pass(MINUTE);
        database.outcome = () => "refused";
        for (let hour = 0; hour < 47; hour++) {
            for (const name of COUNTER_NAMES) collector.count(name);
            for (const operation of ["known failed", "a failed"]) fail(operation);
            await pass(HOUR, 10 * MINUTE);
        }
        // Another process has taken all places of these 24 hours.
        for (let i = 0; i < 50; i++) database.openElsewhere(`${i}`);
        database.outcome = () => "done";

        const { asked, statements } = await end();

        expect(asked).toEqual(["details", "find", "create", "create", "totals", "totals", "totals"]);
        expect(statements).toBeLessThanOrEqual(15);
        expect(ownLines().at(-1)).toBe(INCOMPLETE("15 statements were not enough"));
    });
});
