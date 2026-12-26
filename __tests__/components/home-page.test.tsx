/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { ALL_IMAGES, entryPage, postersIn } from "../helpers/entry-pages";

// The home page shows images of TMDB from LANDING_IMAGES. It is whole without them, and
// it needs no database: a page that loads its client fails here.

vi.mock("@/lib/prisma", () => { throw new Error("the home page has no use for a database"); });
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/components/starry-sky", () => ({ PageSky: () => null }));

Element.prototype.scrollTo = () => {};
const open = async (images: string) => render(await entryPage("/", images));

describe("home page", () => {
    it("shows the wall, three fans and the windows of its pictures", async () => {
        const { container, getByRole } = await open(ALL_IMAGES);

        expect(new Set(postersIn(container.querySelector(".poster-wall")!)).size).toBe(31);
        expect([...container.querySelectorAll(".poster-fan")].map((fan) => postersIn(fan).length)).toEqual([5, 5, 5]);
        const frame = getByRole("img", { name: "The page of a film: its story, its cast and its poster" });
        expect(postersIn(frame).map((src) => src.replace(/\d+\.jpg$/, ""))).toEqual(["https://image.tmdb.org/t/p/w1280/file", "https://image.tmdb.org/t/p/w500/file"]);
    });

    it("without images keeps everything else", async () => {
        const complete = await open(ALL_IMAGES);
        complete.container.querySelector(".poster-wall")!.remove();
        const text = complete.container.textContent;
        complete.unmount();

        const { container, getByRole, getAllByRole } = await open("");
        expect(postersIn(container)).toEqual([]);
        expect(container.querySelector(".poster-wall, .poster-fan")).toBeNull();
        expect(getByRole("heading", { level: 1 }).textContent).toBe("More than movies. Your collection.");
        expect(container.textContent).toBe(text);
        expect(getAllByRole("link").filter((a) => a.getAttribute("href") === "/login")).toHaveLength(3);
    });
});
