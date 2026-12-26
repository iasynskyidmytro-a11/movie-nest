/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { ALL_IMAGES, entryPage, postersIn } from "../helpers/entry-pages";

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/login", useRouter: () => nav, useSearchParams: () => nav.params }));
vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));
const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast }));
vi.mock("@/lib/prisma", () => { throw new Error("the sign-in page has no use for a database"); });
vi.mock("@/components/starry-sky", () => ({ PageSky: () => null }));

Element.prototype.scrollTo = () => {};
const open = async (query = "", images = ALL_IMAGES) => {
    nav.params = new URLSearchParams(query);
    return render(await entryPage("/login", images));
};
const googleButton = () => screen.queryByRole("button", { name: "Continue with Google" });

beforeEach(() => vi.clearAllMocks());
afterEach(() => { document.body.innerHTML = ""; localStorage.clear(); });

describe("sign-in page", () => {
    it("shows the form over the wall of the home page", async () => {
        const { container } = await open();

        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sign in to your Nest.");
        expect(document.activeElement).toBe(screen.getByPlaceholderText("Email"));
        expect(googleButton()).not.toBeNull();
        expect(new Set(postersIn(container.querySelector(".poster-wall")!)).size).toBe(31);
    });

    it("works without images", async () => {
        const { container } = await open("", "");

        expect(container.querySelector(".poster-wall")).toBeNull();
        expect(screen.getByRole("button", { name: "Send code" })).toBeTruthy();
    });

    it("comes from the server without fields and with a wall that waits: an address typed before the scripts would be lost", async () => {
        const page = await entryPage("/login", ALL_IMAGES);
        document.body.innerHTML = `<div id="page">${renderToString(page)}</div>`;
        const wall = document.querySelector(".poster-wall")!;
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Sign in to your Nest.");
        expect(document.querySelectorAll("input, form")).toHaveLength(0);
        expect(wall.hasAttribute("data-waits")).toBe(true);

        const root = await act(async () => hydrateRoot(document.getElementById("page")!, page));

        expect(screen.getByPlaceholderText("Email")).toBeTruthy();
        expect(wall.isConnected).toBe(true);
        expect(wall.hasAttribute("data-waits")).toBe(false);
        act(() => root.unmount());
    });

    it("has the terms under the form, and in the footer the notice of TMDB without them", async () => {
        await open();
        const linksOf = (element: HTMLElement) => within(element).getAllByRole("link").map((a) => a.getAttribute("href"));

        expect(linksOf(screen.getByRole("main"))).toEqual(["/terms", "/privacy"]);
        const footer = screen.getByRole("contentinfo");
        expect(linksOf(footer)).toEqual(["/terms#copyright", "https://www.themoviedb.org/", expect.stringContaining("linkedin.com")]);
        expect(within(footer).getByText("This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.")).toBeTruthy();
        expect(within(footer).getByAltText("TMDB logo")).toBeTruthy();
    });

    it.each([
        ["AccessDenied", "Google did not confirm this email address. Sign in with a code sent to your email instead."],
        ["SignInUnavailable", "Temporarily unavailable. Please try again later."],
        ["Anything", "An authentication error occurred. Please try again."],
    ])("says why Google sent the visitor back (%s) and keeps the rest of the address", async (error, description) => {
        await open(`callbackUrl=%2Fpeople&error=${error}`);

        expect(toast).toHaveBeenCalledExactlyOnceWith({ variant: "destructive", title: "Sign-in failed", description });
        expect(nav.replace).toHaveBeenCalledExactlyOnceWith("?callbackUrl=%2Fpeople");
    });

    it("does not offer Google again to a visitor who has to confirm the address of a Google account", async () => {
        await open("email=someone%40example.com&googleLink=made-up");

        expect(googleButton()).toBeNull();
        const field = screen.getByPlaceholderText<HTMLInputElement>("Email");
        expect([field.value, field.readOnly]).toEqual(["someone@example.com", true]);
    });
});
