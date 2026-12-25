import { createHash } from "crypto";
import { describe, expect, it } from "vitest";
import { createNebulaPainter, type NebulaColors } from "@/lib/nebula";

const DARK: NebulaColors = { edge: [72, 98, 220], cloud: [178, 78, 190], heart: [255, 196, 170], opacity: 0.5 };
const LIGHT: NebulaColors = { edge: [104, 124, 246], cloud: [205, 110, 226], heart: [255, 180, 150], opacity: 0.45 };

const SIDES = { left: 0, width: 1200, height: 449, veil: { boxes: [{ left: 420, right: 780, top: -Infinity, bottom: Infinity }], distance: 380 } };
const PAGE = {
    left: 0, width: 1400, height: 561,
    veil: { boxes: [{ left: 420, right: 980, top: 90, bottom: 330 }, { left: 140, right: 560, top: 520.5, bottom: 640 }], distance: 160 },
};

function pictureOf(paint: ReturnType<typeof createNebulaPainter>, scale: number, place: typeof SIDES, colors: NebulaColors) {
    const columns = Math.ceil(place.width / scale);
    const pixels = new Uint8ClampedArray(columns * Math.ceil(place.height / scale) * 4);
    paint(pixels, columns, scale, place, colors);
    return createHash("sha256").update(pixels).digest("hex");
}

/**
 * The digests are those of the picture as it was computed in one go, with the colours
 * worked out from the same numbers and nothing kept in between. In each of the two
 * places one of the themes gets another byte when the kept numbers are rounded to 32 bits.
 */
describe("the galaxy that is coloured from a kept shape is the same in every byte as one computed in one go", () => {
    it.each([
        ["on the sides of the panels", 4, SIDES, {
            dark:  "bc3ca2625ed616abc302006118798077491c024e74a01e0af8cff7ea125cfa09",
            light: "91c6d2834c3fc0ad80e8c98004f3654035f609faf92d4dc10431551ad3e581d1",
        }],
        ["behind a whole page", 6, PAGE, {
            dark:  "5ac2408a8c736c694c69ba4a1e42584e105030de6ae9b14377acc33a2484f2f2",
            light: "31411aa69a08f5abb5827f059c2ddc6873e9513523d6d8b48ae952ee48de06a7",
        }],
    ])("%s", (_, scale, place, { dark, light }) => {
        const paint = createNebulaPainter();

        expect(pictureOf(paint, scale, place, DARK)).toBe(dark);
        expect(pictureOf(paint, scale, place, LIGHT)).toBe(light);
        expect(pictureOf(paint, scale, place, DARK)).toBe(dark);
    });
});
