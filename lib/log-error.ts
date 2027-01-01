import { errorDetails, MAX_FRAMES } from "@/lib/error-details";
import { readField } from "@/lib/error-kind";
import { reportError } from "@/lib/monitoring";
import { settingErrorText } from "@/lib/setting-error";
import { sourcePositions } from "@/lib/source-position";

/** The code under which Next.js shows an error on the page: a hash, digits only. */
export function errorDigest(err: unknown): string | null {
    const digest = readField(err, "digest");
    return typeof digest === "string" && /^\d{1,10}$/.test(digest) ? digest : null;
}

/** Everything that may be shown of an error, in one line. */
function describe({ kind, description, query, places }: ReturnType<typeof errorDetails>): string {
    const { stack } = sourcePositions(places, MAX_FRAMES);
    return [
        kind,
        description && ` - ${description}`,
        query && `; query ${query}`,
        stack.length > 0 && ` (${stack.join(", ")})`,
    ].filter(Boolean).join("");
}

/**
 * One line about a failure: `where` and what `describe` says. `where` is a text
 * of the caller: fixed words, and values that `server-log-safety.test.ts` lists
 * as safe to print. Development prints the whole error instead.
 *
 * `operation` names the same failure in fixed words alone, by which the
 * monitoring puts repetitions together: needed when a value stands in `where`.
 * An error that repeats itself is not written every time (docs/MONITORING.md).
 *
 * It never throws: it is called where something has failed already.
 */
export function logError(where: string, err: unknown, operation = where): void {
    try {
        if (process.env.NODE_ENV === "development") {
            console.error(`${where}:`, err);
            return;
        }
        const details = errorDetails(err);
        if (!reportError({ ...details, operation, code: errorDigest(err), err })) return;
        console.error(`${where}: ${describe(details)}`);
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
        text = settingErrorText(err) ?? describe(errorDetails(err));
    } catch {
        // The text stays as it is.
    }
    const printable = new Error(text);
    printable.stack = `Error: ${text}`;
    return printable;
}
