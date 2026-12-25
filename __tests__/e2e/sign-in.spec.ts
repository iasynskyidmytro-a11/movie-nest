import { TEST_USER_EMAIL_DOMAIN } from "@/lib/test-database-guard";
import { signIn } from "./sign-in";
import { expect, test } from "./test";
import { expectDarkAllAlong, GUEST_WITH_LIGHT_THEME, noteFrames } from "./theme";

test.use({ storageState: GUEST_WITH_LIGHT_THEME });

test("a guest signs in on the way to a page, lands on that page, and after the log out it is closed again", async ({ page }) => {
    await noteFrames(page);
    await page.goto("/people");
    await expect(page).toHaveURL("/login?callbackUrl=%2Fpeople");

    await signIn(page, `guest@${TEST_USER_EMAIL_DOMAIN}`);
    await expect(page).toHaveURL("/people");
    await expect(page.locator("html")).toHaveClass("light");

    await page.getByRole("button", { name: "guest", exact: true }).click();
    await page.getByRole("menuitem", { name: "Log out" }).click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("link", { name: "Create your Nest" })).toBeVisible();
    await expectDarkAllAlong(page, "/");

    await page.goto("/people");
    await expect(page).toHaveURL("/login?callbackUrl=%2Fpeople");
});
