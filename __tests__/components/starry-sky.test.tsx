/**
 * @vitest-environment jsdom
 */
import { createHash } from "crypto";
import { act, render } from "@testing-library/react";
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
const WINDOW = { width: 800, height: 200, panels: 200, textHeight: 40 };
let size = WINDOW;
const pictures: string[] = [];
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
    // With reduced motion the stars stand still: no frames are asked for.
    vi.stubGlobal("matchMedia", () => ({ matches: true, addListener: () => {}, removeListener: () => {} }));
    vi.stubGlobal("ResizeObserver", class {
        constructor(callback: () => void) { sizeChanged = callback; }
        observe() {}
        disconnect() {}
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        if (this.tagName === "P") return new DOMRect(300, 80, 200, size.textHeight);
        return new DOMRect(this.hasAttribute("data-sky-content") ? size.panels : 0, 0, size.width, size.height);
    });
    const nothing = () => {};
    const context = {
        setTransform: nothing, clearRect: nothing, drawImage: nothing, fillRect: nothing, beginPath: nothing, arc: nothing, lineTo: nothing, fill: nothing,
        createRadialGradient: () => ({ addColorStop: nothing }),
        createLinearGradient: () => ({ addColorStop: nothing }),
        createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: ({ data }: ImageData) => { pictures.push(createHash("sha256").update(data).digest("hex")); },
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

it("the galaxy behind a page fades out around the text of now, not the one from before", () => {
    const openPage = () => render(<div><PageSky /><div data-sky-clear><p>Text</p></div></div>);
    const { unmount } = openPage();
    size = { ...WINDOW, textHeight: 90 };
    act(() => sizeChanged());
    const [before, afterChange] = pictures;
    unmount();
    pictures.length = 0;

    openPage();

    expect(pictures).toEqual([afterChange]);
    expect(afterChange).not.toBe(before);
});
