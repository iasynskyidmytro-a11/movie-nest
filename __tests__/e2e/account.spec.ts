import { devices, type Browser } from "@playwright/test";
import { TEST_USER_EMAIL_DOMAIN } from "@/lib/test-database-guard";
import { accountExists } from "./catalogue";
import { lastLetterTo, signIn } from "./sign-in";
import { expect, keepInside, test, type Page } from "./test";
import { expectDarkAllAlong, GUEST_WITH_LIGHT_THEME, noteFrames } from "./theme";

// Each of these tests ends its sessions, so each has an account of its own.
test.use({ storageState: GUEST_WITH_LIGHT_THEME });

type Cookies = Awaited<ReturnType<ReturnType<Page["context"]>["storageState"]>>;

/**
 * A browser that has kept the cookies of a session is sent to the sign-in page.
 * The address without a way back shows that the cookie was there and was refused:
 * a visitor without one gets `/login?callbackUrl=...`.
 */
async function expectRefused(browser: Browser, cookies: Cookies): Promise<void> {
    const context = await browser.newContext({ storageState: cookies });
    await keepInside(context);
    const page = await context.newPage();
    await page.goto("/nest");
    await expect(page).toHaveURL("/login");
    await context.close();
}

async function signInAt(page: Page, email: string): Promise<void> {
    await page.goto("/login");
    await signIn(page, email);
    await expect(page.getByRole("heading", { name: "Your Nest is empty" })).toBeVisible();
    // The theme the user has chosen, whatever the pages before the sign-in look like.
    await expect(page.locator("html")).toHaveClass("light");
}

/** The sign-in page after a session has ended: dark all along, with the light theme still saved. */
async function expectSignInPage(page: Page): Promise<void> {
    await expect(page).toHaveURL("/login");
    await expect(page.getByRole("button", { name: "Send code" })).toBeVisible();
    await expectDarkAllAlong(page, "/login");
}

test("a session ended from another browser is over at the next click, and so is every one after the sign-out from all devices", async ({ page, browser }) => {
    const email = `sessions@${TEST_USER_EMAIL_DOMAIN}`;
    const context = await browser.newContext({ userAgent: devices["Desktop Firefox"].userAgent, storageState: GUEST_WITH_LIGHT_THEME });
    await keepInside(context);
    const other = await context.newPage();
    await noteFrames(page);
    await noteFrames(other);
    await signInAt(page, email);
    await signInAt(other, email);
    const endedAlone = await context.storageState();

    await page.goto("/settings");
    await page.getByRole("button", { name: "Sign out of Windows · Firefox" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByText("Signed out of Windows · Firefox.")).toBeVisible();

    // A click inside the open app, which does not load the page anew.
    await other.getByRole("link", { name: "Planned", exact: true }).click();
    await expectSignInPage(other);
    await expectRefused(browser, endedAlone);

    await signInAt(other, email);
    const endedWithAll = await page.context().storageState();
    await page.getByRole("button", { name: "Sign out from all devices" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out everywhere" }).click();
    await expectSignInPage(page);
    await other.getByRole("link", { name: "Planned", exact: true }).click();
    await expectSignInPage(other);
    await expectRefused(browser, endedWithAll);
    await context.close();
});

test("an account is deleted through the emailed link: it is gone, and a browser that was signed in is refused", async ({ page, browser }) => {
    const email = `leaving@${TEST_USER_EMAIL_DOMAIN}`;
    await signInAt(page, email);
    const kept = await page.context().storageState();
    await page.goto("/settings");
    await page.getByRole("button", { name: "Delete Account" }).click();
    await page.getByRole("button", { name: "Send confirmation email" }).click();
    await expect(page.getByText("Confirmation email sent.")).toBeVisible();
    expect(await accountExists(email)).toBe(true);

    const link = /\S+\/settings\/delete-account\?token=\S+/.exec(await lastLetterTo(page, email))?.[0] ?? "";
    expect(link.length, "the link in the email").toBeGreaterThan(0);
    // Followed from a page that is not of this app, as from a mail program. When
    // a step fails, Playwright prints the address it was given, and the one of a
    // page that was still on its way when the step began. So the token goes to a
    // script and not to `goto`, the next step waits for the page to be there, and
    // no address is looked at before the account is gone.
    const mail = await page.context().newPage();
    await Promise.all([
        mail.waitForEvent("domcontentloaded"),
        mail.evaluate((address) => window.location.assign(address), link),
    ]);
    await mail.getByRole("button", { name: "Delete permanently" }).click();
    await expect(mail.getByText("Account deleted", { exact: true })).toBeVisible();
    await expect(mail).toHaveURL("/");

    expect(await accountExists(email)).toBe(false);
    await expectRefused(browser, kept);
});
