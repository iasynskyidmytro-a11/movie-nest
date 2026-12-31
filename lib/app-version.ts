import { readFileSync } from "node:fs";
import path from "node:path";
import { appCommit } from "@/lib/env";

/**
 * Which code runs: the commit that `APP_COMMIT` names, or the number that
 * `next build` gave to the build. Neither can be told in development.
 */
export function appVersion(): string {
    const commit = appCommit();
    if (commit) return `commit ${commit}`;
    try {
        const file = path.join(/* turbopackIgnore: true */ process.cwd(), process.env.NEXT_DIST_DIR || ".next", "BUILD_ID");
        const build = readFileSync(/* turbopackIgnore: true */ file, "utf8").trim();
        if (/^[\w-]{1,64}$/.test(build)) return `build ${build}`;
    } catch {
        // A server without the file does not start at all.
    }
    return "unknown";
}
