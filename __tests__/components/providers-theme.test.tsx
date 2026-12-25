/**
 * @vitest-environment jsdom
 */
import { useLayoutEffect } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// next-themes itself runs here. Only the address of the page and what the theme
// has no part in are replaced.
const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
vi.mock("next-auth/react", () => ({ SessionProvider: ({ children }: { children: React.ReactNode }) => children }));

import { Providers } from "@/app/providers";

const html = document.documentElement;
const shown = () => ({ theme: html.className, controls: html.style.colorScheme });
const LIGHT = { theme: "light", controls: "light" };
const DARK  = { theme: "dark",  controls: "dark" };

/**
 * What a page finds in its layout effects. There the router measures a new page, so
 * the browser computes its colours: a theme that changes later is a fade from the
 * colours of the other one.
 */
const measuredIn: ReturnType<typeof shown>[] = [];
function Page() {
    useLayoutEffect(() => { measuredIn.push(shown()); }, []);
    return null;
}
const app = () => <Providers><Page key={nav.pathname} /></Providers>;

function open(pathname: string) {
    nav.pathname = pathname;
    const { rerender } = render(app());
    return { goTo: (next: string) => { nav.pathname = next; rerender(app()); } };
}

beforeEach(() => {
    measuredIn.length = 0;
    html.className = "";
    html.style.colorScheme = "";
    localStorage.setItem("theme", "light");
    vi.stubGlobal("matchMedia", () => ({ matches: false, addListener: () => {}, removeListener: () => {} }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
});

describe("the theme by the address, with the light theme saved", () => {
    it.each(["/", "/login", "/login/link", "/login/anything/below"])("%s is dark, and the light theme stays saved", (pathname) => {
        open(pathname);

        expect(shown()).toEqual(DARK);
        expect(localStorage.getItem("theme")).toBe("light");
    });

    it.each(["/terms", "/privacy", "/nest", "/login-help"])("%s has the saved theme", (pathname) => {
        open(pathname);

        expect(shown()).toEqual(LIGHT);
    });

    it("a dark page reached by a link is dark before anything measures it", () => {
        const { goTo } = open("/terms");
        expect(shown()).toEqual(LIGHT);

        goTo("/login");

        expect(measuredIn.at(-1)).toEqual(DARK);
        expect(shown()).toEqual(DARK);
    });

    it("the page that follows a dark one has the saved theme before anything measures it", () => {
        const { goTo } = open("/login");

        goTo("/terms");

        expect(measuredIn.at(-1)).toEqual(LIGHT);
        expect(shown()).toEqual(LIGHT);
        expect(localStorage.getItem("theme")).toBe("light");
    });

    it("the page that follows a dark one stays dark when the dark theme is the saved one", () => {
        localStorage.setItem("theme", "dark");
        const { goTo } = open("/login");

        goTo("/terms");

        expect(measuredIn.at(-1)).toEqual(DARK);
        expect(shown()).toEqual(DARK);
        expect(localStorage.getItem("theme")).toBe("dark");
    });

    it("a theme chosen in another tab does not reach a dark page, and is there on the next one", () => {
        localStorage.setItem("theme", "dark");
        const { goTo } = open("/login");

        localStorage.setItem("theme", "light");
        act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "theme", newValue: "light" })); });
        expect(shown()).toEqual(DARK);

        goTo("/terms");
        expect(measuredIn.at(-1)).toEqual(LIGHT);
        expect(shown()).toEqual(LIGHT);
    });
});

/**
 * Every element of the page fades when its colours are computed anew with the CSS
 * transitions on. jsdom computes no styles by itself, so what is shown here is when the
 * app asks for them.
 */
describe("the styles of the page when the theme changes", () => {
    const computed: { theme: string; transitionsHeld: boolean }[] = [];
    const chooseTheme = (theme: string) => act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: "theme", newValue: theme }));
    });

    /** The script of next-themes sets the theme before the first frame, and jsdom does not run it. */
    const load = (pathname: string, theme: "light" | "dark") => {
        html.className = theme;
        return open(pathname);
    };

    beforeEach(() => {
        computed.length = 0;
        vi.spyOn(document.body, "getBoundingClientRect").mockImplementation(() => {
            const added = [...document.head.querySelectorAll("style")].map((style) => style.textContent);
            computed.push({ theme: html.className, transitionsHeld: added.some((text) => text.includes("transition:none")) });
            return new DOMRect();
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("are computed in the new theme before next-themes gives the transitions back", async () => {
        load("/terms", "light");

        await chooseTheme("dark");
        await chooseTheme("light");

        expect(computed).toEqual([{ theme: "dark", transitionsHeld: true }, { theme: "light", transitionsHeld: true }]);
    });

    it.each([["/terms", "light", "/privacy"], ["/login", "dark", "/terms"]] as const)("are not asked for by the first load of %s in %s, nor by a link from it to %s", async (from, theme, to) => {
        const { goTo } = load(from, theme);

        await act(async () => goTo(to));

        expect(computed).toEqual([]);
    });
});
