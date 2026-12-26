import { describe, expect, it } from "vitest";
import { LANDING_IMAGE_NAMES, missingLandingImages, readLandingImages } from "@/lib/landing-images";

/** A line for every image, each with a file of its own: `movie:598 poster file0.jpg`. */
const LINES = LANDING_IMAGE_NAMES.map((name, i) => `${name} file${i}.jpg`);
const COMPLETE = LINES.join("\n");
const fileOf = (name: string) => `/file${LANDING_IMAGE_NAMES.indexOf(name)}.jpg`;

describe("the images of the pages before sign-in", () => {
    it("are all found in a complete text, and nothing is reported", () => {
        const { wall, fans, paths } = readLandingImages(COMPLETE);

        expect(wall).toHaveLength(31);
        expect(Object.values(fans).map((fan) => fan.length)).toEqual([5, 5, 5]);
        expect(paths.get("collection:230 backdrop")).toBe(fileOf("collection:230 backdrop"));
        expect(missingLandingImages(COMPLETE)).toBeNull();
    });

    it("stand in the order of the code, whatever the order and the line ends of the text", () => {
        const expected = readLandingImages(COMPLETE);

        expect(readLandingImages(LINES.toReversed().join("\r\n"))).toMatchObject({ wall: expected.wall, fans: expected.fans });
        expect(readLandingImages(LINES.join(" ")).wall).toEqual(expected.wall);
    });

    it("are none without the variable, and the report says so", () => {
        const { wall, fans, paths } = readLandingImages("");

        expect([wall, fans, paths.size]).toEqual([[], { planned: [], nest: [], watchlist: [] }, 0]);
        expect(missingLandingImages("")).toContain("none of them");
    });

    it.each([
        ["is missing", ""],
        ["has no file", "movie:598 poster"],
        ["has a whole address", "movie:598 poster https://image.tmdb.org/t/p/w500/file0.jpg"],
        ["has a path out of the folder", "movie:598 poster ../file0.jpg"],
        ["has another kind of file", "movie:598 poster file0.svg"],
        ["has no id", "movie poster file0.jpg"],
        ["is no line at all", "<script>"],
    ])("lose one image only when its line %s, and the report names it", (_, line) => {
        const text = [line, ...LINES.slice(1)].join("\n");

        expect(LANDING_IMAGE_NAMES[0]).toBe("movie:598 poster");
        expect(readLandingImages(text).wall).toEqual(readLandingImages(COMPLETE).wall.slice(1));
        expect(missingLandingImages(text)).toMatch(/has not these: movie:598 poster$/);
    });
});
