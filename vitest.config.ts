import { defineConfig } from "vitest/config";
import fs from "fs";
import path from "path";

const SERVER_FILE = path.resolve(__dirname, "server.js");

// Three groups of tests, each a Vitest project. A test belongs to the group
// of its folder:
//   fast           - unit, component and route tests with replaced
//                    dependencies: `npm test`
//   infrastructure - real sockets, SMTP, TLS and child processes:
//                    `npm run test:infra`
//   postgres       - a real PostgreSQL: `npm run test:postgres`. Refuses to
//                    start without TEST_DATABASE_URL - a skipped test would
//                    look like a passed one.
// `npm run test:all` runs the three together, `npm run test:coverage` does the
// same and measures what they execute. A component test names its
// environment itself (`@vitest-environment jsdom` in its first lines).
//
// No React plugin: Vite compiles TSX by itself, with the JSX runtime that
// `tsconfig.json` names (`jsx: react-jsx`). (Originally `@vitejs/plugin-react`
// was loaded here; the tests pass the same without it - removed 2026-12-18.)
export default defineConfig({
    resolve: {
        alias: {
            "@": path.resolve(__dirname, "."),
        },
    },
    plugins: [
        {
            // Coverage is matched against the code Vite makes of a file. The
            // test of `server.js` loads it through Node.js instead, so what
            // was executed is known by the positions of the file on disk:
            // against Vite's version `main()`, which no test calls, is shown
            // as executed.
            name:    "server-js-as-written",
            enforce: "post",
            transform(_code, id) {
                if (path.resolve(id) !== SERVER_FILE) return;
                return { code: fs.readFileSync(SERVER_FILE, "utf8"), map: null };
            },
        },
    ],
    test: {
        environment: "node",
        globals:     true,
        // Measured only with `--coverage`. What the numbers leave out:
        // docs/agent-operations/TESTING_STRATEGY.md, "Coverage".
        coverage: {
            provider: "v8",
            // The code of the running application. A file that no test loads
            // is in the report too, with 0 %, because it is matched here.
            include: [
                "{app,components,contexts,hooks,lib,types}/**/*.{ts,tsx}",
                "instrumentation.ts",
                "proxy.ts",
                "server.js",
            ],
            // Vitest looks for the patterns above anywhere in a path, so
            // `components/**` also finds `__tests__/components/**`.
            exclude:  ["__tests__/**"],
            reporter: ["text", "json-summary", "html"],
        },
        projects: [
            {
                extends: true,
                test: {
                    name:    "fast",
                    include: ["__tests__/{unit,integration,components}/**/*.test.{ts,tsx}"],
                },
            },
            {
                extends: true,
                test: {
                    name:    "infrastructure",
                    include: ["__tests__/infrastructure/**/*.test.ts"],
                },
            },
            {
                extends: true,
                test: {
                    name:        "postgres",
                    include:     ["__tests__/postgres/**/*.test.ts"],
                    globalSetup: ["__tests__/postgres/require-test-database.ts"],
                    // One file after another, after the other groups: the
                    // files share one database - its users, its catalogue,
                    // its migrations - and a file removes what it finds of
                    // them, also what another file would still be using.
                    fileParallelism: false,
                    sequence:        { groupOrder: 1 },
                },
            },
        ],
    },
});
