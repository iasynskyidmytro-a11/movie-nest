/**
 * @vitest-environment jsdom
 */
import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LowerPart } from "@/components/landing/lower-part";

afterEach(() => vi.restoreAllMocks());

const waits = (container: HTMLElement) => container.querySelector(".landing-waits") !== null;

it("holds the pictures back until the page has loaded", () => {
    const state = vi.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    const { container } = render(<LowerPart>text</LowerPart>);
    expect(waits(container)).toBe(true);

    state.mockReturnValue("complete");
    act(() => { window.dispatchEvent(new Event("load")); });
    expect(waits(container)).toBe(false);
});

it("holds nothing back when the page is opened from another one", () => {
    vi.spyOn(document, "readyState", "get").mockReturnValue("complete");
    const { container } = render(<LowerPart>text</LowerPart>);
    expect(waits(container)).toBe(false);
});
