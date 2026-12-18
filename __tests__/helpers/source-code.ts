import fs from "fs";
import path from "path";

/**
 * The source of the app as text, for the tests that check a rule over the
 * code itself. A file is named by its path from the repository root, with
 * forward slashes: "lib/auth.ts".
 */

/** The file as it is written. */
export const readSource = (file: string): string => fs.readFileSync(path.join(process.cwd(), file), "utf8");

/** The file without its comments - where the comments explain exactly what the code must not do. */
export const codeOf = (file: string): string =>
    readSource(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** Every .ts and .tsx file under a folder, sub-folders included. A folder that does not exist has none. */
export function sourceFiles(dir: string): string[] {
    const absolute = path.join(process.cwd(), dir);
    if (!fs.existsSync(absolute)) return [];
    return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
        const relative = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return sourceFiles(relative);
        return /\.(ts|tsx)$/.test(entry.name) ? [relative] : [];
    });
}
