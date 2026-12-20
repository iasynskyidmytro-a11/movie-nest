import { test as base } from "@playwright/test";
import { APP_URL } from "./addresses";

export { expect, type Locator, type Page } from "@playwright/test";

/** Every browser test takes `test` from here: its pages reach this app and nothing else. */
export const test = base.extend({
    context: async ({ context }, provide) => {
        await context.route((url) => url.origin !== APP_URL, (route) => route.abort());
        // /discover asks for it when it is opened, and the app would have to ask TMDb.
        await context.route(`${APP_URL}/api/trending`, (route) => route.fulfill({ json: { fetchedAt: Date.now(), items: [] } }));
        await provide(context);
    },
});
