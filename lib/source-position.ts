import { existsSync, readFileSync, statSync } from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";
import path from "node:path";
import { ownCopy } from "@/lib/own-copy";

/** A place in a built file, as a stack names it: lines and columns begin with 1. */
export type BuiltPlace = { file: string; line: number; column: number };

const MAX_KEPT = 500;

// Nothing else runs while a source map is read. So the time for it is limited,
// for the process as a whole: what is over it is left to a later reading.
const READING_IN_A_MINUTE_MS = 500;
const READING_IN_A_ROW_MS    = 100;
const MAX_MAP_BYTES          = 4 * 1024 * 1024;

type Shared = {
    /** What a place in the build stands for: a place in our source, or null for a library that only the map tells. */
    kept:      Map<string, string | null>;
    minute:    number;
    inAMinute: number;
    inARow:    number;
};

// On `globalThis` because each bundle has a module of its own and the limits are
// for the process.
const SHARED = Symbol.for("movienest.sourcePositions");

function shared(): Shared {
    const holder = globalThis as unknown as Record<symbol, Shared | undefined>;
    return (holder[SHARED] ??= { kept: new Map(), minute: -Infinity, inAMinute: 0, inARow: 0 });
}

const keyOf = ({ file, line, column }: BuiltPlace) => `${file}:${line}:${column}`;

/**
 * The first `limit` of the places that are our own code, each as
 * "lib/x.ts:12:5". A place whose source map cannot be read stays a place in the
 * build, ".next/...". What belongs to a library is left out.
 *
 * `complete` is false when a map was left out because the time for reading was
 * used up. Its places are places in the build then and are not remembered, so
 * that asking again later can find them.
 *
 * A stack is text that anybody can write. It only chooses here: a file that the
 * build really has, and a line and a column in it. Every word that comes out is
 * the build's own.
 */
export function sourcePositions(places: readonly BuiltPlace[], limit: number): { stack: string[]; complete: boolean } {
    const { kept } = shared();
    const found  = new Map<string, string | null>();
    const unread = new Map<string, BuiltPlace[]>();
    for (const place of places) {
        const position = kept.get(keyOf(place));
        if (position !== undefined) {
            found.set(keyOf(place), position);
        } else if (unread.has(place.file) || (pathInBuild(place.file) !== null && existsSync(/* turbopackIgnore: true */ place.file))) {
            // What is left out here is not remembered: most frames of a stack are
            // such, and they would push out the places that a map was read for.
            unread.set(place.file, [...(unread.get(place.file) ?? []), place]);
        }
    }

    let complete = true;
    // Several frames of one error lie in the same file, so they are looked up
    // together: a large map takes much memory, and only one is held at a time.
    for (const [file, its] of unread) {
        const mayRead = timeIsLeft();
        complete &&= mayRead;
        const positions = mayRead ? readPositions(file, its) : its.map(placeInBuild);
        its.forEach((place, i) => {
            found.set(keyOf(place), positions[i]);
            if (!mayRead) return;
            if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
            kept.set(ownCopy(keyOf(place)), positions[i] && ownCopy(positions[i]));
        });
    }

    const stack = places.map((place) => found.get(keyOf(place)) ?? null).filter((position) => position !== null);
    return { stack: stack.slice(0, limit), complete };
}

function timeIsLeft(): boolean {
    const time = shared();
    const now = performance.now();
    if (now - time.minute >= 60_000) {
        time.minute = now;
        time.inAMinute = 0;
    }
    return time.inAMinute < READING_IN_A_MINUTE_MS && time.inARow < READING_IN_A_ROW_MS;
}

function readPositions(file: string, places: readonly BuiltPlace[]): Array<string | null> {
    const time = shared();
    const started = performance.now();
    // The process gets to its other work before this runs.
    if (time.inARow === 0) setImmediate(() => { time.inARow = 0; });
    try {
        const map = readMap(`${file}.map`);
        return places.map((place) => placeInSource(place, map));
    } finally {
        const took = performance.now() - started;
        time.inAMinute += took;
        time.inARow += took;
    }
}

// ── one stack told from another ──────────────────────────────────────────────

/**
 * The first `limit` places of a stack that can be our own code, as one short text
 * without the folder of the server. It costs no look at the disk, so it can be made
 * for every error, also for the ten thousandth.
 */
export function stackText(places: readonly BuiltPlace[], limit: number): string {
    const ours = places.filter(({ file }) => pathInBuild(file) !== null).slice(0, limit).map(placeInBuild);
    return ownCopy(ours.join("\n"));
}

/** The places that such a text was made of. */
export function placesOfText(text: string): BuiltPlace[] {
    return text.split("\n").flatMap((place) => {
        const [, inside, line, column] = /^\.next\/(.+):(\d+):(\d+)$/.exec(place) ?? [];
        return inside ? [{ file: path.join(buildFolder(), ...inside.split("/")), line: Number(line), column: Number(column) }] : [];
    });
}

// ── one place ────────────────────────────────────────────────────────────────

const buildFolder = () => path.join(/* turbopackIgnore: true */ process.cwd(), ".next");

/** The path of a file inside the build. Null when the path alone says that it is no code of ours. */
function pathInBuild(file: string): string | null {
    if (!path.isAbsolute(file)) return null;
    const inside = path.relative(buildFolder(), file);
    if (inside.startsWith("..") || path.isAbsolute(inside)) return null;
    // The chunks of the libraries and of the bundler's own runtime.
    return /^(?:node_modules_|\[turbopack\])/.test(path.basename(inside)) ? null : inside;
}

const placeInBuild = ({ file, line, column }: BuiltPlace) =>
    `.next/${path.relative(buildFolder(), file).split(path.sep).join("/")}:${line}:${column}`;

function placeInSource(place: BuiltPlace, map: SourceMap | null): string | null {
    const origin = originOf(map, place.line, place.column);
    if (origin === null) return placeInBuild(place);

    const source = path.relative(process.cwd(), path.resolve(path.dirname(place.file), origin.file)).split(path.sep).join("/");
    const ours = !path.isAbsolute(source) && !/^(?:\.\.|\.next|node_modules)(?:\/|$)/.test(source);
    return ours ? `${source}:${origin.line}:${origin.column}` : null;
}

function readMap(file: string): SourceMap | null {
    try {
        if (statSync(/* turbopackIgnore: true */ file).size > MAX_MAP_BYTES) return null;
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
