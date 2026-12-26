/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

import { PosterWall } from "@/components/landing/posters";
import { PublicNav } from "@/components/public-nav";
import { AnimationProvider } from "@/contexts/animation-context";

function openPage() {
    const { container, unmount } = render(
        <AnimationProvider><PublicNav /><PosterWall posters={["/poster.jpg"]} /></AnimationProvider>,
    );
    const moving = () => ({
        wall: !container.querySelector(".poster-wall")?.hasAttribute("data-still"),
        logo: !container.querySelector(".glitch-text")?.classList.contains("no-animation"),
        pressed: screen.getByRole("button", { name: "Toggle animations" }).getAttribute("aria-pressed"),
    });
    return { moving, close: unmount };
}

afterEach(() => localStorage.clear());

it("the switch of the pages before sign-in stops the wall and the logo, starts them again and says which it is", () => {
    const { moving, close } = openPage();
    const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Toggle animations" }));
    const all = { wall: true, logo: true, pressed: "true" };
    const none = { wall: false, logo: false, pressed: "false" };
    expect(moving()).toEqual(all);

    toggle();
    expect(moving()).toEqual(none);

    // The next visit remembers it.
    close();
    const next = openPage();
    expect(next.moving()).toEqual(none);
    toggle();
    expect(next.moving()).toEqual(all);
});
