/**
 * @vitest-environment jsdom
 */
import { createHash } from "crypto";
import type { ReactElement } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { ThemeProvider } from "next-themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every pixel of a new shape asks how much of the sky is left there. The colours do not.
const shape = vi.hoisted(() => ({ pixels: 0 }));
vi.mock("@/lib/sky-veil", async (importOriginal) => {
    const original = await importOriginal<typeof import("@/lib/sky-veil")>();
    const skyLeftAt: typeof original.skyLeftAt = (veil, x, y) => {
        shape.pixels += 1;
        return original.skyLeftAt(veil, x, y);
    };
    return { ...original, skyLeftAt };
});

import { PageSky, SideSky } from "@/components/starry-sky";

// jsdom has no layout and no canvas: the sizes are given here, and the pictures of the
// galaxy are taken where the sky puts them on a canvas.
const WINDOW = { width: 800, height: 200, panels: 200, textHeight: 40, cardsMovedDown: 0, homeHeight: 600 };
let size = WINDOW;
const pictures: string[] = [];
let lastPicture = new Uint8ClampedArray();
/** Every circle of the last picture: the stars. */
let circles: [x: number, y: number, radius: number][] = [];
let sizeChanged = () => {};

function openSky(theme: "dark" | "light") {
    localStorage.setItem("theme", theme);
    const { unmount } = render(<ThemeProvider attribute="class" enableSystem={false}><SideSky /></ThemeProvider>);
    return { close: unmount };
}
const chooseTheme = (theme: "dark" | "light") => act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "theme", newValue: theme }));
});

beforeEach(() => {
    size = WINDOW;
    pictures.length = 0;
    vi.stubGlobal("matchMedia", () => ({ matches: false, addListener: () => {}, removeListener: () => {} }));
    vi.stubGlobal("ResizeObserver", class {
        constructor(callback: () => void) { sizeChanged = callback; }
        observe() {}
        disconnect() {}
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        if (this.hasAttribute("data-sky-mark")) return new DOMRect(300, 80, 200, size.textHeight);
        if (this.hasAttribute("data-sky-page")) return new DOMRect(0, 0, size.width, size.homeHeight);
        if (this.hasAttribute("data-sky-clear")) return new DOMRect(0, 450, size.width, 60);
        if (this.tagName === "P") return new DOMRect(250, 450 + size.cardsMovedDown, 300, 60);
        return new DOMRect(this.hasAttribute("data-sky-content") ? size.panels : 0, 0, size.width, size.height);
    });
    const nothing = () => {};
    const context = {
        setTransform: nothing, drawImage: nothing, fillRect: nothing, beginPath: nothing, lineTo: nothing, fill: nothing,
        clearRect: () => { circles = []; },
        arc: (x: number, y: number, radius: number) => { circles.push([x, y, radius]); },
        createRadialGradient: () => ({ addColorStop: nothing }),
        createLinearGradient: () => ({ addColorStop: nothing }),
        createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: ({ data }: ImageData) => {
            lastPicture = new Uint8ClampedArray(data);
            pictures.push(createHash("sha256").update(data).digest("hex"));
        },
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
});

describe("the galaxy when the theme changes", () => {
    it("gets the colours of the other theme without a new shape", () => {
        openSky("light").close();
        openSky("dark");
        const [light, dark] = pictures;
        shape.pixels = 0;

        chooseTheme("light");
        chooseTheme("dark");

        expect(pictures.slice(2)).toEqual([light, dark]);
        expect(light).not.toBe(dark);
        expect(shape.pixels).toBe(0);
    });

    it.each([
        ["the window is higher", { ...WINDOW, height: 260 }],
        ["the window is wider", { ...WINDOW, width: 900 }],
        ["the panels begin at another place", { ...WINDOW, panels: 260 }],
    ])("has no shape from before when %s", (_, changed) => {
        const { close } = openSky("dark");
        size = changed;
        act(() => sizeChanged());
        chooseTheme("light");
        const afterChange = pictures.slice(1);
        close();
        pictures.length = 0;

        openSky("dark").close();
        openSky("light");

        expect(afterChange).toEqual(pictures);
    });
});

describe("the sky of the home page and the sign-in page", () => {
    const homePage = <div><PageSky /><div data-sky-clear><p>Below the first screen</p></div></div>;
    const signInPage = <div><PageSky /></div>;
    const HOME = { ...WINDOW, height: 580 };
    const SIGN_IN = WINDOW;
    /** What the sky measures and draws when a page has got its size. */
    const show = (page: ReactElement, itsSize: typeof WINDOW, rerender: (page: ReactElement) => void) => {
        size = itsSize;
        rerender(page);
        act(() => sizeChanged());
    };
    const onScreen = () => circles.filter(([, y]) => y <= SIGN_IN.height);

    it("is one picture that stays on the way between them, there and back", () => {
        size = HOME;
        const { rerender } = render(homePage);

        show(signInPage, SIGN_IN, rerender);
        show(homePage, { ...HOME, cardsMovedDown: 34 }, rerender);

        expect(pictures).toHaveLength(1);
    });

    it("has the same stars and the same galaxy on the first screen when the sign-in page is opened by its address", () => {
        size = SIGN_IN;
        const { rerender } = render(signInPage);
        const signIn = { stars: onScreen(), galaxy: lastPicture };

        show(homePage, HOME, rerender);

        expect(pictures).toHaveLength(2);
        expect(signIn.stars.length).toBeGreaterThan(0);
        expect(onScreen()).toEqual(signIn.stars);
        expect(lastPicture.length).toBeGreaterThan(signIn.galaxy.length);
        expect(lastPicture.slice(0, signIn.galaxy.length)).toEqual(signIn.galaxy);
    });

    // Safari on a phone leaves a canvas of more than 16,777,216 pixels empty.
    it("has fewer pixels than a dense screen where a canvas would get too large, and as many on both pages", () => {
        vi.stubGlobal("devicePixelRatio", 2);
        const canvasOf = (page: ReactElement, height: number) => {
            size = { ...WINDOW, width: 1280, homeHeight: 3802, height };
            const { container, unmount } = render(page);
            const { width, height: rows, style } = container.querySelector("canvas")!;
            unmount();
            return { pixels: width * rows, perPixel: width / parseFloat(style.width) };
        };
        const onHomePage = canvasOf(homePage, 3802);

        expect(onHomePage.pixels).toBeLessThanOrEqual(16_777_216);
        expect(onHomePage.perPixel).toBeLessThan(2);
        expect(canvasOf(signInPage, 720).perPixel).toBe(onHomePage.perPixel);
    });

    it("fades out around the marks of now, not the ones from before", () => {
        const { unmount } = render(signInPage);
        size = { ...WINDOW, textHeight: 90 };
        act(() => sizeChanged());
        const [before, afterChange] = pictures;
        unmount();
        pictures.length = 0;

        render(signInPage);

        expect(pictures).toEqual([afterChange]);
        expect(afterChange).not.toBe(before);
    });

    it("is drawn once: a mouse does not move it and no frames are asked for", () => {
        const frames = vi.spyOn(window, "requestAnimationFrame");

        render(homePage);
        act(() => sizeChanged());
        for (const clientX of [10, 60, 110]) fireEvent.pointerMove(document.body, { clientX, clientY: 20 });

        expect(pictures).toHaveLength(1);
        expect(frames).not.toHaveBeenCalled();
    });
});
