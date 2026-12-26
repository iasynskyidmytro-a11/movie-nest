import { resetLibrary } from "./catalogue";
import { expect, inEveryBrowser, test, type Locator, type Page } from "./test";
import { expectDarkAllAlong, expectLightAllAlong, framesOf, GUEST_WITH_LIGHT_THEME, noteFrames } from "./theme";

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

    test("/guide opens with no error, its contents lead to a section and a question opens", async ({ page }) => {
        const errors = errorsOf(page);
        await page.goto("/guide");

        const link = page.getByRole("navigation", { name: "Guide contents" }).getByRole("link", { name: "FAQ" });
        await link.click();
        await expect(page).toHaveURL("/guide#faq");
        await expect(link).toHaveAttribute("aria-current", "true");
        // What the server has sent can stay in the page, hidden, for a moment after React has
        // rendered the page itself: the text can be there twice, and once for a person.
        const question = page.getByText("Can I undo a delete?").filter({ visible: true });
        await expect(question).toBeInViewport();

        await question.click();
        await expect(page.getByText("No. Add the title again.").filter({ visible: true })).toBeVisible();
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

// What a visitor sees before the app's own script has run, and in the one frame
// after a link, takes a browser: it is over before the page is ready.
test.describe("a guest with the light theme saved", inEveryBrowser, () => {
    test.use({ storageState: GUEST_WITH_LIGHT_THEME });
    test.beforeEach(({ page }) => noteFrames(page));

    for (const path of ["/", "/login", "/login/link"]) {
        test(`${path} is dark before its scripts are there and stays dark`, async ({ page }) => {
            let release = () => {};
            const held = new Promise<void>((resolve) => { release = resolve; });
            await page.route("**/_next/static/**/*.js", async (route) => {
                await held;
                await route.continue();
            });
            await page.goto(path, { waitUntil: "domcontentloaded" });
            await expect(page.locator("html")).toHaveClass("dark");
            await expect(page.locator("body")).toHaveCSS("background-color", "rgb(20, 20, 20)");

            let hydrated = page.waitForResponse("**/api/auth/session");
            release();
            await hydrated;
            await expectDarkAllAlong(page, path);

            hydrated = page.waitForResponse("**/api/auth/session");
            await page.reload();
            await hydrated;
            await expectDarkAllAlong(page, path);
        });
    }

    test("links and Back: the home page and the sign-in page have no light frame, the terms and the privacy policy no dark one", async ({ page }) => {
        const hydrated = page.waitForResponse("**/api/auth/session");
        await page.goto("/terms");
        await hydrated;
        await expect(page.locator("html")).toHaveClass("light");

        await page.getByRole("link", { name: "Back to Home" }).click();
        await expect(page.getByRole("link", { name: "Create your Nest" })).toBeVisible();
        await expectDarkAllAlong(page, "/");
        await page.getByRole("contentinfo").getByRole("link", { name: "Terms of Service" }).click();
        await expect(page.getByRole("heading", { name: "Terms of Service" }).first()).toBeVisible();
        await expectLightAllAlong(page, "/terms");
        await page.goBack();
        await expect(page.getByRole("link", { name: "Create your Nest" })).toBeVisible();
        await expectDarkAllAlong(page, "/");

        await page.getByRole("link", { name: "Create your Nest" }).click();
        await expect(page.getByRole("button", { name: "Send code" })).toBeVisible();
        await expectDarkAllAlong(page, "/login");

        await page.getByRole("main").getByRole("link", { name: "Privacy Policy" }).click();
        await expect(page.getByRole("heading", { name: "Privacy Policy" }).first()).toBeVisible();
        await expectLightAllAlong(page, "/privacy");
        await page.goBack();
        await expect(page.getByRole("button", { name: "Send code" })).toBeVisible();
        await expectDarkAllAlong(page, "/login");

        // The notes of the first page are still there, so no step loaded a page anew.
        expect((await framesOf(page, "/terms")).light).toBeGreaterThan(0);
    });
});
