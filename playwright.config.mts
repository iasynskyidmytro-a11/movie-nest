import { defineConfig, devices } from "@playwright/test";
import { APP_URL, RESULTS_FOLDER, SESSION_FILE } from "./__tests__/e2e/addresses";

// The browser tests: `npm run test:e2e`. How they are run and what belongs to
// them: docs/agent-operations/TESTING_STRATEGY.md, "Browser tests".
//
// `.mts` for the reason given in vitest.config.mts, and because the type check
// of the application, which `next build` runs as well, does not read it.
export default defineConfig({
    testDir:   "__tests__/e2e",
    outputDir: RESULTS_FOLDER,
    // One account, and its library is changed by the tests.
    workers:    1,
    retries:    0,
    forbidOnly: Boolean(process.env.CI),
    reporter:   "list",
    globalTeardown: "./__tests__/e2e/database.ts",
    webServer: {
        command: "node --import tsx __tests__/e2e/stand.ts",
        // 200 only once the app reaches its database.
        url:     `${APP_URL}/api/health`,
        // Never somebody else's server: a port in use ends the run.
        reuseExistingServer: false,
        timeout: 180_000,
    },
    use: {
        ...devices["Desktop Chrome"],
        baseURL:    APP_URL,
        locale:     "en-US",
        timezoneId: "UTC",
        // In CI the text of the report has to do: nothing is published there,
        // and a trace holds the cookies of the session.
        trace:         process.env.CI ? "off" : "retain-on-failure",
        screenshot:    process.env.CI ? "off" : "only-on-failure",
        // A click that the page does not take fails soon, with its reason.
        actionTimeout: 5000,
    },
    projects: [
        { name: "sign-in", testMatch: "sign-in.setup.ts" },
        { name: "chromium", testMatch: "*.spec.ts", dependencies: ["sign-in"], use: { storageState: SESSION_FILE } },
        // Run by hand, not in CI, with the session that the sign-in in Chromium saved.
        // The tag is `inEveryBrowser` in __tests__/e2e/test.ts.
        { name: "firefox", testMatch: "*.spec.ts", grep: /@every-browser/, dependencies: ["sign-in"], use: { ...devices["Desktop Firefox"], storageState: SESSION_FILE } },
        { name: "webkit",  testMatch: "*.spec.ts", grep: /@every-browser/, dependencies: ["sign-in"], use: { ...devices["Desktop Safari"],  storageState: SESSION_FILE } },
    ],
});
