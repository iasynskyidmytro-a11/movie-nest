import { rise, skyLeftAt, type Veil } from "@/lib/sky-veil";

// The galaxy behind the stars: a band across the whole background. It never moves,
// so its shape is computed once for a size of the window.

type Rgb = readonly [red: number, green: number, blue: number];

export interface NebulaColors {
    /** The edges of the band, its clouds, and the light in its middle. */
    edge: Rgb;
    cloud: Rgb;
    heart: Rgb;
    opacity: number;
}

/** A cloud of its own beside the band: its middle, and how far it reaches from there. */
export interface Glow {
    x: number;
    y: number;
    radiusX: number;
    radiusY: number;
}

/** A part of the sky, from `left` on, in a field of `width` by `height`. */
interface NebulaPlace {
    left: number;
    width: number;
    height: number;
    veil: Veil;
    glow?: Glow;
}

/** The size of the largest clouds, in CSS pixels. */
const CLOUD_SIZE = 230;

/** The brightest part of the glow, next to 1 in the middle of the band. */
const GLOW_LIGHT = 0.62;
/** What is left of the glow under a text: with nothing there it would be a frame around a black box. */
const GLOW_UNDER_TEXT = 0.35;
/** So many radii from its middle the glow is too faint for any pixel, however the clouds bend it. */
const GLOW_REACH = 2.4;

/**
 * Returns a function that paints the galaxy into RGBA pixels, which have to be empty.
 * One pixel stands for `scale` CSS pixels: clouds are soft, and a full-size picture
 * would take many times longer.
 *
 * It keeps the last shape: that takes tens of milliseconds, its colours a few. A change
 * of the theme needs new colours only, and the animation that plays then would stand
 * still for the time of a new shape.
 */
export function createNebulaPainter() {
    let kept: { key: string; shape: Float64Array } | null = null;

    return (pixels: Uint8ClampedArray, columns: number, scale: number, place: NebulaPlace, colors: NebulaColors) => {
        const { left, width, height, veil, glow } = place;
        const edges = veil.boxes.flatMap((box) => [box.left, box.top, box.right, box.bottom]);
        const key = [pixels.length, columns, scale, left, width, height, veil.distance, ...edges, glow?.x, glow?.y, glow?.radiusX, glow?.radiusY].join();
        if (kept?.key !== key) kept = { key, shape: shapeNebula(pixels.length / 4, columns, scale, place) };
        colorNebula(pixels, kept.shape, colors);
    };
}

/**
 * Three numbers for each pixel: its light, its place between the colours of the edge and
 * of the clouds, and how much of the heart is in it. A pixel without light shows nothing.
 * In 64 bits: rounded to 32, a few pixels of some sizes get another colour.
 */
function shapeNebula(count: number, columns: number, scale: number, { left, width, height, veil, glow }: NebulaPlace) {
    const shape = new Float64Array(count * 3);
    for (let index = 0; index < count; index++) {
        const x = left + (index % columns) * scale;
        const y = Math.floor(index / columns) * scale;
        const shown = skyLeftAt(veil, x, y);
        const inGlow = glow && Math.abs(x - glow.x) < GLOW_REACH * glow.radiusX && Math.abs(y - glow.y) < GLOW_REACH * glow.radiusY;
        if (shown === 0 && !inGlow) continue;

        const u = x / CLOUD_SIZE;
        const v = y / CLOUD_SIZE;
        // Noise bent by other noise gives wisps instead of round spots.
        const bendX = clouds(u, v);
        const bendY = clouds(u + 5.2, v + 1.3);
        const cloud = rise(0.33, 0.66, clouds(u + 1.6 * bendX, v + 1.6 * bendY));
        const detail = clouds(u * 1.9 + 1.4 * bendY + 9, v * 1.9 + 1.4 * bendX);

        // The band climbs from the lower left to the upper right.
        const middle = height * (0.74 - (0.48 * x) / width);
        const distance = (y - middle) / (height * 0.27) + (bendX - 0.5) * 1.3;
        const band = Math.exp(-1.5 * distance * distance);
        const heart = Math.exp(-8 * distance * distance);
        // Dark dust lies before the light: threads along the band, spots in its middle.
        const threads = (1 - rise(0, 0.11, Math.abs(detail - 0.5))) * band * 0.4;
        const spots = rise(0.5, 0.66, detail) * heart * 0.5;

        const light = (band * (0.26 + 0.74 * cloud) + 0.35 * heart + 0.1 * cloud) * (1 - threads) * (1 - spots);
        let glowLight = 0;
        if (inGlow) {
            const across = (x - glow.x) / glow.radiusX + (bendX - 0.5) * 1.1;
            const down = (y - glow.y) / glow.radiusY + (bendY - 0.5) * 1.1;
            const wisps = (0.16 + 0.84 * cloud) * (0.5 + 0.5 * rise(0, 0.11, Math.abs(detail - 0.5)));
            glowLight = GLOW_LIGHT * Math.exp(-1.8 * (across * across + down * down)) * wisps * (GLOW_UNDER_TEXT + (1 - GLOW_UNDER_TEXT) * shown);
        }
        shape[index * 3] = Math.min(1, Math.min(1, light) * shown + glowLight);
        shape[index * 3 + 1] = rise(0.4, 0.6, clouds(u * 0.9 + 30, v * 0.9 + 12));
        shape[index * 3 + 2] = heart * (0.35 + 0.5 * cloud);
    }
    return shape;
}

function colorNebula(pixels: Uint8ClampedArray, shape: Float64Array, colors: NebulaColors) {
    for (let index = 0; index < pixels.length / 4; index++) {
        const light = shape[index * 3];
        if (light === 0) continue;
        const tint = shape[index * 3 + 1];
        const warmth = shape[index * 3 + 2];
        for (const channel of [0, 1, 2] as const) {
            const outer = colors.edge[channel] + (colors.cloud[channel] - colors.edge[channel]) * tint;
            pixels[index * 4 + channel] = outer + (colors.heart[channel] - outer) * warmth;
        }
        pixels[index * 4 + 3] = light * colors.opacity * 255;
    }
}

/** Five layers of noise, each finer and weaker than the one before: 0 to 1. */
function clouds(x: number, y: number) {
    let sum = 0;
    let weight = 0.5;
    for (let layer = 0; layer < 5; layer++) {
        sum += noise(x, y) * weight;
        x = x * 2.03 + 17.1;
        y = y * 2.03 + 31.7;
        weight /= 2;
    }
    return sum / 0.96875;
}

function noise(x: number, y: number) {
    const column = Math.floor(x);
    const row = Math.floor(y);
    const across = rise(0, 1, x - column);
    const down = rise(0, 1, y - row);
    const upper = randomAt(column, row) * (1 - across) + randomAt(column + 1, row) * across;
    const lower = randomAt(column, row + 1) * (1 - across) + randomAt(column + 1, row + 1) * across;
    return upper * (1 - down) + lower * down;
}

/** The same number, 0 to 1, for the same point of the grid. */
function randomAt(column: number, row: number) {
    let hash = Math.imul(column, 374761393) + Math.imul(row, 668265263);
    hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
    return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}
