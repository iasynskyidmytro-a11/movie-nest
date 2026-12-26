import { test as base, type BrowserContext } from "@playwright/test";
import { APP_URL } from "./addresses";

export { expect, type Locator, type Page } from "@playwright/test";

/** The host of the images of TMDB. No test reaches it. */
const IMAGE_HOST = "https://image.tmdb.org";
const ONE_PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** Lets the pages of a browser context reach this app and nothing else. A test that opens a context of its own calls it. */
export async function keepInside(context: BrowserContext): Promise<void> {
    await context.route((url) => url.origin !== APP_URL, (route) => route.abort());
    // The home page and the sign-in page show posters. Answered here, and cacheable like the real ones.
    await context.route(`${IMAGE_HOST}/**`, (route) => route.fulfill({ body: ONE_PIXEL, contentType: "image/png", headers: { "cache-control": "public, max-age=31536000" } }));
    // /discover asks for it when it is opened, and the app would have to ask TMDb.
    await context.route(`${APP_URL}/api/trending`, (route) => route.fulfill({ json: { fetchedAt: Date.now(), items: [] } }));
}

/**
 * Marks a test of what the engine of a browser can change: the layout, the focus,
 * scripts and storage. It runs in Firefox and WebKit as well (playwright.config.mts).
 */
export const inEveryBrowser = { tag: "@every-browser" };

/** Every browser test takes `test` from here. */
export const test = base.extend({
    context: async ({ context }, provide) => {
        await keepInside(context);
        await provide(context);
    },
});
