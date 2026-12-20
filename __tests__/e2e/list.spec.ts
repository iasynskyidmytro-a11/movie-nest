import { resetLibrary } from "./catalogue";
import { expect, inEveryBrowser, test, type Page } from "./test";

const rows = (page: Page) => page.getByRole("listitem").filter({ hasText: /^Voyage \d\d/ });
const row = (page: Page, title: string) => page.getByRole("listitem").filter({ hasText: title });
const openTitle = (page: Page, title: string) => page.getByRole("heading", { name: title });
/** The field between "Prev" and "Next" shows the number of the page until somebody types in it. */
const pageNumber = (page: Page, number: number) => page.getByPlaceholder(String(number), { exact: true });

test.beforeEach(resetLibrary);

test("the list filtered by type and genre takes a click at once, turns its page, and is the same after a reload", inEveryBrowser, async ({ page }) => {
    await page.goto("/nest");
    await expect(rows(page).first()).toBeVisible();

    await page.getByRole("combobox").filter({ hasText: "All" }).click();
    await page.getByRole("option", { name: /^Movies/ }).click();
    await page.getByRole("combobox").filter({ hasText: "Genre" }).click();
    await page.getByRole("option", { name: "Drama" }).click();
    await row(page, "Voyage 05").click();
    await expect(openTitle(page, "Voyage 05")).toBeVisible();

    // 02 is a comedy, 03 a series.
    await expect(rows(page).first()).toContainText("Voyage 01");
    await expect(rows(page).nth(1)).toContainText("Voyage 05");
    await expect(page.getByText("20 / 60 in Nest")).toBeVisible();

    await page.getByRole("button", { name: "Next" }).click();
    await row(page, "Voyage 59").click();
    await expect(openTitle(page, "Voyage 59")).toBeVisible();

    await expect(pageNumber(page, 2)).toBeVisible();
    await page.reload();
    await expect(openTitle(page, "Voyage 59")).toBeVisible();
    await expect(row(page, "Voyage 59")).toBeVisible();
    await expect(pageNumber(page, 2)).toBeVisible();
    await expect(page.getByText("20 / 60 in Nest")).toBeVisible();
    await expect(page.getByRole("combobox").filter({ hasText: "Movies" })).toBeVisible();
    await expect(page.getByRole("combobox").filter({ hasText: "Drama" })).toBeVisible();
});

test.describe("the rows and the page buttons fit the window", inEveryBrowser, () => {
    test.use({ reducedMotion: "reduce" });

    // On both sides of the height at which the layout becomes compact (app/globals.css).
    for (const viewport of [{ width: 1600, height: 1300 }, { width: 1920, height: 945 }]) {
        test(`${viewport.width} x ${viewport.height}`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await page.goto("/nest");
            const next = page.getByRole("button", { name: "Next" });
            await expect(next).toBeInViewport({ ratio: 1 });

            // As many rows as there is room for: the last one is whole, and one more would not fit.
            await expect(async () => {
                const first = await rows(page).first().boundingBox();
                const last = await rows(page).last().boundingBox();
                const buttons = await next.boundingBox();
                if (!first || !last || !buttons) throw new Error("the list is not drawn yet");
                const room = buttons.y - (last.y + last.height);
                expect(room).toBeGreaterThanOrEqual(0);
                expect(room).toBeLessThan(first.height * 2);
            }).toPass({ timeout: 5000 });

            const pages = Math.ceil(60 / await rows(page).count());
            await expect(page.getByText(`/ ${pages}`, { exact: true })).toBeVisible();
        });
    }
});
