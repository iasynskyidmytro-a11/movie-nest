import { spawn } from "node:child_process";
import path from "node:path";
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { createPrismaClient } from "@/lib/create-prisma-client";
import { Collector } from "@/lib/monitoring/collector";
import type { CounterName } from "@/lib/monitoring/counter-names";
import { Counters, type TotalRow } from "@/lib/monitoring/counters";
import { COMMON, type IncidentDetails, type StoredVariant, type WantedIncident } from "@/lib/monitoring/incidents";
import { revokeAllSessions, revokeSession } from "@/lib/auth/sessions";
import { readReport } from "@/lib/monitoring/report";
import { HOURLY_INCREMENTS, MonitoringStore } from "@/lib/monitoring/store";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

/**
 * The statements of the monitoring against a REAL PostgreSQL: totals that are
 * written twice or late, the limit of new incidents for many processes at once,
 * the days, also with writes that arrive weeks late or meanwhile, what is closed, told
 * of and deleted and what has to stay, and the report.
 *
 * The database: `__tests__/helpers/test-database.ts`. What this file does to it
 * beyond that start: it writes and deletes all rows of "MonitoringCounter" and
 * "Incident", holds one lock of the monitoring for two seconds, and creates one
 * empty schema and drops it again (a database without the tables).
 */

vi.mock("@/lib/prisma", async () => (await import("../helpers/test-database")).prismaModule);

const TEST_URL = (process.env.TEST_DATABASE_URL ?? "").trim();
const LIMITS = { connections: 1, statementTimeoutMs: 2000, lockTimeoutMs: 1000 };
const [HOUR, DAY] = [3_600_000, 86_400_000];
const [A, B] = ["mail.sent", "tmdb.calls"] as const satisfies readonly CounterName[];
const S = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** The beginning of the hour that was so many days ago. */
const daysAgo = (days: number) => Math.floor((Date.now() - days * DAY) / HOUR) * HOUR;

let db: TestDatabase;
let store: MonitoringStore;
const said = (["error", "warn"] as const).map((method) => vi.spyOn(console, method));
const lines = () => said.flatMap((spy) => spy.mock.calls.map(([line]) => String(line)));

beforeAll(async () => {
    db = await openTestDatabase("monitoring");
    store = new MonitoringStore(db.connect(LIMITS));
}, 60_000);
const empty = async () => {
    await db.raw.monitoringCounter.deleteMany();
    await db.raw.incident.deleteMany();
};
afterAll(async () => {
    await empty();
    await db.close();
});
beforeEach(async () => {
    await empty();
    for (const spy of said) spy.mockReset().mockImplementation(() => {});
});

const hour = (name: CounterName | "process.minutes", series: number, startsAt: number, value: number): TotalRow => ({ period: "hour", name, series: S(series), startsAt, value });
const ofIncident = (id: string, series: number, value: number): TotalRow => ({ period: "total", name: id, series: S(series), startsAt: 0, value });
const values = async (where: object) => (await db.raw.monitoringCounter.findMany({ where, orderBy: [{ startsAt: "asc" }, { series: "asc" }] })).map(({ value }) => Number(value));
const variant = (id: string, stack: string[] = []): StoredVariant => ({ id, version: "commit abc1234", firstAt: new Date().toISOString(), description: null, query: null, stack });

function wanted(name: string, more: Partial<WantedIncident> = {}): WantedIncident {
    const now = new Date().toISOString();
    return { id: `INC-${name}`, key: `app\n${name}\nTypeError`, subsystem: "app", operation: name, kind: "TypeError", openedAt: now, lastSeenAt: now, variants: [], codes: [], codesDropped: false, needsPlace: true, ...more };
}
const details = (id: string, more: Partial<IncidentDetails> = {}): IncidentDetails => ({ id, lastSeenAt: new Date().toISOString(), variants: [], codes: [], codesDropped: false, ...more });

/** So many incidents of the last 24 hours. */
const usePlaces = (count: number, createdAt = new Date()) => db.raw.incident.createMany({
    data: Array.from({ length: count }, (_, i) => ({ id: `INC-OLD${i}`, openKey: `old ${i}`, subsystem: "app", operation: `old ${i}`, kind: "Error", createdAt, openedAt: createdAt, lastSeenAt: createdAt })),
});

function collector(client = db.connect(LIMITS)): Collector {
    const one = new Collector(new MonitoringStore(client), "commit abc1234");
    one.start();
    return one;
}
const fail = (to: Collector, operation: string, code: string | null = null) =>
    to.error({ operation, kind: "TypeError", description: "a property of undefined is read", query: null, places: [], code, err: new TypeError("FAKE") });

describe("running totals", () => {
    it("a write that is repeated, or arrives after a later one, changes nothing", async () => {
        const at = daysAgo(0);
        const first = [hour(A, 1, at, 5), hour(B, 1, at, 1), ofIncident("INC-X", 1, 5)];
        const second = [hour(A, 1, at, 8), ofIncident("INC-X", 1, 9)];

        for (const rows of [first, first, second, first]) await store.writeTotals(rows);

        expect(await values({ name: A })).toEqual([8]);
        expect(await values({ name: B })).toEqual([1]);
        expect(await values({ name: "INC-X" })).toEqual([9]);
    });

    it("a thousand rows are one statement, and the numbers may be large", async () => {
        const rows = Array.from({ length: 1000 }, (_, i) => hour(A, i, daysAgo(0), 9_000_000_000_000 + i));

        await store.writeTotals(rows);

        expect((await values({ name: A })).sort()).toEqual(rows.map(({ value }) => value));
    });
});

describe("a new incident", () => {
    it("is created once for a key, also when the answer to the first try was lost", async () => {
        await store.create([wanted("ONE")]);

        expect(await store.create([wanted("ONE", { id: "INC-OTHER" })])).toEqual(new Map([["app\nONE\nTypeError", "INC-ONE"]]));
        expect(await store.findOpen(["app\nONE\nTypeError", "app\nTWO\nTypeError"])).toEqual(new Map([["app\nONE\nTypeError", "INC-ONE"]]));
        expect(await db.raw.incident.count()).toBe(1);
    });

    it("eight processes at once with 40 new errors each, when 45 of 50 places are taken: five are created, and every error is counted", async () => {
        await usePlaces(45);
        const processes = Array.from({ length: 8 }, () => collector());
        processes.forEach((one, i) => { for (let n = 0; n < 40; n++) for (let times = 0; times <= n % 3; times++) fail(one, `${i} ${n} failed`); });

        await Promise.all(processes.map((one) => one.stop()));

        const created = await db.raw.incident.findMany({ where: { NOT: { id: { startsWith: "INC-OLD" } } } });
        expect(created.filter(({ operation }) => operation !== "many different errors")).toHaveLength(5);
        expect(created).toHaveLength(6);
        expect((await values({ period: "total" })).reduce((sum, value) => sum + value, 0)).toBe(8 * (14 * 1 + 13 * 2 + 13 * 3));
        expect(lines().filter((line) => line.startsWith("[monitoring] what"))).toEqual([]);
    });

    it("an incident that is older than 24 hours, and the common one, take no place", async () => {
        await usePlaces(49);
        await store.create([wanted("COMMON", { operation: "many different errors", needsPlace: false })]);
        expect([...(await store.create([wanted("50"), wanted("51")])).values()]).toEqual(["INC-50"]);
        expect([...(await store.create([wanted("51"), wanted("COMMON-2", { operation: "many different errors", needsPlace: false })])).values()]).toEqual(["INC-COMMON-2"]);

        await db.raw.incident.update({ where: { id: "INC-OLD7" }, data: { createdAt: new Date(Date.now() - DAY - 60_000) } });

        expect([...(await store.create([wanted("51"), wanted("52")])).values()]).toEqual(["INC-51"]);
    });

    it("when another process holds the lock, it waits a second and gives up, and nothing is created", async () => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        let isHeld!: () => void;
        const holding = new Promise<void>((resolve) => { isHeld = resolve; });
        const other = db.inTransaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(7316402901)`;
            isHeld();
            await held;
        });
        await holding;

        const started = performance.now();
        await expect(store.create([wanted("ONE")])).rejects.toMatchObject({ meta: { code: "55P03" } });
        const waited = performance.now() - started;
        // What asks for no lock is not held up.
        await store.writeTotals([hour(A, 1, daysAgo(0), 1)]);
        release();
        await other;

        expect(waited).toBeGreaterThan(900);
        expect(waited).toBeLessThan(1900);
        expect(await db.raw.incident.count()).toBe(0);
    });
});

describe("the details of an incident", () => {
    it("two processes add to one: five stacks at most, each once, a stack whose places were found later replaces the first form of it", async () => {
        await store.create([wanted("ONE", { variants: [variant("a", [".next/x.js:1:1"]), variant("b")] })]);

        const open = await store.writeDetails([
            details("INC-ONE", { variants: [variant("c"), variant("a", ["lib/x.ts:1:1"]), variant("d"), variant("e"), variant("f")] }),
            details("INC-NONE"),
        ]);

        const { variants } = await db.raw.incident.findUniqueOrThrow({ where: { id: "INC-ONE" } });
        expect(open).toEqual(new Set(["INC-ONE"]));
        expect((variants as unknown as StoredVariant[]).map(({ id, stack }) => [id, ...stack])).toEqual([["a", "lib/x.ts:1:1"], ["b"], ["c"], ["d"], ["e"]]);
    });

    describe("what is known of a stack never gets worse", () => {
        const [T1, T2, T3, T4] = [1, 2, 3, 4].map((day) => `2030-01-0${day}T10:00:00.000Z`);
        const [IN_BUILD, FOUND] = [[".next/x.js:1:1", ".next/x.js:2:2"], ["lib/x.ts:1:1", "lib/y.ts:2:2"]];
        const said = (firstAt: string, version: string, stack: string[], more: Partial<StoredVariant> = {}): StoredVariant => ({ ...variant("a", stack), firstAt, version, ...more });
        const stored = async (id = "INC-ONE") => (await db.raw.incident.findUniqueOrThrow({ where: { id } })).variants as unknown as StoredVariant[];

        it.each<[string, StoredVariant, StoredVariant, Partial<StoredVariant>]>([
            ["the same process again, with the places it found",         said(T1, "1.0", IN_BUILD), said(T1, "1.0", FOUND), { firstAt: T1, version: "1.0", stack: FOUND }],
            ["a process that started anew and has read no map yet",      said(T1, "1.0", FOUND), said(T2, "1.0", IN_BUILD), { firstAt: T1, version: "1.0", stack: FOUND }],
            ["...or has not looked for a place at all",                  said(T1, "1.0", IN_BUILD), said(T2, "1.0", []),    { firstAt: T1, version: "1.0", stack: IN_BUILD }],
            ["a later version that found the same places",               said(T1, "1.0", FOUND), said(T2, "2.0", ["lib/x.ts:9:1", "lib/y.ts:9:2"]), { firstAt: T1, version: "1.0", stack: FOUND }],
            ["a late write of an earlier error, without the places",     said(T2, "2.0", FOUND), said(T1, "1.0", IN_BUILD), { firstAt: T1, version: "1.0", stack: FOUND, stackVersion: "2.0" }],
            ["a late write of an earlier error, with places of its own", said(T2, "2.0", FOUND), said(T1, "1.0", ["lib/x.ts:9:1", "lib/y.ts:9:2"]), { firstAt: T1, version: "1.0", stack: ["lib/x.ts:9:1", "lib/y.ts:9:2"] }],
            ["a later version that found what the first did not",        said(T1, "1.0", IN_BUILD), said(T2, "2.0", FOUND), { firstAt: T1, version: "1.0", stack: FOUND, stackVersion: "2.0" }],
            ["one place of the source is worth more than two in the build", said(T1, "1.0", IN_BUILD), said(T2, "1.0", ["lib/x.ts:1:1"]), { firstAt: T1, version: "1.0", stack: ["lib/x.ts:1:1"] }],
            ["words that the later write does not have",                 said(T1, "1.0", FOUND, { description: "d", query: "user.update" }), said(T2, "1.0", FOUND), { description: "d", query: "user.update", stack: FOUND }],
        ])("%s", async (_what, first, second, expected) => {
            await store.create([wanted("ONE", { variants: [first] })]);

            for (let i = 0; i < 2; i++) await store.writeDetails([details("INC-ONE", { variants: [second] })]);

            const [only, ...more] = await stored();
            expect(only).toEqual({ ...first, ...expected });
            expect(more).toEqual([]);
        });

        it("in whatever order five writes of three versions arrive, and one of them twice, the same is stored", async () => {
            const writes = [said(T1, "0.9", IN_BUILD), said(T2, "1.0", FOUND), said(T3, "1.0", []), said(T3, "2.0", ["lib/x.ts:5:1"]), said(T4, "2.0", IN_BUILD)];
            const ordersOf = <T,>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((one, i) => ordersOf(list.toSpliced(i, 1)).map((rest) => [one, ...rest])));
            const orders = ordersOf(writes);
            const nameOf = (i: number) => String(i).padStart(3, "0");
            // The table has a place for each: the limit of new incidents is not what this is about.
            await db.raw.incident.createMany({ data: orders.map(([first], i) => {
                const { openedAt, lastSeenAt } = wanted(nameOf(i));
                return { id: `INC-${nameOf(i)}`, openKey: nameOf(i), subsystem: "app", operation: nameOf(i), kind: "TypeError", createdAt: openedAt, openedAt, lastSeenAt, variants: [first] };
            }) });

            for (const turn of [1, 2, 3, 4, 2]) {
                await store.writeDetails(orders.map((order, i) => details(`INC-${nameOf(i)}`, { variants: [order[turn]] })));
            }

            const all = await db.raw.incident.findMany();
            expect(all).toHaveLength(120);
            const different = new Set(all.map(({ variants }) => JSON.stringify((variants as unknown as StoredVariant[]).map(({ firstAt, version, stack, stackVersion }) => [firstAt, version, stack, stackVersion]))));
            expect([...different]).toEqual([JSON.stringify([[T1, "0.9", FOUND, "1.0"]])]);
        });

        it("five are kept, in the common incident as well, and what each is about stays with it", async () => {
            const five = ["a", "b", "c", "d", "e"].map((id) => ({ ...variant(id, FOUND), firstAt: T2, operation: `${id} failed`, kind: "TypeError" }));
            await store.create([wanted("ONE", { variants: five })]);

            await store.writeDetails([details("INC-ONE", { variants: [{ ...variant("f", FOUND), firstAt: T1 }, { ...five[1], firstAt: T1, stack: [] }, { ...five[4], firstAt: T3, stack: IN_BUILD }] })]);

            expect(await stored()).toEqual([five[0], { ...five[1], firstAt: T1 }, ...five.slice(2)]);
        });

        it("two processes one after the other, the second of a later version: the first error keeps its time and its version", async () => {
            const run = async (version: string) => {
                const one = new Collector(new MonitoringStore(db.connect(LIMITS)), version);
                one.start();
                fail(one, "a failed");
                await one.stop();
            };
            await run("commit 1111111");
            const [{ id }] = await db.raw.incident.findMany();
            const [before] = await stored(id);

            await run("commit 2222222");
            // It learns of the incident first, and hands its details on with the next write.
            const later = new Collector(new MonitoringStore(db.connect(LIMITS)), "commit 3333333");
            fail(later, "a failed");
            const writeAll = () => (later as unknown as { writeAll(): Promise<void> }).writeAll();
            await writeAll();
            await writeAll();

            expect(before.version).toBe("commit 1111111");
            expect(await stored(id)).toEqual([before]);
            expect(await values({ name: id })).toEqual([1, 1, 1]);
        });
    });

    it("the 51st code pushes the first one out, one that comes again is the last one, and the time does not go back", async () => {
        const codes = Array.from({ length: 50 }, (_, i) => String(i + 1));
        const late = new Date(Date.now() + HOUR).toISOString();
        await store.create([wanted("ONE", { codes, lastSeenAt: late })]);
        const read = () => db.raw.incident.findUniqueOrThrow({ where: { id: "INC-ONE" } });

        await store.writeDetails([details("INC-ONE", { codes: ["3"] })]);
        expect(await read()).toMatchObject({ codes: [...codes.filter((code) => code !== "3"), "3"], codesDropped: false });

        await store.writeDetails([details("INC-ONE", { codes: ["51"] })]);
        const { codes: now, codesDropped, lastSeenAt } = await read();
        expect([now.length, now[0], now.at(-1), codesDropped, lastSeenAt.toISOString()]).toEqual([50, "2", "51", true, late]);
    });

    it("the last write of a process adds its codes, its stack and its time to an incident that is open, and to the common one when no place is left", async () => {
        const before = new Date(Date.now() - DAY).toISOString();
        const others = { openedAt: before, lastSeenAt: before, codes: ["other"], variants: [variant("other")] };
        await usePlaces(50);
        await store.create([
            wanted("a failed", { ...others, needsPlace: false }),
            wanted("COMMON", { ...others, key: ["app", COMMON.operation, COMMON.kind].join("\n"), operation: COMMON.operation, kind: COMMON.kind, needsPlace: false }),
        ]);
        const one = collector(), from = new Date();

        one.beginStop();
        fail(one, "a failed", "1");
        fail(one, "no place failed", "2");
        await one.stop();

        const read = (id: string) => db.raw.incident.findUniqueOrThrow({ where: { id } });
        for (const [id, code, operation] of [["INC-a failed", "1", undefined], ["INC-COMMON", "2", "no place failed"]] as const) {
            const { codes, variants, lastSeenAt } = await read(id);
            expect(codes).toEqual(["other", code]);
            expect(variants).toEqual([expect.objectContaining({ id: "other" }), expect.objectContaining({ version: "commit abc1234", ...(operation && { operation }) })]);
            expect(lastSeenAt.getTime()).toBeGreaterThanOrEqual(from.getTime());
            expect(await values({ name: id })).toEqual([1]);
        }
        expect(lines()).toEqual([]);
    });

    it("a closed one takes nothing, and the errors after it belong to a new one; opened again it takes both", async () => {
        const one = collector();
        fail(one, "a failed");
        await one.stop();
        const first = await db.raw.incident.findFirstOrThrow();
        await db.raw.incident.update({ where: { id: first.id }, data: { openKey: null, closedAt: new Date() } });

        expect(await store.writeDetails([details(first.id, { codes: ["1"] })])).toEqual(new Set());
        const two = collector();
        for (let i = 0; i < 2; i++) fail(two, "a failed");
        await two.stop();
        const second = await db.raw.incident.findFirstOrThrow({ where: { openKey: { not: null } } });
        expect([await values({ name: first.id }), await values({ name: second.id })]).toEqual([[1], [2]]);

        await db.raw.incident.update({ where: { id: second.id }, data: { openKey: null, closedAt: new Date() } });
        await db.raw.incident.update({ where: { id: first.id }, data: { openKey: first.openKey, closedAt: null } });
        const three = collector();
        for (let i = 0; i < 4; i++) fail(three, "a failed");
        await three.stop();
        expect((await values({ name: first.id })).sort()).toEqual([1, 4]);
        expect(await db.raw.incident.count()).toBe(2);
    });
});

describe("what the notices ask", () => {
    const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
    const incident = (id: string, more: object) => ({ id, openKey: id, subsystem: "app", operation: id, kind: "Error", createdAt: ago(48), openedAt: ago(48), lastSeenAt: ago(1), ...more });
    const row = (id: string) => db.raw.incident.findUniqueOrThrow({ where: { id } });

    it("24 hours without an error close an incident, 23 do not; the next error makes a new one, and the closed one stays as it is", async () => {
        await db.raw.incident.createMany({ data: [incident("INC-23", { lastSeenAt: ago(23) }), incident("INC-25", { openKey: "app\na failed\nTypeError", lastSeenAt: ago(25) }), incident("INC-BEFORE", { openKey: null, closedAt: ago(72), lastSeenAt: ago(96) })] });
        const before = await row("INC-BEFORE");

        await store.closeSilent();

        expect(await row("INC-23")).toMatchObject({ openKey: "INC-23", closedAt: null });
        const closed = await row("INC-25");
        expect(closed).toMatchObject({ openKey: null, closedBecause: "no error for 24 hours", noticeSentAt: null });
        expect(Math.abs(closed.closedAt!.getTime() - Date.now())).toBeLessThan(HOUR);
        expect(await row("INC-BEFORE")).toEqual(before);

        const one = collector();
        fail(one, "a failed");
        await one.stop();
        expect(await row("INC-25")).toEqual(closed);
        expect(await db.raw.incident.findFirst({ where: { openKey: "app\na failed\nTypeError" } })).toMatchObject({ closedAt: null, noticeSentAt: null });
    });

    it("what is open and what nobody was told of is read, the most errors first, with the first place that is code of the app; told of, a closed one is not read again", async () => {
        const first = { ...variant("1", [".next/server/chunks/1.js:1:1", "lib/x.ts:2:3", "lib/y.ts:4:5"]), description: "a property of undefined is read" };
        await db.raw.incident.createMany({ data: [
            incident("INC-TOLD", { noticeSentAt: ago(5) }),
            incident("INC-NEW", { variants: [first, variant("2", ["lib/z.ts:1:1"])] }),
            incident("INC-CLOSED", { openKey: null, closedAt: ago(2), variants: [variant("1", [".next/server/chunks/1.js:1:1"])] }),
            incident("INC-OVER", { openKey: null, closedAt: ago(2), noticeSentAt: ago(5) }),
        ] });
        await store.writeTotals([ofIncident("INC-NEW", 1, 5), ofIncident("INC-NEW", 2, 6), ofIncident("INC-TOLD", 1, 7)]);

        const found = await store.findToTell();
        expect(found.map(({ id, errors, isOpen, toldAt, place }) => [id, errors, isOpen, toldAt !== null, place])).toEqual([
            ["INC-NEW", 11, true, false, "lib/x.ts:2:3"],
            ["INC-TOLD", 7, true, true, null],
            ["INC-CLOSED", 0, false, false, null],
        ]);
        expect(found[0]).toMatchObject({ operation: "INC-NEW", kind: "Error", version: "commit abc1234", description: "a property of undefined is read", openedAt: expect.any(Date), lastSeenAt: expect.any(Date) });

        await store.markTold(["INC-NEW", "INC-CLOSED"]);
        expect((await store.findToTell()).map(({ id, toldAt }) => [id, toldAt !== null])).toEqual([["INC-NEW", true], ["INC-TOLD", true]]);
    });

    it("with 1,000 incidents that wait and 20,000 counts the reading stays far below its limit", async () => {
        await db.raw.incident.createMany({ data: Array.from({ length: 1000 }, (_, i) => incident(`INC-${i}`, { variants: Array.from({ length: 5 }, (_unused, n) => variant(String(n), Array<string>(20).fill("lib/some-folder/some-module.ts:100:20"))) })) });
        for (let series = 0; series < 20; series++) await store.writeTotals(Array.from({ length: 1000 }, (_, i) => ofIncident(`INC-${i}`, series, i)));

        const from = performance.now();
        const found = await store.findToTell();

        expect(performance.now() - from).toBeLessThan(1000);
        expect([found.length, found[0].id, found[0].errors]).toEqual([1000, "INC-999", 999 * 20]);
    });
});

describe("processes of their own", () => {
    const run = (times: number) => new Promise<string[]>((resolve, reject) => {
        const child = spawn(process.execPath, [path.join("node_modules", "tsx", "dist", "cli.mjs"), "--tsconfig", "tsconfig.json", path.join("__tests__", "helpers", "monitoring-process.ts"), String(times)], {
            env: { ...process.env, NODE_ENV: "production" },
            timeout: 30_000,
        });
        let out = "";
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { out += chunk; });
        child.on("error", reject);
        child.on("close", () => resolve(out.trim().split(/\r?\n/)));
    });

    it("four at once with the same error, and one more in the same hour: one incident, and every number is the sum of all", async () => {
        const said = [...(await Promise.all([100, 200, 300, 400].map(run))), await run(50)];
        expect(said[0]).toEqual([
            ...Array(3).fill("[test] many processes failed: TypeError"),
            "[test] many processes failed: TypeError - 97 more since the last line about it",
        ]);

        const incidents = await db.raw.incident.findMany();
        expect(incidents).toHaveLength(1);
        expect(incidents[0]).toMatchObject({ operation: "[test] many processes failed", kind: "TypeError" });
        const sum = async (where: object) => (await values(where)).reduce((all, value) => all + value, 0);
        expect(await sum({ name: incidents[0].id })).toBe(1050);
        expect(await sum({ period: "hour", name: "mail.sent" })).toBe(1050);
        expect(await sum({ period: "hour", name: "errors.app" })).toBe(1050);
        expect(await sum({ period: "hour", name: "process.starts" })).toBe(5);
    }, 60_000);
});

describe("the days", () => {
    const increments = (name: string) => db.raw.$queryRaw<Array<{ at: Date; n: number }>>`
        SELECT "startsAt" AS "at", sum("increment")::int AS "n" FROM (${HOURLY_INCREMENTS}) h WHERE "name" = ${name} GROUP BY 1 ORDER BY 1`;
    const midnight = (days: number) => Math.floor(Date.now() / DAY) * DAY - days * DAY;
    const dayValues = (name: string) => values({ period: "day", name });

    it("a day has what each process brought in it: a total counts from the last one before, also of another day", async () => {
        await store.writeTotals([
            hour(A, 1, midnight(3) + 5 * HOUR, 10), hour(A, 1, midnight(3) + 9 * HOUR, 12), hour(A, 1, midnight(1), 15),
            hour(A, 2, midnight(3) + 9 * HOUR, 100),
            hour(A, 1, midnight(0), 1000),
        ]);

        expect(await store.writeDays()).toBe(true);

        const days = await db.raw.monitoringCounter.findMany({ where: { period: "day" }, orderBy: { startsAt: "asc" } });
        expect(days.map(({ startsAt, value }) => [startsAt.getTime(), Number(value)])).toEqual([[midnight(3), 112], [midnight(1), 3]]);
    });

    it("an hour that is written late corrects its day and the one after it", async () => {
        await store.writeTotals([hour(A, 1, midnight(1), 15), hour("process.minutes", 1, midnight(1), 1)]);
        await store.writeDays();
        expect(await dayValues(A)).toEqual([15]);

        await store.writeTotals([hour(A, 1, midnight(2), 9)]);
        await store.writeDays();

        expect(await dayValues(A)).toEqual([9, 6]);
    });

    it.each([10, 79])("40 hours that could not be written arrive %i days late, and nobody knows whether they did: every event is in its day once", async (days) => {
        const asleep = new Counters();
        const count = (n: number) => { for (let i = 0; i < n; i++) asleep.count(A); };
        const [before, start] = [midnight(days + 2), midnight(days + 1) + HOUR];
        vi.useFakeTimers({ toFake: ["Date"], now: before });
        count(100);
        const confirmed = asleep.rows();
        await store.writeTotals(confirmed);
        asleep.written(confirmed);
        for (let i = 0; i < 40; i++) {
            vi.setSystemTime(start + i * HOUR);
            count(25);
        }
        const underWay = asleep.rows();
        vi.useRealTimers();
        // Another process has done the work of this day.
        await store.writeTotals([hour("process.minutes", 2, daysAgo(1), 60)]);
        await store.writeDays();
        await store.writeState();
        expect(await dayValues(A)).toEqual([100]);

        // It arrives, its answer does not, and it is sent once more. The process goes on with what it takes for unwritten.
        await store.writeTotals(underWay);
        await store.writeTotals(underWay);
        count(3);
        await store.writeTotals(asleep.rows());
        await store.writeDays();

        expect(await dayValues(A)).toEqual([100, 23 * 25, 17 * 25]);
        expect((await increments(A)).at(-1)?.n).toBe(3);
    });

    it.each([
        ["after the work of this day", 0, 80],
        ["before it",                  1, 81],
    ])("the last day that is worked out once more, for an hour that arrives %s", async (_when, doneDaysAgo, last) => {
        await store.writeState();
        await db.raw.monitoringCounter.updateMany({ where: { name: { startsWith: "state." } }, data: { startsAt: new Date(midnight(doneDaysAgo)) } });

        await store.writeTotals([hour(A, 1, midnight(last), 5), hour(B, 1, midnight(last) - HOUR, 7)]);
        await store.writeDays();

        expect(await dayValues(A)).toEqual([5]);
        // One hour earlier is the day before. The hour has it, the day does not.
        expect(await dayValues(B)).toEqual([]);
        expect(await values({ period: "hour", name: B })).toEqual([7]);
    });

    it("only the days that have changed are written again", async () => {
        await store.writeTotals([70, 40, 20, 5].map((days, i) => hour(A, 1, midnight(days), 10 * (i + 1))));
        await store.writeDays();
        await store.writeState();
        // Where a row lies and which transaction wrote it: both change with every update.
        const rows = () => db.raw.$queryRaw<Array<{ row: string }>>`
            SELECT concat("value", ' ', ctid, ' ', xmin) AS "row" FROM "MonitoringCounter" WHERE "period" = 'day' AND "name" = ${A} ORDER BY "startsAt"`;
        const before = await rows();

        await store.writeDays();
        expect(await rows()).toEqual(before);

        await store.writeTotals([hour(A, 1, midnight(30), 25)]);
        await store.writeDays();
        const after = await rows();
        expect(await dayValues(A)).toEqual([10, 10, 5, 5, 10]);
        expect([after[0], after[1], after[4]]).toEqual([before[0], before[1], before[3]]);
        expect(after[3]).not.toEqual(before[2]);
    });

    it("four processes write late hours while two others work the days out: nothing fails, and every event is counted once", async () => {
        const stores = Array.from({ length: 6 }, () => new MonitoringStore(db.connect(LIMITS)));
        await store.writeState();
        let writing = true;
        const writers = stores.slice(0, 4).map(async (one, series) => {
            for (let i = 1; i <= 60; i++) await one.writeTotals([hour(A, series, midnight(76 - i) + series * HOUR, 5 * i), hour(B, series, midnight(76 - i), i)]);
        });
        const workers = stores.slice(4).map(async (one) => {
            let done = 0;
            while (writing) if (await one.writeDays()) done++;
            return done;
        });
        await Promise.all(writers).finally(() => { writing = false; });
        const done = await Promise.all(workers);
        await store.writeDays();

        expect(done.reduce((sum, n) => sum + n)).toBeGreaterThan(1);
        expect(await dayValues(A)).toEqual(Array<number>(60).fill(20));
        expect(await dayValues(B)).toEqual(Array<number>(60).fill(4));
    });

    it("processes that do it at once do not disturb each other", async () => {
        await store.writeTotals(Array.from({ length: 500 }, (_, i) => hour(A, i, midnight(1), 2)));
        const stores = Array.from({ length: 4 }, () => new MonitoringStore(db.connect(LIMITS)));

        const done = await Promise.all(stores.map((one) => one.writeDays()));

        expect(done).toContain(true);
        expect(await dayValues(A)).toEqual([1000]);
    });

    const state = async () => Object.fromEntries((await db.raw.monitoringCounter.findMany({ where: { name: { startsWith: "state." } } })).map(({ name, value }) => [name, Number(value)]));
    const session = (lastActiveAt: Date) => ({ os: "x", browser: "x", createdAt: lastActiveAt, expiresAt: new Date(Date.now() + DAY), lastActiveAt });

    it("the state of the database is written once a day: the first look stays", async () => {
        const users = await Promise.all(["one", "two", "three"].map((label) => db.newUser(label)));
        // Two sessions of one person, one that was not used for a day, and one person without any.
        await db.raw.userSession.createMany({ data: [
            { userId: users[0].id, ...session(new Date()) }, { userId: users[0].id, ...session(new Date(Date.now() - 23 * HOUR)) },
            { userId: users[1].id, ...session(new Date(Date.now() - 25 * HOUR)) },
        ] });

        await store.writeState();
        await db.removeUsers();
        const first = await state();
        await store.writeState();

        expect(first).toEqual({ "state.active_users": 1, "state.users": 3, "state.titles": 0, "state.database_bytes": expect.any(Number) });
        expect(first["state.database_bytes"]).toBeGreaterThan(1_000_000);
        expect(await state()).toEqual(first);
    });

    it("active users are counted by the sessions that are left: who has ended them all is missing, who has one of them left is not", async () => {
        const [gone, stays] = await Promise.all(["gone", "stays"].map((label) => db.newUser(label)));
        const add = (userId: string, hoursAgo: number) => db.raw.userSession.create({ data: { userId, ...session(new Date(Date.now() - hoursAgo * HOUR)) } });
        await add(gone.id, 0);
        await add(gone.id, 1);
        await add(stays.id, 2);
        const ended = await add(stays.id, 0);

        expect(await revokeAllSessions(gone.id)).toBe(2);
        expect(await revokeSession(stays.id, ended.id)).toBe(true);
        await store.writeState();
        await db.removeUsers();

        expect(await state()).toMatchObject({ "state.active_users": 1, "state.users": 2 });
    });

    it("a process that lives on while one of its counters stands still for more than 90 days: the next value is not the whole total", async () => {
        const up = Array.from({ length: 13 }, (_, i) => hour("process.minutes", 1, daysAgo(120 - 10 * i), 1000 * (i + 1)));
        await store.writeTotals([hour(A, 1, daysAgo(130), 400), hour(A, 1, daysAgo(119), 500), ...up]);
        await store.writeDays();
        await store.writeState();

        expect(await store.deleteOldHours()).toBe(true);
        expect(await values({ period: "hour", name: A })).toEqual([500]);

        await store.writeTotals([hour(A, 1, daysAgo(0), 503)]);
        expect((await increments(A)).at(-1)?.n).toBe(3);
        // Deleted again and again it stays right.
        await store.deleteOldHours();
        expect((await increments(A)).at(-1)?.n).toBe(3);
        await store.writeDays();
        expect(await dayValues(A)).toEqual([400, 100]);
    });

    it("a process that was cut off for more than 90 days, while another one deleted its rows: only what came meanwhile is added", async () => {
        const cutOff = new Counters();
        vi.useFakeTimers({ toFake: ["Date"], now: daysAgo(100) });
        for (let i = 0; i < 500; i++) cutOff.count(A);
        const before = cutOff.rows();
        vi.useRealTimers();
        await store.writeTotals(before);
        cutOff.written(before);
        await store.writeTotals([hour("process.minutes", 2, daysAgo(1), 60)]);
        const chores = async () => { await store.writeDays(); await store.writeState(); await store.deleteOldHours(); };
        await chores();
        expect(await values({ period: "hour", name: A })).toEqual([]);

        for (let i = 0; i < 3; i++) cutOff.count(A);
        await store.writeTotals(cutOff.rows());

        expect((await increments(A)).map(({ n }) => n)).toEqual([500, 3]);
        await chores();
        expect((await increments(A)).at(-1)?.n).toBe(3);
        expect(await dayValues(A)).toEqual([500]);
    });

    it("nothing ran for more than 90 days: the days before that are worked out once, and not again from what the deletion has left", async () => {
        // One process that was asleep, so that the last old row of its counter stays.
        await store.writeTotals([hour(A, 1, daysAgo(102), 400), hour(A, 1, daysAgo(100), 500), hour(A, 1, daysAgo(0), 503)]);

        // The second time is a process that was started on the same day.
        for (let i = 0; i < 2; i++) {
            await store.writeDays();
            await store.writeState();
            await store.deleteOldHours();
        }

        expect(await values({ period: "hour", name: A })).toEqual([500, 503]);
        expect(await dayValues(A)).toEqual([400, 100]);
    });

    it("the deletion of the hours changes no day that is worked out", async () => {
        await store.writeTotals([
            // One that runs, one of whose counters stood still from before the 90 days on, and two that ended.
            ...Array.from({ length: 130 }, (_, i) => hour(A, 1, midnight(130 - i) + 5 * HOUR, 3 * (i + 1))),
            hour(B, 1, midnight(95), 400), hour(B, 1, midnight(2), 410),
            hour(B, 2, midnight(100), 50), hour(B, 2, midnight(92), 60), hour(B, 2, midnight(79), 75),
            hour(B, 3, midnight(120), 1000), hour(B, 3, midnight(91), 1001),
        ]);
        await store.writeDays();
        await store.writeState();
        const all = async () => [await dayValues(A), await dayValues(B)];
        const days = await all();
        expect(days).toEqual([Array<number>(130).fill(3), [1000, 50, 400, 10, 1, 15, 10]]);

        expect(await store.deleteOldHours()).toBe(true);
        expect((await values({ period: "hour" })).length).toBeLessThan(100);
        for (const doneDaysAgo of [0, 1]) {
            await db.raw.monitoringCounter.updateMany({ where: { name: { startsWith: "state." } }, data: { startsAt: new Date(midnight(doneDaysAgo)) } });
            await store.writeDays();
            expect(await all()).toEqual(days);
        }
    });

    it("what an ended process wrote goes whole after 90 days, a batch at a time; what is younger stays", async () => {
        const old = Array.from({ length: 1500 }, (_, i) => hour(i % 2 ? A : B, 1, daysAgo(200) + Math.floor(i / 2) * HOUR, i + 1));
        await store.writeTotals(old.slice(0, 1000));
        await store.writeTotals(old.slice(1000));
        await store.writeTotals([hour(A, 2, daysAgo(89), 7)]);

        expect(await store.deleteOldHours()).toBe(false);
        expect(await store.deleteOldHours()).toBe(true);

        expect(await values({ period: "hour" })).toEqual([7]);
    });

    it("days go after two years", async () => {
        const at = (days: number) => new Date(midnight(days));
        await db.raw.monitoringCounter.createMany({ data: [732, 729].map((days) => ({ period: "day", name: A, series: S(0), startsAt: at(days), value: days })) });

        expect(await store.deleteOldDays()).toBe(true);

        expect(await dayValues(A)).toEqual([729]);
    });

    it("an incident goes with its count 180 days after it was closed; an open one, one opened again and one closed later stay", async () => {
        const long = new Date(Date.now() - 400 * DAY);
        const closed = (days: number) => new Date(Date.now() - days * DAY);
        const incident = (id: string, more: object) => ({ id, subsystem: "app", operation: id, kind: "Error", createdAt: long, openedAt: long, lastSeenAt: long, ...more });
        await db.raw.incident.createMany({ data: [
            incident("INC-GONE", { closedAt: closed(181) }), incident("INC-LATER", { closedAt: closed(179) }),
            incident("INC-OPEN", { openKey: "open" }), incident("INC-AGAIN", { openKey: "again", closedAt: closed(300) }),
        ] });
        await store.writeTotals(["INC-GONE", "INC-LATER", "INC-OPEN", "INC-AGAIN"].map((id, i) => ofIncident(id, i, 5)));
        await store.writeTotals([hour(A, 1, daysAgo(100), 1)]);

        await store.deleteOldHours();
        // Its count goes first.
        await store.deleteOldIncidents();
        expect(await db.raw.incident.count()).toBe(4);
        await store.deleteOldTotals();
        await store.deleteOldIncidents();

        expect((await db.raw.incident.findMany({ orderBy: { id: "asc" } })).map(({ id }) => id)).toEqual(["INC-AGAIN", "INC-LATER", "INC-OPEN"]);
        expect(await values({ period: "total" })).toEqual([5, 5, 5]);
    });
});

describe("a database without the tables", () => {
    it("the process goes on, with one line that says so", async () => {
        await db.raw.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "monitoring_test_empty"');
        const url = new URL(TEST_URL);
        url.searchParams.set("schema", "monitoring_test_empty");
        const client = createPrismaClient({ url: url.toString(), log: [], ...LIMITS });
        try {
            const one = collector(client);
            expect(fail(one, "a failed")).toBe(true);
            await one.stop();
            await one.stop();

            expect(lines()).toEqual([expect.stringContaining("a table is missing: a migration may not have been applied")]);
        } finally {
            await client.$disconnect();
            await db.raw.$executeRawUnsafe('DROP SCHEMA "monitoring_test_empty" CASCADE');
        }
    });
});

describe("the report", () => {
    const report = (what?: string) => readReport(db.raw, what);

    it("the numbers, the open incidents and the days; it changes nothing", async () => {
        await usePlaces(2, new Date(Date.now() - 2 * HOUR));
        await store.writeTotals([
            ofIncident("INC-OLD0", 1, 40), ofIncident("INC-OLD0", 2, 2),
            hour("cache.title.stored", 1, daysAgo(0), 30), hour("cache.title.missing", 1, daysAgo(0), 10),
            hour("tmdb.retries.limited", 1, daysAgo(2), 5), hour("tmdb.retries.limited", 1, daysAgo(0), 7),
            hour("refused.reads", 1, daysAgo(0), 3), hour("process.minutes", 1, daysAgo(2), 60),
        ]);
        await store.writeDays();
        await store.writeState();
        const before = await db.raw.monitoringCounter.count();

        const text = await report();

        expect(text).toContain("## Open incidents: 2");
        expect(text).toMatch(/\| INC-OLD0 \| `old 0` \| `Error` \| 42 \|/);
        expect(text).toContain("| - repeated after 429 | 2 | 7 |");
        expect(text).toContain("| Refused with 429: Reads | 3 | 3 |");
        expect(text).toContain("| Refused with 429: Actions | 0 | 0 |");
        expect(text).toContain("| title | 40 | 75.0% | 0 | 10 | 0 |");
        expect(text.split("## Days")[1].match(/^\| \d{4}-\d\d-\d\d \|.*$/gm)).toHaveLength(2);
        expect(text).toContain("| Active in 24 hours, by the sessions left |");
        expect(await db.raw.monitoringCounter.count()).toBe(before);
    });

    it("the hours in which the database, TMDb or the mail failed: what each of them brought, of all processes, the last one first", async () => {
        const hoursAgo = (hours: number) => daysAgo(0) - hours * HOUR;
        await store.writeTotals([
            // A total from before the 7 days, that stands still in its last hour.
            hour("errors.database", 1, daysAgo(7), 100), hour("errors.database", 1, hoursAgo(30), 115), hour("errors.database", 1, hoursAgo(29), 115),
            hour("errors.database", 2, hoursAgo(30), 5),
            // What was stored went to the visitor: no error, but calls that failed.
            hour("tmdb.ended.server_error", 1, hoursAgo(20), 3), hour("tmdb.ended.no_answer", 1, hoursAgo(20), 1),
            hour("errors.tmdb", 1, hoursAgo(10), 9), hour("tmdb.ended.token_refused", 1, hoursAgo(10), 9),
            hour("mail.failed", 1, hoursAgo(0), 1),
            // No failure of one of the three.
            hour("errors.app", 1, hoursAgo(5), 4), hour("tmdb.ended.ok", 1, hoursAgo(5), 4), hour("tmdb.ended.not_found", 1, hoursAgo(5), 4), hour("mail.sent", 1, hoursAgo(5), 4),
        ]);

        const [, hours] = (await report()).split(/^## Hours .*$/m);

        const at = (ago: number) => `${new Date(hoursAgo(ago)).toISOString().slice(0, 13).replace("T", " ")}:00 UTC`;
        expect(hours.split("\n## ")[0].match(/^\| \d.*$/gm)).toEqual([
            `| ${at(0)} | 0 | 0 | 0 | 1 |`,
            `| ${at(10)} | 0 | 9 | 9 | 0 |`,
            `| ${at(20)} | 0 | 0 | 4 | 0 |`,
            `| ${at(30)} | 20 | 0 | 0 | 0 |`,
        ]);
    });

    it("an incident by its id and by the code of a page, with its stacks and what the data does not say", async () => {
        const stack = ["lib/x.ts:4:22", ".next/server/chunks/x.js:1:95"];
        await store.create([wanted("AAAAAAAA", { codes: ["1234567890"], codesDropped: true, variants: [{ ...variant("a", stack), query: "user.findMany" }] })]);
        await store.writeTotals([ofIncident("INC-AAAAAAAA", 1, 12), hour("errors.app", 1, daysAgo(0), 12)]);

        const text = await report("inc-aaaaaaaa");

        expect(await report("1234567890")).toBe(text);
        for (const part of ["# INC-AAAAAAAA", "- Times: 12", "lib/x.ts:4:22\n.next/server/chunks/x.js:1:95", "- Query: `user.findMany`", "commit abc1234", "1234567890. Older ones were pushed out", "| Errors of the code | 0 | 12 | 0 |", "one in the build of that version"]) {
            expect(text).toContain(part);
        }
    });

    it("places that another version found than the first one: it says which code they are read in", async () => {
        await store.create([wanted("AAAAAAAA", { variants: [{ ...variant("a", ["lib/x.ts:4:22"]), stackVersion: "commit def5678" }] })]);

        const text = await report("INC-AAAAAAAA");

        expect(text).toContain("commit abc1234");
        expect(text).toContain("- The places are those of commit def5678, which found more of them. Read them in its code.");
    });

    it("an incident that began before the hours that are kept: no counters, and not the whole total of the row that the deletion has left", async () => {
        await store.create([wanted("AAAAAAAA", { openedAt: new Date(daysAgo(120)).toISOString() })]);
        await store.writeTotals([hour("errors.app", 1, daysAgo(120), 9)]);

        const text = await report("INC-AAAAAAAA");

        expect(text).toContain("They are deleted: hours are kept for 90 days.");
        expect(text).not.toContain("| Errors of the code |");
    });

    it("what is not there is said, not left empty", async () => {
        expect(await report("INC-BBBBBBBB")).toContain("Nothing is stored for `INC-BBBBBBBB`");
        expect(await report("42")).toContain("Nothing is stored for `42`");
        expect(await report()).toContain("## Open incidents: 0\n\nNone.");
        expect(await report()).toMatch(/^## Hours .*\n\nNone\.$/m);
    });
});
