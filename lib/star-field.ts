import { skyLeftAt, type Box, type Veil } from "@/lib/sky-veil";
import { TILE_STARS, TILE_HEIGHT, TILE_WIDTH } from "@/lib/star-tile";

// The stars of the background. None of them moves. The bright ones do not lie over the
// boxes that a page names, its panels or its texts: under such a box there are only
// dimmed ones, fewer and fewer the less is left of the sky there. The sign-in page names
// the boxes of the home page and not its form: a bright star can lie behind a word there.
// Distances are CSS pixels.

export type StarColor = "white" | "blue" | "yellow" | "red";

// Of ten stars four are white, three blue, two yellow and one red, for the faint
// ones too. The tile is sorted by x, so every part of the sky gets all four.
const COLOR_ORDER: readonly StarColor[] = [
    "white", "blue", "yellow", "white", "red", "blue", "white", "yellow", "blue", "white",
];

interface Point {
    x: number;
    y: number;
}

export interface Star extends Point {
    radius: number;
    color: StarColor;
    /** Large in the tile. */
    isLarge: boolean;
}

interface FaintStar extends Point {
    radius: number;
    opacity: number;
    color: StarColor;
}

/** One faint star for this many square pixels. */
const FAINT_AREA = 1500;

// Always the same sky: the numbers come from a fixed seed.
const FAINT_TILE: readonly FaintStar[] = (() => {
    let seed = 4242;
    const random = () => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
    };
    return Array.from({ length: Math.round((TILE_WIDTH * TILE_HEIGHT) / FAINT_AREA) }, (_, index) => ({
        x: random() * TILE_WIDTH,
        y: random() * TILE_HEIGHT,
        radius: 0.35 + random() ** 2 * 0.75,
        opacity: 0.12 + random() * 0.5,
        color: colorAt(index),
    }));
})();

function colorAt(index: number): StarColor {
    return COLOR_ORDER[index % COLOR_ORDER.length] ?? "white";
}

/** The part of the page that the stars fill. */
interface StarPlace {
    width: number;
    height: number;
    /** How far below the beginning of the tile it begins. */
    top: number;
    boxes: readonly Box[];
    veil: Veil;
    /** How many large stars there are, but not more than small ones. None given: those that are large in the tile. */
    largeStars?: number;
}

// Which stars of the tile are large: one of nine by its radius, and every seventh of
// those is left out. The tile is sorted by x, so that they are missed evenly.
const LARGE_RADIUS = 2.8;
const LARGE_IN_TILE: ReadonlySet<number> = new Set(
    TILE_STARS.flatMap(([, , radius], index) => (radius >= LARGE_RADIUS ? [index] : [])).filter((_, place) => place % 7 !== 6),
);

export interface StarField {
    /** The bright stars beside the boxes. */
    largeStars: Star[];
    smallStars: Star[];
    /** The bright stars under the boxes. */
    coveredStars: Star[];
    faintStars: FaintStar[];
}

export function createStarField(place: StarPlace): StarField {
    const brightStars = TILE_STARS.flatMap(([x, y, radius], index): Star[] => (
        placesOf({ x, y }, index, place).map((point) => (
            { ...point, radius, color: colorAt(index), isLarge: LARGE_IN_TILE.has(index) }
        ))
    ));
    const freeStars = brightStars.filter((star) => !isCovered(star, place.boxes)).sort((a, b) => b.radius - a.radius);
    const largeStars = place.largeStars === undefined
        ? freeStars.filter((star) => star.isLarge)
        : pickLargeStars(freeStars, Math.min(place.largeStars, freeStars.length / 2), place.width / 2);
    return {
        largeStars,
        smallStars: freeStars.filter((star) => !largeStars.includes(star)),
        coveredStars: brightStars.filter((star) => isCovered(star, place.boxes)),
        faintStars: FAINT_TILE.flatMap((star, index) => (
            placesOf(star, index, place).map((point) => ({ ...star, ...point }))
        )),
    };
}

/** From one large star to the next on the left, and to the next of the same colour. */
const LARGE_GAP = 160;
const SAME_COLOR_GAP = 320;

/**
 * The largest stars, which come first in `stars`. On the left of the tile many of them
 * stand close together and have the same colour, and such a group draws the eye: there
 * they are taken at a distance from each other.
 */
function pickLargeStars(stars: readonly Star[], count: number, middle: number): Star[] {
    const largest = stars.slice(0, count);
    const leftCount = largest.filter((star) => star.x < middle).length;
    const left: Star[] = [];
    for (const star of stars) {
        if (left.length === leftCount) break;
        const isClose = left.some((other) => (
            Math.hypot(other.x - star.x, other.y - star.y) < (other.color === star.color ? SAME_COLOR_GAP : LARGE_GAP)
        ));
        if (star.x < middle && !isClose) left.push(star);
    }
    return [...left, ...largest.filter((star) => star.x >= middle)];
}

/** Where a star of the tile is seen: the tile is repeated. */
function placesOf(star: Point, index: number, { width, height, top, boxes, veil }: StarPlace) {
    // Steps of the golden ratio spread evenly over 0 to 1, so the stars thin out without holes.
    const rank = (index * 0.618034) % 1;
    const places: Point[] = [];
    for (let x = star.x; x <= width; x += TILE_WIDTH) {
        for (let y = star.y - top; y <= height; y += TILE_HEIGHT) {
            if (y >= 0 && (!isCovered({ x, y }, boxes) || rank < skyLeftAt(veil, x, y))) places.push({ x, y });
        }
    }
    return places;
}

function isCovered({ x, y }: Point, boxes: readonly Box[]) {
    return boxes.some((box) => x > box.left && x < box.right && y > box.top && y < box.bottom);
}
