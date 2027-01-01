import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { logError } from "@/lib/log-error";
import { MONITOR, type Monitor } from "@/lib/monitoring";
import { Collector } from "@/lib/monitoring/collector";
import { COUNTER_NAMES } from "@/lib/monitoring/counter-names";
import type { IncidentDetails, WantedIncident } from "@/lib/monitoring/incidents";
import type { IncidentToTell } from "@/lib/monitoring/notices";
import { BATCH_ROWS, type MonitoringStore } from "@/lib/monitoring/store";

// A process of its own, started by `__tests__/infrastructure/monitoring-memory.test.ts`:
// it fills everything the monitoring keeps past its limits, again and again, and
// prints what the heap has more than before, in bytes. The database gives an incident
// to every group and takes nothing after that, so that nothing can be let go. Telegram
// takes nothing either, with as many incidents to tell of as are read at once.

const HOUR = 60 * 60 * 1000;
const FILES = 60, PLACES = 20;

v8.setFlagsFromString("--expose-gc");
const collectGarbage = vm.runInNewContext("gc") as () => void;

function heap(): number {
    for (let i = 0; i < 4; i++) collectGarbage();
    return process.memoryUsage().heapUsed;
}

/** Chunks of a build, each with a map and with functions that throw at a place of their own. */
function build(root: string): Array<(message: string) => Error> {
    const chunks = path.join(root, ".next", "server", "chunks");
    fs.mkdirSync(chunks, { recursive: true });
    const load = createRequire(path.join(chunks, "x.js"));
    return Array.from({ length: FILES }, (_, file) => {
        const name = path.join(chunks, `[root-of-the-server]__${String(file).padStart(8, "0")}._.js`);
        fs.writeFileSync(name, Array.from({ length: PLACES }, (_place, i) => `exports.f${i} = (message) => { const make = () => new TypeError(message); return make(); };`).join("\n"));
        const mappings = Array.from({ length: PLACES }, (_place, i) => (i === 0 ? "AAAA" : "AACA")).join(";");
        fs.writeFileSync(`${name}.map`, JSON.stringify({ version: 3, sources: [`../../../lib/some-module-${file}.ts`], names: [], mappings }));
        return Object.values(load(name) as Record<string, (message: string) => Error>);
    }).flat();
}

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "monitoring-memory-"));
    process.chdir(root);
    const makers = build(root);
    let now = Date.UTC(2030, 0, 1);
    Date.now = () => now;
    console.error = console.warn = () => {};

    const refuse = () => Promise.reject(new Error("FAKE"));
    const give = (wanted: readonly WantedIncident[]) => Promise.resolve(new Map(wanted.map(({ key, id }) => [key, id])));
    let takesDetails = true;
    const take = (details: readonly IncidentDetails[]) => (takesDetails ? Promise.resolve(new Set(details.map(({ id }) => id))) : refuse());
    let read = 0;
    /** Texts of their own, as the client of the database makes them. */
    const findToTell = (): Promise<IncidentToTell[]> => Promise.resolve(JSON.parse(JSON.stringify(Array.from({ length: BATCH_ROWS }, (_, i) => ({
        id: `INC-${String(read * BATCH_ROWS + i).padStart(8, "0")}`, operation: `[request] GET /api/some/long/route/[number]/${i} failed (route)`, kind: `PrismaClientKnownRequestError P${2000 + i}`,
        openedAt: now, lastSeenAt: now, toldAt: null, isOpen: true, errors: i, version: `commit ${String(i).padStart(40, "0")}`,
        description: `${i}: a column is missing: a migration may not have been applied`, place: `lib/some-folder/some-module-${i}.ts:100:20`,
    })))) as IncidentToTell[]).finally(() => { read++; });
    const done = () => Promise.resolve();
    const store = { findOpen: () => Promise.resolve(new Map()), create: give, writeTotals: refuse, writeDetails: take, closeSilent: done, findToTell, markTold: done };
    const channels = { telegram: () => Promise.resolve("FAKE"), heartbeat: null, telegramCheck: null };
    const shared = globalThis as unknown as Record<symbol, Monitor | undefined>;
    let collector!: Collector;
    const start = () => { shared[MONITOR] = collector = new Collector(store as unknown as MonitoringStore, "commit 0123456789abcdef0123456789abcdef01234567", channels); };
    const inside = () => collector as unknown as { minute(): Promise<void>; lookAtIncidents(): Promise<void> };
    const minute = () => inside().minute();

    let made = 0;
    /** An error with a text of 20 kB that no other has: one that is kept whole somewhere is seen in the result. */
    const fail = (operation: string, variant: number) => {
        const err = Object.assign(makers[variant % makers.length](`${made} ${"x".repeat(20_000)}`), { digest: String(1_000_000_000 + made++) });
        logError(operation, err);
    };
    async function round(name: string) {
        const operation = (group: number) => `[${name}] operation number ${group} of the test failed`;
        takesDetails = true;
        for (let group = 0; group < 240; group++) {
            fail(operation(group), group * 7);
            if (group % 40 === 39) { now += 2 * 60_000; await minute(); }
        }
        takesDetails = false;
        for (let group = 0; group < 240; group++) for (let i = 0; i < 60; i++) fail(operation(group), group * 7 + (i % 7));
        await minute();
        // The writing fails, and a minute does not come so far then.
        now += 2 * 60_000;
        await inside().lookAtIncidents();
        for (let hour = 0; hour < 60; hour++) {
            now += HOUR;
            for (const counter of COUNTER_NAMES) collector.count(counter);
        }
        await minute();
    }

    // Once for the engine alone, which keeps the code it has compiled. Then all is let go.
    start();
    await round("warm-up");
    start();
    delete shared[Symbol.for("movienest.sourcePositions")];
    const before = heap();
    const grown: number[] = [];
    for (const name of ["first", "second", "third", "fourth"]) {
        await round(name);
        grown.push(heap() - before);
    }
    if (read < 5) throw new Error("the incidents to tell of were not read in every round");
    console.log(JSON.stringify(grown));
    process.chdir(os.tmpdir());
    fs.rmSync(root, { recursive: true, force: true });
    process.exit();
}

void main();
