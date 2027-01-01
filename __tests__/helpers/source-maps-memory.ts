import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import v8 from "node:v8";

// A process of its own with a small heap, started by
// `__tests__/infrastructure/monitoring-memory.test.ts`: it looks up one place in every
// chunk of the build in the folder that its first argument names, one after the other,
// and prints what it found and the limit of its heap in bytes. The place is on the last
// line of a chunk. The limit of the time for reading is taken away: this is about memory.
//
// Node.js runs this file itself, without tsx, which would take a third of that heap.

const PROJECT = process.cwd();
const TIMES = Symbol.for("movienest.sourcePositions");

registerHooks({
    resolve: (name, context, next) => next(name.startsWith("@/") ? pathToFileURL(path.join(PROJECT, `${name.slice(2)}.ts`)).href : name, context),
});

async function main() {
    const { sourcePositions } = await import("@/lib/source-position");
    process.chdir(process.argv[2]);
    const chunks = path.join(process.cwd(), ".next", "server", "chunks");
    const found: string[] = [];
    for (const name of fs.readdirSync(chunks).filter((file) => file.endsWith(".js"))) {
        const file = path.join(chunks, name);
        const line = fs.readFileSync(file, "utf8").split("\n").length;
        found.push(...sourcePositions([{ file, line, column: 9 }], 1).stack);
        Object.assign((globalThis as unknown as Record<symbol, object>)[TIMES], { inAMinute: 0, inARow: 0 });
        await new Promise((resolve) => { setImmediate(resolve); });
    }
    console.log(JSON.stringify({ found, heapLimit: v8.getHeapStatistics().heap_size_limit }));
}

void main();
