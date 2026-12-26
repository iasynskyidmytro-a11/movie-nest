/**
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { AppPicture } from "@/components/landing/app-picture";

it("offers the screen of the app in two sizes with their real widths and names the frame", () => {
    render(
        <AppPicture
            picture={{ src: "/large.webp", width: 2000, height: 1000 }}
            small={{ src: "/small.webp", width: 1240, height: 620 }}
            alt="A screen of the app"
            windows={[{ of: "movie:1", kind: "poster", size: "w342", left: 0, top: 0, width: 500, height: 600 }]}
            paths={new Map([["movie:1 poster", "/poster.jpg"]])}
        />,
    );

    // One name for the whole, and it is there before the images inside are.
    const frame = screen.getByRole("img", { name: "A screen of the app" });
    expect(screen.getAllByRole("img")).toEqual([frame]);

    const [poster, own] = frame.querySelectorAll("img");
    expect(own.srcset).toBe("/small.webp 1240w, /large.webp 2000w");
    expect(own.sizes).not.toBe("");
    expect(poster.src).toBe("https://image.tmdb.org/t/p/w342/poster.jpg");
    expect([poster, own].map((image) => image.getAttribute("loading"))).toEqual(["lazy", "lazy"]);
});
