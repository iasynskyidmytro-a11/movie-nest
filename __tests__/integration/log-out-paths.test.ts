import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

/**
 * Structural checks over the whole client and server source: there is one
 * way to sign a person out, and it ends the session on the server before it
 * clears the cookie (`lib/log-out.ts`).
 *
 * NextAuth's `signOut()` on its own clears the cookie even when the session
 * was not ended on the server. A new button that called it directly would
 * quietly bring that back - this file is what stops it.
 */

const ROOT = process.cwd();
const SOURCE_DIRS = ["app", "components", "lib", "hooks", "contexts"];
const LOG_OUT_MODULE = "lib/log-out.ts";

function sourceFiles(dir: string): string[] {
    const absolute = path.join(ROOT, dir);
    if (!fs.existsSync(absolute)) return [];
    return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
        const relative = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return sourceFiles(relative);
        return /\.(ts|tsx)$/.test(entry.name) ? [relative] : [];
    });
}

const files = SOURCE_DIRS.flatMap(sourceFiles);
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
// Comments may talk about signOut(); only code counts.
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("log out paths", () => {
    it("finds the source files (a broken walk must not make the checks below pass vacuously)", () => {
        expect(files.length).toBeGreaterThan(150);
        expect(files).toContain(LOG_OUT_MODULE);
        expect(files).toContain("components/header.tsx");
    });

    it("NextAuth's signOut is imported in exactly one place: lib/log-out.ts", () => {
        const importers = files.filter((file) =>
            /import\s*\{[^}]*\bsignOut\b[^}]*\}\s*from\s*["']next-auth\/react["']/.test(code(file)),
        );

        expect(importers).toEqual([LOG_OUT_MODULE]);
    });

    it("nothing else calls signOut( or reaches NextAuth's sign-out endpoint by hand", () => {
        const offenders = files
            .filter((file) => file !== LOG_OUT_MODULE)
            .filter((file) => /\bsignOut\s*\(/.test(code(file)) || /api\/auth\/signout/.test(code(file)));

        // `events.signOut` in lib/auth.ts is NextAuth calling us, not us
        // calling it: it is written `async signOut({ token })`.
        expect(offenders.filter((file) => file !== "lib/auth.ts")).toEqual([]);
        expect(code("lib/auth.ts")).toMatch(/async signOut\(\{ token \}\)/);
        expect(code("lib/auth.ts")).not.toMatch(/api\/auth\/signout/);
    });

    it("inside lib/log-out.ts the server step comes before signOut, and a failed server step returns before it - in both functions", () => {
        const source = code(LOG_OUT_MODULE);
        const one  = source.slice(source.indexOf("export async function logOut("), source.indexOf("export async function logOutEverywhere("));
        const all  = source.slice(source.indexOf("export async function logOutEverywhere("));

        for (const [body, url, refusal] of [
            [one, "fetch(END_SESSION_URL",      'return { ok: false, reason: "unavailable" }'],
            [all, "fetch(END_ALL_SESSIONS_URL", 'return { ok: false, reason: "unconfirmed" }'],
        ] as const) {
            const serverStep = body.indexOf(url);
            const signOut    = body.indexOf("await signOut(");

            expect(serverStep).toBeGreaterThan(-1);
            expect(body.lastIndexOf(refusal)).toBeGreaterThan(serverStep);
            expect(signOut).toBeGreaterThan(body.lastIndexOf(refusal));
            // exactly one way to the cookie in each
            expect(body.match(/await signOut\(/g)).toHaveLength(1);
        }
        expect(source).toContain('const END_SESSION_URL      = "/api/account/sessions/current"');
        expect(source).toContain('const END_ALL_SESSIONS_URL = "/api/account/sessions"');
    });

    it("the places a person can sign out from are exactly these, and each goes through logOut", () => {
        const callers = files.filter((file) => file !== LOG_OUT_MODULE && /\blogOut\s*\(/.test(code(file))).sort();

        // The header: its desktop menu and its mobile menu share one
        // handler. A new place belongs in this list - consciously.
        expect(callers).toEqual(["components/header.tsx"]);

        // "Sign out from all devices" has its own entry in the same module,
        // and one caller: the Active sessions block in Settings.
        const everywhere = files.filter((file) => file !== LOG_OUT_MODULE && /\blogOutEverywhere\s*\(/.test(code(file))).sort();
        expect(everywhere).toEqual(["components/active-sessions.tsx"]);
    });

    it("every 'Log out' / 'Sign out' control in the interface belongs to one of those files", () => {
        const withControl = files
            .filter((file) => file.endsWith(".tsx"))
            .filter((file) => />\s*(?:\{[^}]*\?\s*"Signing out\.\.\."\s*:\s*)?"?(Log out|Sign out|Logout|Sign Out)"?\s*\}?\s*</.test(read(file)))
            .sort();

        // In active-sessions.tsx "Sign out" on a row ends ANOTHER browser's
        // session through the API (this browser stays signed in), and "Sign
        // out from all devices" goes through logOutEverywhere().
        expect(withControl).toEqual(["components/active-sessions.tsx", "components/header.tsx"]);
    });

    it("no code signs a person out by itself in answer to a 401: logOut is only ever called from a click handler", () => {
        const header = code("components/header.tsx");

        // header: one call, inside handleLogout, which is wired to onClick only.
        expect(header.match(/\blogOut\s*\(/g)).toHaveLength(1);
        expect(header).toMatch(/const handleLogout = async \(\) => \{[\s\S]*?await logOut\(/);
        expect(header).not.toMatch(/useEffect\([^)]*handleLogout/);
        // Active sessions: one call, inside endAllSessions(), which only the
        // confirmation dialog's button reaches.
        const sessions = code("components/active-sessions.tsx");
        expect(sessions.match(/\blogOutEverywhere\s*\(/g)).toHaveLength(1);
        expect(sessions).toMatch(/async function endAllSessions\(\) \{[\s\S]*?await logOutEverywhere\(/);
        expect(sessions.match(/endAllSessions\(\)/g)).toHaveLength(2);      // its definition and the dialog button
        expect(sessions).not.toMatch(/useEffect\([^)]*(endAllSessions|endSession|logOutEverywhere)/);

        // And nowhere does a response status lead to a sign-out.
        const reactsTo401 = files.filter((file) => /401[\s\S]{0,200}\b(logOut|logOutEverywhere|signOut)\s*\(/.test(code(file)) && file !== LOG_OUT_MODULE);
        expect(reactsTo401).toEqual([]);
    });

    it("a 401 from the session API hands the page to /session-expired, which checks again before it removes anything", () => {
        const sessions = code("components/active-sessions.tsx");
        const logOutSource = code(LOG_OUT_MODULE);

        // The component never clears anything itself and never calls NextAuth.
        expect(sessions).not.toMatch(/\bsignOut\b|document\.cookie|next-auth\/react/);
        expect(sessions.match(/leaveThroughSessionExpired\(\)/g)!.length).toBeGreaterThanOrEqual(2);
        // ...and that helper is a plain page load of the route, nothing more.
        const helper = logOutSource.slice(logOutSource.indexOf("export function leaveThroughSessionExpired"), logOutSource.indexOf("export async function logOut("));
        expect(helper).toMatch(/window\.location\.assign\(new URL\(SESSION_EXPIRED_PATH, window\.location\.origin\)\.href\)/);
        expect(helper).not.toMatch(/signOut|fetch\(/);
    });

    it("a log out that got a 503 or no answer is worded as unconfirmed - the header never says the person is still signed in", () => {
        const header = code("components/header.tsx");

        // The database may carry the request out after the time limit, so
        // neither outcome may be claimed.
        expect(header).toContain(`description: "We couldn't confirm the sign-out. Please check your session and try again."`);
        expect(header).toContain(`title: "Sign-out not confirmed"`);
        expect(header).not.toMatch(/You are still signed in|Couldn't sign out/);
        // One wording for both failures: what went wrong does not change
        // what is known about the session.
        expect(header).not.toMatch(/result\.reason/);
        // ...and the same action is offered again.
        expect(header).toMatch(/<ToastAction altText="Try again" onClick=\{\(\) => void handleLogout\(\)\}>/);
    });

    it("deleting the account is not a log out: its page has no sign-out step, the server's own answer removes the cookie", () => {
        const confirm = code("components/delete-account-confirm.tsx");
        const route   = code("app/api/account/delete/route.ts");

        expect(confirm).not.toMatch(/\b(logOut|signOut)\b/);
        // The page leaves only after a successful answer...
        const failure = confirm.indexOf("if (!res.ok)");
        const leave   = confirm.indexOf("window.location.assign(");
        expect(failure).toBeGreaterThan(-1);
        expect(leave).toBeGreaterThan(failure);
        expect(confirm.match(/window\.location\.assign\(/g)).toHaveLength(1);
        // ...and the server removes the cookie only after the deletion.
        const deleted = route.indexOf("tx.user.delete(");
        const cleared = route.indexOf("clearSessionCookies(request, response)");
        expect(deleted).toBeGreaterThan(-1);
        expect(cleared).toBeGreaterThan(deleted);
        expect(route.match(/clearSessionCookies\(/g)).toHaveLength(1);
    });

    it("the session cookie is removed by the server in exactly two places, both after a confirmed end of the session", () => {
        const users = files.filter((file) => /clearSessionCookies\(/.test(code(file)) && file !== "lib/auth/session-cookie.ts").sort();

        // An ended session found by /session-expired, and an account just
        // deleted. (NextAuth clears it too - behind lib/auth/sign-out-gate.ts.)
        expect(users).toEqual(["app/api/account/delete/route.ts", "app/session-expired/route.ts"]);
    });

    it("NextAuth's own sign-out action is behind the gate, and its built-in page is switched off", () => {
        const route = code("app/api/auth/[...nextauth]/route.ts");
        const auth  = code("lib/auth.ts");

        expect(route).toMatch(/nextauth\?\.\[0\] === "signout"/);
        expect(route.indexOf("await gateSignOut(request)")).toBeGreaterThan(-1);
        expect(route.indexOf("return handler(request, context)")).toBeGreaterThan(route.indexOf("await gateSignOut(request)"));
        // POST is not NextAuth's handler exported as it is.
        expect(route).not.toMatch(/handler as POST/);
        expect(auth).toMatch(/signOut: "\/nest"/);
    });
});
