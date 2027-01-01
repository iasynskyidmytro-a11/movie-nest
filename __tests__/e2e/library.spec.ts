import { resetLibrary } from "./catalogue";
import type { Request } from "@playwright/test";
import { expect, inEveryBrowser, test, type Page } from "./test";

const TITLE = "Voyage to the Lighthouse";

/** Its row in the list. A message about the title is a list item as well, but does not begin with it. */
const row = (page: Page) => page.getByRole("listitem").filter({ hasText: new RegExp(`^${TITLE}`) });

/** The request in which the page asks the server for itself again (`router.refresh()`): not a prefetch of a link. */
const isRefreshOf = (page: Page, request: Request) =>
    request.headers().rsc === "1" && !("next-router-prefetch" in request.headers()) && new URL(request.url()).pathname === new URL(page.url()).pathname;

/**
 * The page shows a change before the server has confirmed it, and asks for itself
 * again once it is confirmed. This waits for both, so that a reload shows what was
 * saved. A reload that cuts the second request short is aborted in Firefox: Next.js
 * then goes to the page by itself.
 */
async function saved(page: Page, method: "PATCH" | "DELETE", action: () => Promise<void>): Promise<void> {
    let answered = false;
    const answer = page.waitForResponse((response) => {
        if (response.request().method() === method && response.url().includes("/api/movies/")) answered = true;
        return answered;
    });
    const refresh = page.waitForRequest((request) => answered && isRefreshOf(page, request));
    await action();
    expect((await answer).status()).toBe(200);
    const refreshed = await (await refresh).response();
    expect(await refreshed?.finished(), "the page asked for itself again").toBeNull();
}

// High enough that the message of one step does not lie over the buttons of the next.
test.use({ viewport: { width: 1920, height: 945 } });
test.beforeEach(resetLibrary);

test("a title is found, added to Nest, moved to Planned and back with Undo, moved again and deleted - and each state is the saved one", inEveryBrowser, async ({ page }) => {
    await page.goto("/discover");
    // Drawn by the script of the page: a text typed before the hydration is lost (seen in WebKit).
    await expect(page.getByText(/last updated/)).toBeVisible();
    await page.getByPlaceholder("Add movie to nest via title...").fill("voyage");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    // Forced, because what appears covers the title: the buttons of the card. The click on one is not forced.
    await page.getByRole("heading", { name: TITLE }).first().hover({ force: true });
    await page.getByRole("button", { name: `Add ${TITLE} to Nest` }).click();
    await expect(page.getByText("Added to Nest!", { exact: true })).toBeVisible();

    // By the link, without a reload: the new title is in the list.
    await page.getByRole("link", { name: "Nest", exact: true }).click();
    await row(page).click();
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();

    await saved(page, "PATCH", () => page.getByRole("button", { name: "Move to Planned" }).click());
    await expect(row(page)).toHaveCount(0);
    await saved(page, "PATCH", () => page.getByRole("button", { name: "Undo" }).click());
    await expect(row(page)).toBeVisible();
    await page.reload();
    await expect(row(page)).toBeVisible();

    await row(page).click();
    await saved(page, "PATCH", () => page.getByRole("button", { name: "Move to Planned" }).click());
    await page.reload();
    // For a moment the list can be there twice, once hidden: the server sends it after the rest of the page.
    await expect(page.getByText("60 in Nest").filter({ visible: true })).toBeVisible();
    await expect(row(page)).toHaveCount(0);

    await page.goto("/wishlist");
    await row(page).click();
    await page.getByRole("button", { name: "Delete" }).click();
    await saved(page, "DELETE", () => page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click());
    await page.reload();
    await expect(page.getByRole("heading", { name: "Your Planned list is empty" })).toBeVisible();
});

// The page comes back from the router's cache, without a request: it is as new
// as the last time the app asked for it.
test("a title taken off the Watchlist is still off it after another page and browser Back", async ({ page }) => {
    const title = page.getByRole("listitem").filter({ hasText: "Voyage 05" });
    await page.goto("/nest");
    await title.click();
    await expect(page.getByRole("heading", { name: "Voyage 05" })).toBeVisible();
    await saved(page, "PATCH", () => page.getByRole("button", { name: "In Watchlist" }).click());

    // The titles that are not in the Watchlist: the same word, struck through.
    await page.getByRole("combobox").filter({ hasText: "All" }).click();
    await page.getByRole("option", { name: /^Watchlist\s*1$/ }).click();
    await expect(page.getByText("1 / 60 in Nest")).toBeVisible();

    await page.getByRole("link", { name: "People", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Ada Testwood" })).toBeVisible();
    await page.goBack();

    await expect(page.getByText("1 / 60 in Nest")).toBeVisible();
    await expect(title).toBeVisible();
});
