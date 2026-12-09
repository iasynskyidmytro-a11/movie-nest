import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

/**
 * When an outcome could not be confirmed - a 503, a time limit, no answer -
 * the interface must not state one. PostgreSQL may still carry a statement
 * out after the time limit, and a session that could not be checked may or
 * may not be good. (The header's log-out message is pinned in
 * `log-out-paths.test.ts`, the Active sessions block in its own tests.)
 */
const ROOT = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
// Without comments: the comments explain exactly these phrases.
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("messages about an outcome that is not known", () => {
    it("/session-expired, session not checked: no claim that the visitor is still signed in", () => {
        const page = code("app/session-expired/route.ts");

        expect(page).toContain("We could not check your session just now. Please try again in a minute.");
        expect(page).not.toMatch(/still signed in/i);
    });

    it("account deletion failed or could not be checked: no claim that nothing was deleted, none that the person is still signed in", () => {
        const page = code("components/delete-account-confirm.tsx");

        expect(page).toContain('"Movie Nest is temporarily unavailable. Please try again in a minute."');
        expect(page).toContain(`"We couldn't confirm that the account was deleted. Please try again."`);
        expect(page).not.toMatch(/Nothing was deleted|still signed in|couldn't delete the account/i);
    });

    it("...and an account that is already gone is covered by the answer to the next attempt", () => {
        expect(code("components/delete-account-confirm.tsx")).toContain("If the account was already deleted, there is nothing left to do.");
    });

    it("requesting the deletion email, 401: not 'your session has ended' - the same answer comes while the database is down", () => {
        const form = code("components/delete-account-form.tsx");

        expect(form).toContain(`"Unauthorized": "We couldn't verify your session. Reload the page and try again."`);
        expect(form).not.toMatch(/session has ended/i);
    });

    it("none of these files uses a long dash in what the person reads", () => {
        for (const file of ["app/session-expired/route.ts", "components/delete-account-confirm.tsx", "components/delete-account-form.tsx"]) {
            expect(code(file), file).not.toMatch(/[\u2013\u2014]/);
        }
    });
});
