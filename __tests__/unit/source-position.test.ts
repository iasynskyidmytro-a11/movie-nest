import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from "vitest";
import { logError } from "@/lib/log-error";
import { sourcePositions } from "@/lib/source-position";

/**
 * From a place in the build to a place in our source. The chunk here is really
 * compiled and really run, so its stack is written by Node.js and its map by a
 * compiler. What the build of Next.js makes of its maps is looked at by hand:
 * docs/ARCHITECTURE_DECISIONS.md, "The log has the kind of an error, not its text".
 */

const SOURCE = [
    "export async function load(row) {",
    "    await null;",
    "",
    "    return row.inner.name;",
    "}",
    "export const loadLater = async (row) => { await null; return await load(row); };",
].join("\n");

// Each call goes through a function of a library.
const DEEP = "export const deep = (row, left, through) => left === 0 ? row.inner.name : through(() => deep(row, left - 1, through));";

let root: string;
const chunks = () => path.join(root, ".next", "server", "chunks");

/** A chunk of the build with the map of its source, which stands in \`sections\` as in the maps of Turbopack. */
function build(name: string, source: string, code = SOURCE): string {
    const { outputText, sourceMapText } = ts.transpileModule(code, {
        fileName: "x.ts",
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, removeComments: true, sourceMap: true },
    });
    const file = path.join(chunks(), name);
    fs.writeFileSync(file, outputText);
    const map = { ...(JSON.parse(sourceMapText!) as object), sources: [source] };
    fs.writeFileSync(`${file}.map`, JSON.stringify({ version: 3, sources: [], sections: [{ offset: { line: 0, column: 0 }, map }] }));
    return file;
}

/** The place of \`row.inner.name\` in the chunk. */
function placeIn(file: string) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const line = lines.findIndex((text) => text.includes("row.inner.name"));
    return { file, line: line + 1, column: lines[line].indexOf("name") + 1 };
}

beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "source-position-"));
    fs.mkdirSync(chunks(), { recursive: true });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(process, "cwd").mockReturnValue(root);
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe("a place in the build", () => {
    it("an error that is thrown in the build is logged with the file and the line of the source, for each of our frames", async () => {
        const file = build("[root-of-the-server]__0abc._.js", "../../../lib/x.ts");
        const { loadLater } = createRequire(import.meta.url)(file) as { loadLater: (row: object) => Promise<string> };
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});

        const thrown = await loadLater({ FAKE: 1 }).catch((err: unknown) => err);
        logError("[x] failed", thrown);

        expect(errors.mock.calls).toEqual([["[x] failed: TypeError - a property of undefined is read (lib/x.ts:4:22, lib/x.ts:6:62)"]]);
    });

    it("of a deep call Node.js records the ten nearest frames, those of a library among them: the rest of the way is not in the line", () => {
        const load = createRequire(import.meta.url);
        const { deep } = load(build("deep.js", "../../../lib/x.ts", DEEP)) as { deep: (row: object, left: number, through: unknown) => string };
        const library = path.join(chunks(), "node_modules_x.js");
        fs.writeFileSync(library, "exports.through = (run) => run();");
        const { through } = load(library) as { through: unknown };
        const errors = vi.spyOn(console, "error").mockImplementation(() => {});
        // The limit of Node.js itself, whatever the test runner has set.
        const limit = Error.stackTraceLimit;
        Error.stackTraceLimit = runInNewContext("Error.stackTraceLimit") as number;

        let thrown: unknown;
        try {
            deep({ FAKE: 1 }, 30, through);
        } catch (err) {
            thrown = err;
        } finally {
            Error.stackTraceLimit = limit;
        }
        logError("[x] failed", thrown);

        expect((thrown as Error).stack!.match(/^ +at /gm)).toHaveLength(10);
        expect((thrown as Error).stack!.match(/node_modules_x/g)).toHaveLength(3);
        expect(String(errors.mock.calls[0][0]).match(/lib\/x\.ts:1:\d+/g)).toHaveLength(7);
    });

    it("the brackets in the path of a page and of a route are brackets", () => {
        const file = build("page.js", "../../../app/%28app%29/item/%5Bid%5D/page.tsx");

        expect(sourcePositions([placeIn(file)], 15)).toEqual(["app/(app)/item/[id]/page.tsx:4:22"]);
    });

    it.each([
        ["a library in one chunk with our code",  "../../../node_modules/next/dist/x.js"],
        ["a template of Next.js",                 "../../../../node_modules/next/dist/esm/build/templates/x.js"],
        ["a source outside the project",          "../../../../FAKE/x.ts"],
        ["the same in the letters of an address",  "../../../%2e%2e/FAKE/x.ts"],
        ["a source that the bundler made up",     "turbopack:///[project]/FAKE.js"],
    ])("%s is left out", (_what, source) => {
        // A name of its own: what a place stands for is remembered.
        const file = build(`${source.replace(/\W/g, "")}.js`, source);

        expect(sourcePositions([placeIn(file)], 15)).toEqual([]);
    });

    it.each<[string, (map: string) => void]>([
        ["there is no map",                (map) => fs.rmSync(map)],
        ["the map is broken off",          (map) => fs.writeFileSync(map, fs.readFileSync(map, "utf8").slice(0, 40))],
        ["the map is no map",              (map) => fs.writeFileSync(map, '"FAKE"')],
    ])("%s: the place in the build stays", (what, spoil) => {
        const name = `${what.replace(/\W/g, "")}.js`;
        const place = placeIn(build(name, "../../../lib/x.ts"));
        spoil(`${place.file}.map`);

        expect(sourcePositions([place], 15)).toEqual([`.next/server/chunks/${name}:${place.line}:${place.column}`]);
    });

    it.each<[string, { mappings?: string; sources?: string[] }]>([
        ["does not know the place",              { mappings: "" }],
        ["knows the place and has no source",    { mappings: "A;" }],
        ["names a path that cannot be read",     { sources: ["../../../lib/%zz.ts"] }],
    ])("the map %s: the place in the build stays", (what, spoiled) => {
        const name = `${what.replace(/\W/g, "")}.js`;
        const place = placeIn(build(name, "../../../lib/x.ts"));
        const map = JSON.parse(fs.readFileSync(`${place.file}.map`, "utf8")) as { sections: Array<{ map: object }> };
        Object.assign(map.sections[0].map, spoiled);
        fs.writeFileSync(`${place.file}.map`, JSON.stringify(map));

        expect(sourcePositions([place], 15)).toEqual([`.next/server/chunks/${name}:${place.line}:${place.column}`]);
    });

    it("no more than were asked for, the first of them", () => {
        const place = placeIn(build("many.js", "../../../lib/x.ts"));
        const places = Array.from({ length: 30 }, () => place);

        expect(sourcePositions(places, 15)).toHaveLength(15);
    });
});

describe("the same error again", () => {
    it("the map is not read a second time", () => {
        const place = placeIn(build("again.js", "../../../lib/x.ts"));
        expect(sourcePositions([place], 15)).toEqual(["lib/x.ts:4:22"]);

        fs.rmSync(`${place.file}.map`);

        expect(sourcePositions([place], 15)).toEqual(["lib/x.ts:4:22"]);
    });

    it("500 places are kept and not one more", () => {
        const place = placeIn(build("stream.js", "../../../lib/x.ts"));
        const other = build("other.js", "../../../lib/y.ts");
        const kept = (globalThis as unknown as Record<symbol, Map<string, unknown>>)[Symbol.for("movienest.sourcePositions")];

        for (let column = 1; column <= 600; column++) sourcePositions([{ file: other, line: 1, column }], 15);

        expect(kept.size).toBe(500);
        expect(sourcePositions([place], 15)).toEqual(["lib/x.ts:4:22"]);
        expect(kept.size).toBe(500);
    });

    it.each<[string, () => string]>([
        ["a library in a chunk of its own",    () => build("node_modules_y.js", "../../../lib/x.ts")],
        ["the runtime of the bundler",         () => build("[turbopack]_y.js", "../../../lib/x.ts")],
        ["a file outside the build",           () => path.join(root, "node_modules", "y.js")],
        ["a file that the build does not have", () => path.join(chunks(), "missing.js")],
        ["a module of Node.js",                () => "node:internal/y"],
    ])("%s is told without a map and does not push out a place of ours", (what, other) => {
        const place = placeIn(build(`${what.replace(/\W/g, "")}-ours.js`, "../../../lib/x.ts"));
        expect(sourcePositions([place], 15)).toEqual(["lib/x.ts:4:22"]);
        fs.rmSync(`${place.file}.map`);

        const file = other();
        for (let column = 1; column <= 600; column++) expect(sourcePositions([{ file, line: 1, column }], 15)).toEqual([]);

        expect(sourcePositions([place], 15)).toEqual(["lib/x.ts:4:22"]);
    });
});
