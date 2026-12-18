import { describe, it, expect } from "vitest";
import { codeOf as code, sourceFiles } from "../helpers/source-code";

/**
 * Every page under `app/(app)` checks the session ITSELF.
 *
 * The `(app)` layout checks it too, but a layout is rendered on a full page
 * load only. On a navigation inside the app Next.js renders just the page,
 * so a page without its own check is served to a session that was revoked
 * a minute ago. (That is how guide, people, top-movies, discover and
 * transfer behaved until they got the call; none of them shows account
 * data, but they had no business answering.)
 *
 * Pages are discovered from the file system, so a page added later is
 * covered without touching this file.
 */

const APP_GROUP = "app/(app)";

// "app/(app)/settings/delete-account/page.tsx" -> "/settings/delete-account"
const routeOf = (file: string) => file.slice(APP_GROUP.length, -"/page.tsx".length) || "/";

// Renders nothing and reads nothing: it only forwards to /nest, whose page
// does the check.
const FORWARD_ONLY = new Set(["/auth/redirect"]);

const all = sourceFiles(APP_GROUP).filter((file) => file.endsWith("/page.tsx")).sort();
const guarded = all.filter((file) => !FORWARD_ONLY.has(routeOf(file)));

describe("pages under app/(app)", () => {
    it("are found (a broken walk must not make the checks below pass vacuously)", () => {
        const routes = all.map(routeOf);

        expect(routes.length).toBeGreaterThanOrEqual(11);
        for (const route of ["/nest", "/wishlist", "/franchises", "/settings", "/settings/delete-account", "/guide", "/people", "/top-movies", "/discover", "/transfer"]) {
            expect(routes).toContain(route);
        }
    });

    it.each(guarded.map((file) => [routeOf(file), file]))("%s asks for the session itself", (_route, file) => {
        const source = code(file as string);

        expect(source).toMatch(/import\s*\{[^}]*\brequireUserId\b[^}]*\}\s*from\s*["']@\/lib\/auth\/require-user["']/);
        expect(source).toMatch(/export default async function \w+\(/);
        expect(source).toMatch(/await requireUserId\(\)/);
    });

    it.each(guarded.map((file) => [routeOf(file), file]))("%s does so before anything else in the page runs", (_route, file) => {
        const source = code(file as string);
        const body = source.slice(source.search(/export default async function \w+\(/));
        const open = body.indexOf("{", body.indexOf(")"));
        const firstStatement = body.slice(open + 1).trimStart();

        // The check is the first statement of the component - nothing is
        // read or rendered ahead of it.
        expect(firstStatement).toMatch(/^(const \w+ = )?await requireUserId\(\);/);
    });

    it("the only page without the check just forwards", () => {
        const forwardOnly = all.filter((file) => FORWARD_ONLY.has(routeOf(file)));

        expect(forwardOnly).toHaveLength(1);
        const source = code(forwardOnly[0]);
        expect(source).toMatch(/redirect\("\/nest"\)/);
        expect(source).not.toMatch(/prisma|getServerSession|fetch\(/);
    });

    it("the layout still checks on a full page load", () => {
        const layout = code(`${APP_GROUP}/layout.tsx`);

        expect(layout).toMatch(/await getServerSession\(authOptions\)/);
        expect(layout).toMatch(/redirect\(SESSION_EXPIRED_PATH\)/);
    });
});
