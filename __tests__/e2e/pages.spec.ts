import { resetLibrary } from "./catalogue";
import { expect, inEveryBrowser, test, type Locator, type Page } from "./test";

/** Exceptions and errors in the console: a failed hydration, a blocked script, a request that was refused. */
function errorsOf(page: Page): string[] {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    return errors;
}

// The errors are read after something that the page's own script has made: what
// it has fetched, or its answer to a click. A failed hydration is among them by
// then. A text that the server sends is on the screen before the hydration, and
// on a slow computer such a test ends too early to see it fail.
test.describe("signed in", inEveryBrowser, () => {
    test.beforeEach(resetLibrary);

    test("/nest opens with no error for a saved session, and the theme switch repaints it", async ({ page }) => {
        const errors = errorsOf(page);
        await page.goto("/nest");

        await expect(page.getByRole("heading", { name: "Voyage 01" })).toBeVisible();
        // The name comes from a request of the page itself: the server accepts the session there too.
        await expect(page.getByRole("button", { name: "e2e", exact: true })).toBeVisible();

        const background = await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
        await page.getByRole("button", { name: "Toggle theme" }).click();
        await expect(page.locator("body")).not.toHaveCSS("background-color", background);
        expect(errors).toEqual([]);
    });

    const pages: [string, (page: Page) => Locator][] = [
        ["/wishlist", (page) => page.getByRole("heading", { name: "Your Planned list is empty" })],
        ["/top-movies", (page) => page.getByRole("heading", { name: "Voyage 10" }).first()],
        ["/franchises", (page) => page.getByRole("button", { name: "View details for The Third Harbour" })],
        ["/discover", (page) => page.getByRole("button", { name: /^Available in/ })],
        ["/people", (page) => page.getByRole("heading", { name: "Ada Testwood" })],
        ["/settings", (page) => page.getByText("Current session")],
    ];
    for (const [path, madeByThePage] of pages) {
        test(`${path} opens with no error`, async ({ page }) => {
            const errors = errorsOf(page);
            await page.goto(path);

            await expect(madeByThePage(page)).toBeVisible();
            await expect(page).toHaveURL(path);
            expect(errors).toEqual([]);
        });
    }

    test("/guide opens with no error and answers a question", async ({ page }) => {
        const errors = errorsOf(page);
        await page.goto("/guide");

        await page.getByRole("button", { name: "What is the Nest and what goes in it?" }).click();
        await expect(page.getByText("is your main movie and series library")).toBeVisible();
        await expect(page).toHaveURL("/guide");
        expect(errors).toEqual([]);
    });
});

test.describe("a guest", inEveryBrowser, () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    for (const [path, role, name] of [
        ["/", "link", "Create your Nest"],
        ["/login", "button", "Send code"],
        ["/terms", "heading", "Terms of Service"],
        ["/privacy", "heading", "Privacy Policy"],
    ] as const) {
        test(`${path} opens with no error`, async ({ page }) => {
            const errors = errorsOf(page);
            // These pages have little or no script of their own. They are hydrated in
            // one piece, and only then does the app ask who is signed in.
            const hydrated = page.waitForResponse("**/api/auth/session");
            await page.goto(path);

            await hydrated;
            await expect(page.getByRole(role, { name }).first()).toBeVisible();
            await expect(page).toHaveURL(path);
            expect(errors).toEqual([]);
        });
    }
});
