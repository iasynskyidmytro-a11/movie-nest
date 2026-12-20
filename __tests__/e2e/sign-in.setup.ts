import { MAIN_ACCOUNT, SESSION_FILE } from "./addresses";
import { signIn } from "./sign-in";
import { expect, test } from "./test";

// The one sign-in of the main account in a run. The other tests start from the
// session it leaves behind.
test("the main test account signs in with the emailed code", async ({ page }) => {
    await page.goto("/login");
    await signIn(page, MAIN_ACCOUNT);
    // The page itself and not only its address: a test that ends while a page is
    // loading can wait five seconds for the screenshot that Playwright takes then.
    await expect(page.getByRole("heading", { name: "Your Nest is empty" })).toBeVisible();

    await page.context().storageState({ path: SESSION_FILE });
});
