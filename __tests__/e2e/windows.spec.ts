import { resetLibrary } from "./catalogue";
import { expect, inEveryBrowser, test } from "./test";

test.beforeEach(resetLibrary);

test("from a filmography through a franchise to another film: added there, marked on every level on the way back and in Nest", inEveryBrowser, async ({ page }) => {
    await page.goto("/people");
    await page.getByRole("tab", { name: "Filmography" }).click();
    await page.getByRole("listitem").filter({ hasText: "The First Harbour" }).hover();
    await page.getByRole("button", { name: "View details for The First Harbour" }).click();

    const window = page.getByRole("dialog");
    const card = window.getByRole("listitem").filter({ hasText: "The Second Harbour" });
    await expect(window.getByRole("heading", { name: "The First Harbour" })).toBeVisible();
    await window.getByRole("button", { name: "Open the Harbour franchise" }).click();
    await card.hover();
    await window.getByRole("button", { name: "View details for The Second Harbour" }).click();
    await expect(window.getByRole("heading", { name: "The Second Harbour" })).toBeVisible();
    await window.getByRole("button", { name: "Add to Nest" }).click();
    await expect(window.getByText("In Nest")).toBeVisible();

    await window.getByRole("button", { name: "Back" }).click();
    await expect(card.getByText("In Nest").first()).toBeVisible();
    await window.getByRole("button", { name: "Back" }).click();
    await expect(window.getByRole("heading", { name: "The First Harbour" })).toBeVisible();

    // Esc is for the window, though the message of the add came after it: that one stays, with its Undo.
    const undo = page.getByRole("button", { name: "Undo" });
    await expect(undo).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(window).toBeHidden();
    await expect(undo).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "The Second Harbour" }).getByText("In Nest").first()).toBeVisible();

    // The page takes clicks again, and the library has the film without a reload.
    await page.getByRole("link", { name: "Nest", exact: true }).click();
    await expect(page.getByText("61 in Nest")).toBeVisible();
});
