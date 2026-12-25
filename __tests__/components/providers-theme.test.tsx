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

    it("the saved theme is back on the next page that follows it", () => {
        const { goTo } = open("/login");

        goTo("/terms");

        expect(shown()).toEqual(LIGHT);
        expect(localStorage.getItem("theme")).toBe("light");
    });

    it("a theme chosen in another tab does not reach a dark page, and is there on the next one", () => {
        localStorage.setItem("theme", "dark");
        const { goTo } = open("/login");

        localStorage.setItem("theme", "light");
        act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "theme", newValue: "light" })); });
        expect(shown()).toEqual(DARK);

        goTo("/terms");
        expect(shown()).toEqual(LIGHT);
    });
});
