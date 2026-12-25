import { skyLeftAt, type Box, type Veil } from "@/lib/sky-veil";
import { TILE_STARS, TILE_HEIGHT, TILE_WIDTH } from "@/lib/star-tile";

// The stars of the background. The bright ones stand still. On the pages before
// sign-in a passing mouse pushes them, and they slow down and stay where they
// stopped. They never enter a box: the panels, the texts and the forms. Under a box
// lie only stars that never move, fewer and fewer the less is left of the sky there.
// The faint stars never move either.
// Distances are CSS pixels, speeds are pixels in a sixtieth of a second.

const PUSH_RADIUS = 110;
const PUSH_FORCE = 0.5;
/** The travel of the mouse, in a sixtieth of a second, that gives the full push. */
const FULL_PUSH_TRAVEL = 6;
const DAMPING = 0.96;
const MAX_SPEED = 1.6;
const REST_SPEED = 0.02;
const BOUNCE = -0.5;

// A pushed star makes its neighbours give way. Without it the mouse sweeps the
// stars into heaps and leaves the rest empty. It fades out after the last push:
// crowded stars would push each other forever.
const SPACING = 80;
const SPACING_FORCE = 0.2;
const SPACING_FADE = 120;

/** How much of its light a pushed star keeps after a sixtieth of a second. */
const GLOW_FADE = 0.975;

export type StarColor = "white" | "blue" | "yellow" | "red";

// Of ten stars four are white, three blue, two yellow and one red, for the faint
// ones too. The tile is sorted by x, so every part of the sky gets all four.
const COLOR_ORDER: readonly StarColor[] = [
    "white", "blue", "yellow", "white", "red", "blue", "white", "yellow", "blue", "white",
];

export interface Point {
    x: number;
    y: number;
}

export interface Star extends Point {
    vx: number;
    vy: number;
    radius: number;
    color: StarColor;
    /** 0 to 1: a pushed star flares up and fades. */
    glow: number;
}

export interface FaintStar extends Point {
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

export interface StarField {
    stars: Star[];
    /** Bright stars under the boxes: they do not move. */
    coveredStars: Star[];
    faintStars: FaintStar[];
    width: number;
    height: number;
    /** How far below the beginning of the tile the field begins. */
    top: number;
    boxes: readonly Box[];
    veil: Veil;
    /** How many of the bright stars of the tile there are outside the boxes, 0 to 1. */
    share: number;
    /** Sixtieths of a second since the mouse pushed a star. */
    sincePush: number;
}

export function createStarField(
    width: number,
    height: number,
    top: number,
    boxes: readonly Box[],
    veil: Veil,
    share: number,
): StarField {
    const field: StarField = {
        stars: [], coveredStars: [], faintStars: [], width, height, top, boxes, veil, share, sincePush: SPACING_FADE,
    };
    field.stars = createBrightStars(field).filter((star) => !boxAt(star, boxes));
    placeStillStars(field);
    return field;
}

/** The content has grown or shrunk: the stars that it covers step aside, the others keep their places. */
export function moveBoxes(field: StarField, boxes: readonly Box[], veil: Veil) {
    field.boxes = boxes;
    field.veil = veil;
    placeStillStars(field);
    for (const star of field.stars) {
        const box = boxAt(star, boxes);
        if (box) star.x = star.x - box.left < box.right - star.x ? box.left : box.right;
    }
}

function placeStillStars(field: StarField) {
    field.coveredStars = createBrightStars(field).filter((star) => boxAt(star, field.boxes));
    field.faintStars = FAINT_TILE.flatMap((star, index) => (
        placesOf(star, index, field, 1).map((place) => ({ ...star, ...place }))
    ));
}

function createBrightStars(field: StarField): Star[] {
    return TILE_STARS.flatMap(([x, y, radius], index) => (
        placesOf({ x, y }, index, field, field.share).map((place) => (
            { ...place, vx: 0, vy: 0, radius, color: colorAt(index), glow: 0 }
        ))
    ));
}

/** Where a star of the tile is seen in the field: the tile is repeated. `share` counts outside the boxes. */
function placesOf(star: Point, index: number, { width, height, top, boxes, veil }: StarField, share: number) {
    // Steps of the golden ratio spread evenly over 0 to 1, so the stars thin out without holes.
    const rank = (index * 0.618034) % 1;
    const places: Point[] = [];
    for (let x = star.x; x <= width; x += TILE_WIDTH) {
        for (let y = star.y - top; y <= height; y += TILE_HEIGHT) {
            if (y >= 0 && rank < (boxAt({ x, y }, boxes) ? skyLeftAt(veil, x, y) : share)) places.push({ x, y });
        }
    }
    return places;
}

function boxAt({ x, y }: Point, boxes: readonly Box[]) {
    return boxes.find((box) => x > box.left && x < box.right && y > box.top && y < box.bottom);
}

export function stopStars(field: StarField) {
    for (const star of field.stars) {
        star.vx = 0;
        star.vy = 0;
        star.glow = 0;
    }
}

export function isNearStar(field: StarField, { x, y }: Point) {
    return field.stars.some((star) => Math.hypot(star.x - x, star.y - y) < PUSH_RADIUS);
}

/**
 * Moves the stars by `time` sixtieths of a second. `travel` is how far the mouse
 * went in that time: a mouse that stands still pushes nothing. Returns whether a
 * star is still moving or fading.
 */
export function moveStars(field: StarField, mouse: Point | null, travel: number, time: number): boolean {
    field.sincePush += time;
    if (mouse && travel > 0) pushAway(field, mouse, Math.min(1, travel / time / FULL_PUSH_TRAVEL) * time);
    const spacing = Math.max(0, 1 - field.sincePush / SPACING_FADE);
    if (spacing > 0) keepSpacing(field.stars, spacing * SPACING_FORCE * time);

    const damping = Math.pow(DAMPING, time);
    const fading = Math.pow(GLOW_FADE, time);
    let moving = false;
    for (const star of field.stars) {
        star.glow = star.glow < 0.01 ? 0 : star.glow * fading;
        if (star.glow > 0) moving = true;

        const speed = Math.hypot(star.vx, star.vy);
        const scale = (speed > MAX_SPEED ? MAX_SPEED / speed : 1) * damping;
        star.vx *= scale;
        star.vy *= scale;
        if (speed * scale < REST_SPEED) {
            star.vx = 0;
            star.vy = 0;
            continue;
        }
        moving = true;
        step(star, field, time);
    }
    return moving;
}

function step(star: Star, { width, height, boxes }: StarField, time: number) {
    const x = star.x + star.vx * time;
    const y = star.y + star.vy * time;
    // A star that leaves the field comes back at the opposite edge.
    const next = { x: x < 0 ? width : x > width ? 0 : x, y: y < 0 ? height : y > height ? 0 : y };
    const box = boxAt(next, boxes);
    if (!box) {
        star.x = next.x;
        star.y = next.y;
    } else if (next.x !== x || next.y !== y) {
        // The opposite edge is covered.
        star.vx *= BOUNCE;
        star.vy *= BOUNCE;
    } else if (star.x <= box.left || star.x >= box.right) {
        star.x = star.x <= box.left ? box.left : box.right;
        star.y = y;
        star.vx *= BOUNCE;
    } else {
        star.x = x;
        star.y = star.y <= box.top ? box.top : box.bottom;
        star.vy *= BOUNCE;
    }
}

function pushAway(field: StarField, mouse: Point, strength: number) {
    for (const star of field.stars) {
        const dx = star.x - mouse.x;
        const dy = star.y - mouse.y;
        const distance = Math.hypot(dx, dy);
        if (distance === 0 || distance >= PUSH_RADIUS) continue;
        const force = (1 - distance / PUSH_RADIUS) * PUSH_FORCE * strength;
        star.vx += (dx / distance) * force;
        star.vy += (dy / distance) * force;
        star.glow = Math.min(1, star.glow + force / 2);
        field.sincePush = 0;
    }
}

/** Stars that both stand still keep their places, however close they are. */
function keepSpacing(stars: Star[], strength: number) {
    const moving = new Set(stars.filter((star) => star.vx !== 0 || star.vy !== 0));
    for (const star of moving) {
        for (const other of stars) {
            const dx = star.x - other.x;
            const dy = star.y - other.y;
            if (Math.abs(dx) >= SPACING || Math.abs(dy) >= SPACING) continue;
            const distance = Math.hypot(dx, dy);
            if (distance === 0 || distance >= SPACING) continue;
            const force = (1 - distance / SPACING) * strength;
            star.vx += (dx / distance) * force;
            star.vy += (dy / distance) * force;
            // Another moving star gets its own turn.
            if (moving.has(other)) continue;
            other.vx -= (dx / distance) * force;
            other.vy -= (dy / distance) * force;
        }
    }
}
