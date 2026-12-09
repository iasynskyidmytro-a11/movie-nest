/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";

// The home page shows "How it works" only when there is a complete catalogue
// preview. Without one the whole block is left out - heading, text, steps and
// frames - and the rest of the page stays as it is.

vi.mock("@/lib/home-preview", () => ({ getHomePreview: vi.fn() }));

// Page chrome that has nothing to do with the block under test.
vi.mock("next/link", () => ({
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/components/background-canvas", () => ({ BackgroundCanvas: () => null }));
vi.mock("@/components/hero-title", () => ({ HeroTitle: () => <h1>Movie Nest</h1> }));
vi.mock("@/components/public-nav", () => ({ PublicNav: () => <nav data-testid="public-nav" /> }));
vi.mock("@/components/footer", () => ({ Footer: () => <footer data-testid="footer" /> }));
vi.mock("@/components/force-dark", () => ({ ForceDark: () => null }));
vi.mock("@/components/home-notifications", () => ({ HomeNotifications: () => null }));

import HomePage, { metadata } from "@/app/(public)/page";
import { getHomePreview, type HomePreview } from "@/lib/home-preview";

const title = (name: string) => ({ title: name, posterPath: null, tmdbRating: 8.4, year: "1994" });
const complete: HomePreview = {
    topByRevenue:   [title("Blockbuster")],
    topByRating:    [title("The Shawshank Redemption"), title("The Godfather")],
    topSeries:      [title("Some Series")],
    cameronOrdered: [{ tmdbId: 280, ...title("Terminator 2: Judgment Day") }],
};

async function renderHome(preview: HomePreview | null) {
    vi.mocked(getHomePreview).mockResolvedValue(preview);
    return render(await HomePage());
}

beforeEach(() => {
    vi.mocked(getHomePreview).mockReset();
});

describe("home page — How it works", () => {
    it("shows the block when there is a complete preview", async () => {
        const { getByRole, getByText, getAllByText } = await renderHome(complete);
        expect(getByRole("heading", { name: "How it works" })).toBeTruthy();
        expect(getByText("Up and running in under a minute.")).toBeTruthy();
        expect(getByText("Catalogue your films")).toBeTruthy();
        expect(getByText("Explore tops by era")).toBeTruthy();
        expect(getByText("Explore further by talent")).toBeTruthy();
        expect(getAllByText("The Shawshank Redemption").length).toBeGreaterThan(0);
    });

    it("leaves the whole block out when there is no preview: heading, text, steps and frames", async () => {
        const { queryByRole, queryByText, container } = await renderHome(null);
        expect(queryByRole("heading", { name: "How it works" })).toBeNull();
        expect(queryByText("Up and running in under a minute.")).toBeNull();
        expect(queryByText("Catalogue your films")).toBeNull();
        expect(queryByText("Explore tops by era")).toBeNull();
        expect(queryByText("Explore further by talent")).toBeNull();
        expect(container.textContent).not.toContain("homemovienest.app/nest");
    });

    it("keeps the rest of the page when the block is left out", async () => {
        const { getByRole, getByText, getByTestId, getAllByRole } = await renderHome(null);
        expect(getByRole("heading", { name: "Movie Nest" })).toBeTruthy();
        expect(getByText("Ready to start your collection?")).toBeTruthy();
        expect(getByTestId("public-nav")).toBeTruthy();
        expect(getByTestId("footer")).toBeTruthy();
        const links = getAllByRole("link").map((a) => a.getAttribute("href"));
        expect(links.filter((h) => h === "/login").length).toBeGreaterThanOrEqual(2);
    });

    it("has the same sections around the block in both states", async () => {
        const withBlock = await renderHome(complete);
        const sectionsWith = withBlock.container.querySelectorAll("section").length;
        withBlock.unmount();
        const without = await renderHome(null);
        expect(without.container.querySelectorAll("section").length).toBe(sectionsWith - 1);
    });

    it("the block comes back as soon as a preview is available again", async () => {
        const first = await renderHome(null);
        expect(first.queryByRole("heading", { name: "How it works" })).toBeNull();
        first.unmount();
        const second = await renderHome(complete);
        expect(second.getByRole("heading", { name: "How it works" })).toBeTruthy();
    });

    it("SEO metadata does not depend on the preview", () => {
        expect(metadata.title).toBe("Movie Nest - Your Personal Film Collection");
        expect(String(metadata.description)).toContain("Build your personal movie and series library");
    });
});
