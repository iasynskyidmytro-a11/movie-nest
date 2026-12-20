/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { HowItWorks, type PreviewMovie } from "@/components/how-it-works";

// The block itself renders with empty lists too: it must not count on the first
// element of one. (The home page shows it only with a complete preview:
// home-page-how-it-works.test.tsx.)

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
});
