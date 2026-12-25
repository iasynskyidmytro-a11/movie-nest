import { APP_URL } from "./addresses";
import { expect, type Page } from "./test";

/** The storage of a browser whose user has chosen the light theme and is not signed in. */
export const GUEST_WITH_LIGHT_THEME = {
    cookies: [],
    origins: [{ origin: APP_URL, localStorage: [{ name: "theme", value: "light" }] }],
};

type Frames = Record<string, { drawn: number; light: number }>;

/**
 * Notes every frame that is light, by the address it was drawn for. A flash is over
 * long before an assertion could look at the page. The theme alone does not show it:
 * the colours of a page can still fade from light when the theme is dark already. The
 * notes begin anew when a page is loaded, and go on when it is reached by a link.
 * Called before the page is opened.
 */
export async function noteFrames(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const frames: Frames = {};
        const hasLightGround = (element: Element | null) => {
            if (!element) return false;
            const [red = 0, green = 0, blue = 0, alpha = 1] = (getComputedStyle(element).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
            return alpha > 0 && red + green + blue > 300;
        };
        const look = () => {
            const html = document.documentElement;
            // Before the script of next-themes there is no theme. Firefox can ask for a frame
            // then, and in the loads whose painting was measured it drew none. Chromium and
            // WebKit were not measured: a light frame drawn that early is not noticed here.
            if (html.className !== "") {
                const here = (frames[location.pathname] ??= { drawn: 0, light: 0 });
                here.drawn += 1;
                const light = html.classList.contains("light") || html.style.colorScheme === "light"
                    || hasLightGround(document.body) || hasLightGround(document.querySelector("footer"));
                if (light) here.light += 1;
            }
            requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
        Object.assign(window, { framesByAddress: frames });
    });
}

export async function framesOf(page: Page, pathname: string): Promise<{ drawn: number; light: number }> {
    const frames = await page.evaluate(() => (window as unknown as { framesByAddress: Frames }).framesByAddress);
    return frames[pathname] ?? { drawn: 0, light: 0 };
}

/** The page is dark, no frame of it was light, and the theme that the user has chosen is still saved. */
export async function expectDarkAllAlong(page: Page, pathname: string): Promise<void> {
    await expect(page.locator("html")).toHaveClass("dark");
    // The elements of a page can be there before its first frame is noted. A page that is
    // opened again has the notes of the earlier visit, so what counts is a new one.
    const noted = (await framesOf(page, pathname)).drawn;
    await expect.poll(async () => (await framesOf(page, pathname)).drawn, { message: `a new frame of ${pathname}`, timeout: 5000 }).toBeGreaterThan(noted);
    const { light } = await framesOf(page, pathname);
    expect(light, `light frames of ${pathname}`).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("light");
}
