import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";

/**
 * What the monitoring keeps in memory when all of its limits are reached and the
 * database takes nothing, and what it needs for a moment to read a source map: in
 * processes of their own, because the heap of the test runner says nothing. The limits
 * themselves: `lib/monitoring/`, `lib/source-position.ts`.
 */

const MB = 1024 * 1024;

const HELPERS = path.join("__tests__", "helpers");
const run = (args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60_000, env: { ...process.env, NODE_ENV: "production" } });

/**
 * A large map, made up: many sections, a hundred thousand places, the source itself,
 * and in one of seven sources a sign that makes each letter of it take two bytes.
 */
function largeMap(file: number): { map: string; lines: number } {
    const [SECTIONS, PLACES] = [460, 230];
    const source = (sign: string) => `// a line of the source ${sign} ${"x".repeat(60)}\n`.repeat(40);
    const map = {
        version: 3,
        sections: Array.from({ length: SECTIONS }, (_, line) => ({
            offset: { line, column: 0 },
            map: {
                version: 3, sources: [`../../../lib/module-${file}-${line}.ts`], sourcesContent: [source(line % 7 === 0 ? "→" : ">")],
                names: Array.from({ length: 18 }, (_name, i) => `name${i}`), mappings: `AAAAA${",EAAEA".repeat(PLACES)}`,
            },
        })),
    };
    return { map: JSON.stringify(map), lines: SECTIONS };
}

describe("the memory of the monitoring", () => {
    it("everything full takes not more than 5 MB, and three more rounds of other errors and hours not more than 0.5 MB more", () => {
        const { stdout, stderr, status } = run([path.join("node_modules", "tsx", "dist", "cli.mjs"), "--tsconfig", "tsconfig.json", path.join(HELPERS, "monitoring-memory.ts")]);

        expect([status, stderr]).toEqual([0, ""]);
        const [full, ...more] = JSON.parse(stdout) as number[];
        // It is really filled: a test that keeps nothing would pass as well.
        expect(full).toBeGreaterThan(0.5 * MB);
        expect(full).toBeLessThanOrEqual(5 * MB);
        expect(more).toHaveLength(3);
        for (const grown of more) expect(grown - full).toBeLessThanOrEqual(0.5 * MB);
    }, 90_000);

    it("20 large source maps, read one after the other, do with an old space of 32 MB", () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "monitoring-maps-"));
        try {
            const chunks = path.join(root, ".next", "server", "chunks");
            fs.mkdirSync(chunks, { recursive: true });
            for (let file = 0; file < 20; file++) {
                const { map, lines } = largeMap(file);
                expect(Buffer.byteLength(map)).toBeGreaterThan(2.25 * MB);
                const name = path.join(chunks, `chunk-${String(file).padStart(2, "0")}.js`);
                fs.writeFileSync(`${name}.map`, map);
                fs.writeFileSync(name, "x".repeat(20).concat("\n").repeat(lines).trimEnd());
            }

            // The young space as small as Node.js makes it itself in a container of 512 MB.
            const { stdout, stderr, status } = run(["--max-old-space-size=32", "--max-semi-space-size=1", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(HELPERS, "source-maps-memory.ts"), root]);

            expect([status, stderr.slice(0, 2000)]).toEqual([0, ""]);
            const { found, heapLimit } = JSON.parse(stdout) as { found: string[]; heapLimit: number };
            expect(found).toEqual(Array.from({ length: 20 }, (_, file) => `lib/module-${file}-459.ts:1:9`));
            // What the engine says of itself: the limit was really in force.
            expect(heapLimit).toBeLessThanOrEqual(36 * MB);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    }, 90_000);
});
