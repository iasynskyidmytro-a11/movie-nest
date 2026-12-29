import { existsSync } from "node:fs";
import path from "node:path";
import { errorKind, isError, readField } from "@/lib/error-kind";
import { settingErrorText } from "@/lib/setting-error";

const MAX_POSITIONS = 3;

/**
 * Where in the built app the error arose, the nearest place first: the file
 * inside `.next`, the line and the column. A stack is text that anybody can
 * write, and it begins with the message: only what follows the message counts,
 * and only a file that the build really has.
 */
function positionsOf(err: unknown): string[] {
    const stack = readField(err, "stack");
    const message = readField(err, "message");
    if (typeof stack !== "string" || typeof message !== "string") return [];
    const start = stack.indexOf(message);
    if (start < 0) return [];

    const build = path.join(/* turbopackIgnore: true */ process.cwd(), ".next");
    const found: string[] = [];
    for (const frame of stack.slice(start + message.length).split("\n")) {
        const [, file, position] = /^\s+at (?:.*? \()?(.+):(\d{1,7}:\d{1,7})\)?$/.exec(frame) ?? [];
        if (!file || !path.isAbsolute(file)) continue;
        const inside = path.relative(build, file);
        if (inside.startsWith("..") || path.isAbsolute(inside)) continue;
        // The chunks of the libraries and of the bundler's own runtime.
        if (/^(?:node_modules_|\[turbopack\])/.test(path.basename(inside))) continue;
        if (!existsSync(/* turbopackIgnore: true */ file)) continue;
        found.push(`.next/${inside.split(path.sep).join("/")}:${position}`);
        if (found.length === MAX_POSITIONS) break;
    }
    return found;
}

/** The code under which Next.js shows an error on the page: a hash, digits only. */
export function errorDigest(err: unknown): string | null {
    const digest = readField(err, "digest");
    return typeof digest === "string" && /^\d{1,10}$/.test(digest) ? digest : null;
}

/** What kind of error, what kind its cause was, and the places in our build. */
function describe(err: unknown): string {
    const cause = readField(err, "cause");
    const kinds = isError(cause) ? `${errorKind(err)} < ${errorKind(cause)}` : errorKind(err);
    const positions = positionsOf(err);
    return positions.length ? `${kinds} (${positions.join(", ")})` : kinds;
}

/**
 * One line about a failure: `where` and what `describe` says. `where` is a text
 * of the caller: fixed words, and values that `server-log-safety.test.ts` lists
 * as safe to print. Development prints the whole error instead.
 *
 * It never throws: it is called where something has failed already.
 */
export function logError(where: string, err: unknown): void {
    try {
        if (process.env.NODE_ENV === "development") {
            console.error(`${where}:`, err);
            return;
        }
        console.error(`${where}: ${describe(err)}`);
    } catch {
        console.error(`${where}: unknown error`);
    }
}

/**
 * The same failure as an error that may be printed whole, for a place where
 * somebody else prints it: no text of others, no stack, no cause.
 */
export function printableError(err: unknown): Error {
    let text = "unknown error";
    try {
        text = settingErrorText(err) ?? describe(err);
    } catch {
        // The text stays as it is.
    }
    const printable = new Error(text);
    printable.stack = `Error: ${text}`;
    return printable;
}
