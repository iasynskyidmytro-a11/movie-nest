import { existsSync, readFileSync } from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";
import path from "node:path";

/** A place in a built file, as a stack names it: lines and columns begin with 1. */
export type BuiltPlace = { file: string; line: number; column: number };

const MAX_KEPT = 500;

// What a place in the build stands for: a place in our source, or null for a
// library that only the map tells. Nothing else runs while a source map is read,
// so the same error does not pay for it twice. On `globalThis` because each
// bundle has a module of its own and the limit is one for the process.
const KEPT = Symbol.for("movienest.sourcePositions");

function keptPlaces(): Map<string, string | null> {
    const holder = globalThis as unknown as Record<symbol, Map<string, string | null> | undefined>;
    return (holder[KEPT] ??= new Map<string, string | null>());
}

/**
 * The first `limit` of the places that are our own code, each as
 * "lib/x.ts:12:5". A place whose source map cannot be read stays a place in the
 * build, ".next/...". What belongs to a library is left out.
 *
 * A stack is text that anybody can write. It only chooses here: a file that the
 * build really has, and a line and a column in it. Every word that comes out is
 * the build's own.
 */
export function sourcePositions(places: readonly BuiltPlace[], limit: number): string[] {
    const kept = keptPlaces();
    // Several frames of one error lie in the same file. Its map is read once
    // for them and then let go: a large one takes much memory.
    const maps = new Map<string, SourceMap | null>();
    const found: string[] = [];
    for (const place of places) {
        if (found.length === limit) break;
        const key = `${place.file}:${place.line}:${place.column}`;
        let position = kept.get(key);
        if (position === undefined) {
            const inside = pathInBuild(place.file);
            // Told without a map. It is not kept: most frames of a stack are
            // such, and they would push out the places that a map was read for.
            if (inside === null) continue;
            position = read(place, inside, maps);
            if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
            kept.set(key, position);
        }
        if (position !== null) found.push(position);
    }
    return found;
}

/** The path of a file inside the build. Null when the path alone, or a file that is not there, says that it is no code of ours. */
function pathInBuild(file: string): string | null {
    if (!path.isAbsolute(file)) return null;
    const inside = path.relative(path.join(/* turbopackIgnore: true */ process.cwd(), ".next"), file);
    if (inside.startsWith("..") || path.isAbsolute(inside)) return null;
    // The chunks of the libraries and of the bundler's own runtime.
    if (/^(?:node_modules_|\[turbopack\])/.test(path.basename(inside))) return null;
    return existsSync(/* turbopackIgnore: true */ file) ? inside : null;
}

function read({ file, line, column }: BuiltPlace, inside: string, maps: Map<string, SourceMap | null>): string | null {
    if (!maps.has(file)) maps.set(file, readMap(`${file}.map`));
    const origin = originOf(maps.get(file)!, line, column);
    if (origin === null) return `.next/${inside.split(path.sep).join("/")}:${line}:${column}`;

    const source = path.relative(process.cwd(), path.resolve(path.dirname(file), origin.file)).split(path.sep).join("/");
    const ours = !path.isAbsolute(source) && !/^(?:\.\.|\.next|node_modules)(?:\/|$)/.test(source);
    return ours ? `${source}:${origin.line}:${origin.column}` : null;
}

function readMap(file: string): SourceMap | null {
    try {
        return new SourceMap(JSON.parse(readFileSync(/* turbopackIgnore: true */ file, "utf8")) as SourceMapPayload);
    } catch {
        return null;
    }
}

/** What the map says of a place. Null when it says nothing or cannot be used: the line of the log is written all the same. */
function originOf(map: SourceMap | null, line: number, column: number): BuiltPlace | null {
    try {
        const entry = map?.findEntry(line - 1, column - 1);
        // Code that the bundler adds has a place in the map and no source.
        if (!entry || !("originalSource" in entry) || typeof entry.originalSource !== "string") return null;
        // The path is written as in an address: "app/%28app%29/layout.tsx".
        return { file: decodeURIComponent(entry.originalSource), line: entry.originalLine + 1, column: entry.originalColumn + 1 };
    } catch {
        return null;
    }
}
