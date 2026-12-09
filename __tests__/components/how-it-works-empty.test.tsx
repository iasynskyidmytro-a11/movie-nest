/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { HowItWorks, type PreviewMovie } from "@/components/how-it-works";

// The home page hands this block four lists from the catalogue. When the
// database is unreachable or empty the lists are empty, and the block has to
// render anyway - it used to read the first element of an empty list.

const movie = (title: string): PreviewMovie => ({ title, posterPath: null, tmdbRating: 8.4, year: "1994" });

describe("HowItWorks with and without catalogue data", () => {
    it("renders with four empty lists and still shows its three steps", () => {
        const { container, getByText } = render(
            <HowItWorks searchPreview={[]} nestPreview={[]} seriesPreview={[]} talentPreview={[]} />,
        );
        expect(getByText("Catalogue your films")).toBeTruthy();
        expect(getByText("Explore tops by era")).toBeTruthy();
        expect(getByText("Explore further by talent")).toBeTruthy();
        expect(container.querySelectorAll("img").length).toBe(0);
    });

    it("renders when only some lists are empty", () => {
        expect(() =>
            render(
                <HowItWorks
                    searchPreview={[movie("Blockbuster")]}
                    nestPreview={[]}
                    seriesPreview={[]}
                    talentPreview={[]}
                />,
            ),
        ).not.toThrow();
    });

    it("shows the first title of the list when there is data", () => {
        const { getAllByText } = render(
            <HowItWorks
                searchPreview={[movie("Blockbuster")]}
                nestPreview={[movie("The Shawshank Redemption"), movie("The Godfather")]}
                seriesPreview={[movie("Some Series")]}
                talentPreview={[{ tmdbId: 280, ...movie("Terminator 2: Judgment Day") }]}
            />,
        );
        expect(getAllByText("The Shawshank Redemption").length).toBeGreaterThan(0);
    });
});
