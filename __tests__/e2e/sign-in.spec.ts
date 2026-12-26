import fs from "fs";
import { TEST_USER_EMAIL_DOMAIN } from "@/lib/test-database-guard";
import { SESSION_FILE } from "./addresses";
import { resetLibrary } from "./catalogue";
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

test("a guest who has signed in meanwhile in another tab gets into the app by the link, and the wall is gone", async ({ page, context }) => {
    await resetLibrary();
    const wall = page.locator(".poster-wall");
    const hydrated = page.waitForResponse("**/api/auth/session");
    await page.goto("/");
    await hydrated;
    await page.waitForLoadState("networkidle");
    await expect(wall).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().filter((motion) =>
        motion.playState === "running" && motion.effect instanceof KeyframeEffect && motion.effect.target?.closest(".poster-wall-plane")).length)).toBeGreaterThan(0);
    await context.addCookies((JSON.parse(fs.readFileSync(SESSION_FILE, "utf8")) as { cookies: Parameters<typeof context.addCookies>[0] }).cookies);

    await page.getByRole("link", { name: "Create your Nest" }).click();

    await expect(page).toHaveURL("/nest");
    await expect(page.getByRole("heading", { name: "Voyage 01" })).toBeVisible();
    // Its animations end with it.
    await expect(wall).toHaveCount(0);
});

// Where the message lies is in the styles alone. On a narrow screen it has the least room.
test("a refused sign-in: the message on a narrow screen leaves the header and the form free, and can be closed", async ({ page }) => {
    const message = page.getByRole("listitem").filter({ hasText: "Sign-in failed" });
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/login?error=AccessDenied");
    // A message goes away by itself, but not from under the pointer.
    await message.hover();
    await message.evaluate((element) => Promise.all(element.getAnimations().map(({ finished }) => finished)));

    const [header, shown, form] = await Promise.all([page.getByRole("navigation"), message, page.getByRole("main")].map((element) => element.boundingBox()));
    expect(shown?.y).toBeGreaterThanOrEqual((header?.y ?? NaN) + (header?.height ?? NaN));
    expect(form?.y).toBeGreaterThanOrEqual((shown?.y ?? NaN) + (shown?.height ?? NaN));
    await expect(page.getByRole("button", { name: "Send code" })).toBeInViewport({ ratio: 1 });

    await message.getByRole("button", { name: "Close message" }).click();
    await expect(message).toHaveCount(0);
});
