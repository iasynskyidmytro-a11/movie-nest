"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { Container } from "@/components/ui/container";
import { createNebulaPainter, type Glow, type NebulaColors } from "@/lib/nebula";
import { rise, type Box, type Veil } from "@/lib/sky-veil";
import { createStarField, type Star, type StarColor, type StarField } from "@/lib/star-field";

type Rgb = readonly [red: number, green: number, blue: number];

interface Sky {
    /** What the sky lies on, from its top (0) to its bottom (1). None: the colour of the page. */
    ground?: readonly (readonly [at: number, color: Rgb])[];
    colors: Record<StarColor, Rgb>;
    /** The light around a star: how strong it is, and its colour where the star's own would not show. */
    halo: number;
    whiteHalo: Rgb;
    nebula: NebulaColors;
}

const SKIES: Record<"dark" | "light", Sky> = {
    dark: {
        colors: { white: [255, 255, 255], blue: [135, 180, 255], yellow: [255, 214, 102], red: [255, 118, 92] },
        halo: 0.6,
        whiteHalo: [225, 232, 255],
        nebula: { edge: [72, 98, 220], cloud: [178, 78, 190], heart: [255, 196, 170], opacity: 0.5 },
    },
    // Dusk: white stars do not show on the pale colour of the page.
    light: {
        ground: [[0, [61, 76, 159]], [0.45, [90, 105, 187]], [0.8, [128, 136, 210]], [1, [156, 151, 217]]],
        colors: { white: [255, 255, 255], blue: [186, 212, 255], yellow: [255, 226, 150], red: [255, 176, 160] },
        halo: 0.6,
        whiteHalo: [225, 232, 255],
        nebula: { edge: [126, 156, 255], cloud: [216, 128, 222], heart: [255, 214, 196], opacity: 0.62 },
    },
};

function rgba([red, green, blue]: Rgb, opacity: number) {
    return `rgba(${red},${green},${blue},${Math.min(1, opacity)})`;
}

/** What a page shows of the sky, measured on the page. */
interface View {
    width: number;
    height: number;
    /** How far below the beginning of the pattern of the stars the sky begins. */
    top: number;
    /** What the bright stars leave free. */
    boxes: Box[];
    /** Where the galaxy fades out, and with it the stars under the boxes. */
    veil: Veil;
    /** The height that the galaxy lies across, when it is not that of the sky. The sky is then the upper part of one that is the same whatever its own height. */
    galaxyHeight?: number;
    /** A cloud beside the galaxy (lib/nebula.ts). */
    glow?: Glow;
    /** How many large stars there are (lib/star-field.ts). */
    largeStars?: number;
    /** One pixel of the galaxy is painted for this many of the page, and stretched. */
    nebulaScale: number;
}

/** A canvas of more than 16,777,216 stays empty in Safari on a phone. `galaxyHeight` can be a few percent less than the height of the page. */
const MAX_CANVAS_PIXELS = 16_000_000;
/** Where that is less than the screen has, the canvas gets so many sixty-fourths of its pixels. */
const SHARE_STEPS = 64;

/** Clears the canvas, fits it and lets it be drawn on in CSS pixels. */
function prepare(canvas: HTMLCanvasElement, { width, height, galaxyHeight = height }: View) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const screenRatio = window.devicePixelRatio || 1;
    const share = Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, width * galaxyHeight)) / screenRatio);
    // Whole pixels on the screen for whole pixels of the canvas. The browser rounds the size
    // that it shows, and a stretch by a part of a pixel would depend on the height of the page.
    const shownPixels = share === 1 ? 1 : SHARE_STEPS;
    const canvasPixels = share === 1 ? 1 : Math.max(1, Math.floor(share * SHARE_STEPS));
    const ratio = (screenRatio * canvasPixels) / shownPixels;
    const columns = Math.ceil((width * screenRatio) / shownPixels);
    const rows = Math.ceil((height * screenRatio) / shownPixels);
    if (canvas.width !== columns * canvasPixels || canvas.height !== rows * canvasPixels) {
        canvas.width = columns * canvasPixels;
        canvas.height = rows * canvasPixels;
        canvas.style.width = `${(columns * shownPixels) / screenRatio}px`;
        canvas.style.height = `${(rows * shownPixels) / screenRatio}px`;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return ctx;
}

type PaintNebula = ReturnType<typeof createNebulaPainter>;

function createNebula({ width, height, galaxyHeight = height, veil, glow, nebulaScale }: View, colors: NebulaColors, paintNebula: PaintNebula) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(width / nebulaScale));
    canvas.height = Math.max(1, Math.ceil(height / nebulaScale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;
    const image = ctx.createImageData(canvas.width, canvas.height);
    paintNebula(image.data, canvas.width, nebulaScale, { left: 0, width, height: galaxyHeight, veil, glow }, colors);
    ctx.putImageData(image, 0, 0);
    return canvas;
}

const GROUND_FADE_STEPS = 64;

/** Fills the canvas, which has to be empty, with the ground. It fades out where the galaxy does. */
function drawGround(ctx: CanvasRenderingContext2D, { width, height, veil }: View, ground: NonNullable<Sky["ground"]>) {
    const colors = ctx.createLinearGradient(0, 0, 0, height);
    for (const [at, color] of ground) colors.addColorStop(at, rgba(color, 1));
    ctx.fillStyle = colors;
    ctx.fillRect(0, 0, width, height);

    const fade = ctx.createLinearGradient(0, 0, width, 0);
    for (let step = 0; step <= GROUND_FADE_STEPS; step++) {
        const at = step / GROUND_FADE_STEPS;
        const clearance = Math.min(...veil.boxes.map((box) => Math.max(box.left - at * width, 0, at * width - box.right)));
        fade.addColorStop(at, rgba([0, 0, 0], rise(0, veil.distance, clearance)));
    }
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = "source-over";
}

/** A star under a text is dimmed: a letter over a bright one could not be read. */
const COVERED_OPACITY = 0.4;

function drawSky(canvas: HTMLCanvasElement, field: StarField, view: View, sky: Sky, paintNebula: PaintNebula) {
    const ctx = prepare(canvas, view);
    if (!ctx) return;
    if (sky.ground) drawGround(ctx, view, sky.ground);
    const nebula = createNebula(view, sky.nebula, paintNebula);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(nebula, 0, 0, nebula.width * view.nebulaScale, nebula.height * view.nebulaScale);
    for (const star of field.faintStars) {
        ctx.fillStyle = rgba(sky.colors[star.color], star.opacity);
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
        ctx.fill();
    }
    for (const star of field.smallStars) drawStar(ctx, star, sizeOf(star), sky);
    for (const star of field.largeStars) drawLargeStar(ctx, star, sky);
    ctx.globalAlpha = COVERED_OPACITY;
    for (const star of field.coveredStars) drawStar(ctx, star, sizeOf(star), sky);
    ctx.globalAlpha = 1;
}

/** The largest of the small stars is then 1.8 times the smallest: the sky must not draw the eye from what lies on it. */
const STAR_SPREAD = 0.4;

/** A share of the size of a large star. The stars of the tile have a radius of 1 to 3. */
const sizeOf = ({ radius }: Star) => (1 + (radius - 1) * STAR_SPREAD) / 3;

function drawStar(ctx: CanvasRenderingContext2D, { x, y, color }: Star, size: number, sky: Sky) {
    const haloColor = color === "white" ? sky.whiteHalo : sky.colors[color];
    const haloRadius = 3 + size * size * 11;
    const halo = ctx.createRadialGradient(x, y, 0, x, y, haloRadius);
    halo.addColorStop(0, rgba(haloColor, sky.halo * (0.5 + size * 0.5)));
    halo.addColorStop(0.25, rgba(haloColor, sky.halo * 0.35));
    halo.addColorStop(1, rgba(haloColor, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, haloRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = rgba(sky.colors[color], 0.6 + size * 0.4);
    ctx.beginPath();
    ctx.arc(x, y, 0.5 + size * 1.1, 0, Math.PI * 2);
    ctx.fill();
}

/** With rays, in the colour that the star has left on the canvas. */
function drawLargeStar(ctx: CanvasRenderingContext2D, star: Star, sky: Sky) {
    drawStar(ctx, star, 1, sky);
    ctx.beginPath();
    for (let corner = 0; corner < 8; corner++) {
        const angle = (corner * Math.PI) / 4;
        const reach = corner % 2 ? 1.1 : corner % 4 ? 13 : 9.4;
        ctx.lineTo(star.x + Math.cos(angle) * reach, star.y + Math.sin(angle) * reach);
    }
    ctx.fill();
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether the picture of one view can stay for the next one. */
function isShownBy(drawn: View, next: View) {
    if (drawn.width !== next.width || drawn.galaxyHeight !== next.galaxyHeight) return false;
    if (drawn.height === next.height) return isSame(drawn.boxes, next.boxes);
    // The upper part of it: the page hides the rest.
    return next.galaxyHeight !== undefined && drawn.height > next.height && isSame(drawn.boxes.slice(0, next.boxes.length), next.boxes);
}

/**
 * Draws the sky into the canvas of the returned ref, a still picture: again only when
 * what the page shows of it has changed, or its colours. `look` and `sky` have to be
 * the same objects in every render.
 */
function useSky(look: (root: HTMLElement) => View, sky: Sky) {
    const rootRef = useRef<HTMLDivElement>(null);
    // Outlives a change of the theme, which needs new colours only.
    const drawnRef = useRef<{ view: View; field: StarField } | null>(null);
    const [paintNebula] = useState(createNebulaPainter);

    useEffect(() => {
        const root = rootRef.current;
        const canvas = root?.querySelector("canvas");
        if (!root || !canvas) return;

        const draw = (view: View) => {
            if (!drawnRef.current || !isShownBy(drawnRef.current.view, view)) drawnRef.current = { view, field: createStarField(view) };
            drawSky(canvas, drawnRef.current.field, drawnRef.current.view, sky, paintNebula);
        };
        draw(look(root));

        // Calls back once at the start, when nothing has changed yet, and before the browser
        // shows the page in its new size.
        const observer = new ResizeObserver(() => {
            const next = look(root);
            if (!drawnRef.current || !isShownBy(drawnRef.current.view, next)) draw(next);
        });
        observer.observe(root);
        return () => observer.disconnect();
    }, [look, paintNebula, sky]);

    return rootRef;
}

/** The space the stars leave before the panels. */
const SIDE_GAP = 10;
/** A narrower side holds too few stars to look like a sky. */
const MIN_SIDE = 60;
/** How deep the sky goes under the panels before it is gone, as a share of their width. */
const SKY_DEPTH = 0.32;
/** It begins to fade this far before the panels: their texts need a darker ground than the sides. */
const FADE_LEAD = 140;
/** One large star for this many square pixels of the whole window: about as many as `/login` has in the same one. */
const LARGE_STAR_AREA = 135_000;

function lookAtSides(root: HTMLElement): View {
    const { left, top, width, height } = root.getBoundingClientRect();
    const content = root.querySelector("[data-sky-content]")?.getBoundingClientRect().left ?? left;
    const paneWidth = Math.max(0, content - left);
    const side = paneWidth - SIDE_GAP;
    const depth = (width - 2 * paneWidth) * SKY_DEPTH;
    // From this distance to the edges of the window on, over the whole height.
    const middle = (distance: number): Box => ({
        left: side < MIN_SIDE ? -Infinity : distance,
        right: side < MIN_SIDE ? Infinity : width - distance,
        top: -Infinity,
        bottom: Infinity,
    });
    return {
        width,
        height,
        top,
        boxes: [middle(side)],
        veil: { boxes: [middle(paneWidth + depth)], distance: depth + FADE_LEAD },
        largeStars: Math.round((width * height) / LARGE_STAR_AREA),
        nebulaScale: 4,
    };
}

/**
 * The background after sign-in: the sky on both sides of the panels, fading out
 * under them.
 *
 * It has to stay a still picture: the panels blur what is behind them, and the browser
 * would blur it again in every frame.
 */
export function SideSky() {
    const { resolvedTheme } = useTheme();
    const rootRef = useSky(lookAtSides, resolvedTheme === "light" ? SKIES.light : SKIES.dark);
    return (
        <div ref={rootRef} aria-hidden="true" className="absolute inset-0 overflow-hidden pointer-events-none">
            {/* Shows where the panels of a page begin: the same container, the same padding. */}
            <Container className="px-4 sm:px-6 lg:px-8">
                <div data-sky-content />
            </Container>
            <canvas className="absolute left-0 top-0" />
        </div>
    );
}

/** The space the stars leave around the content of a page. */
const CONTENT_GAP = 40;
/** The light of a star that lies below the end of the page, and the row of the galaxy there, reach into it. */
const BELOW_PAGE = 20;

/**
 * The width is that of the children: an element can be wider than what it shows. The height
 * is its own: the children are moved down until they are scrolled to (.landing-rise in
 * styles/landing.css), and the sky would be drawn again for that.
 */
function boxAround(element: Element, root: DOMRect): Box {
    const { top, bottom } = element.getBoundingClientRect();
    const parts = (element.children.length ? [...element.children] : [element]).map((part) => part.getBoundingClientRect());
    return {
        left: Math.min(...parts.map((part) => part.left)) - root.left - CONTENT_GAP,
        top: top - root.top - CONTENT_GAP,
        right: Math.max(...parts.map((part) => part.right)) - root.left + CONTENT_GAP,
        bottom: bottom - root.top + CONTENT_GAP,
    };
}

/**
 * The sky of the home page, on the sign-in page as well, which shows its upper part. So the
 * first screen goes by the marks of `PageSky` and by nothing that is on one of the pages only.
 */
function lookAtPage(root: HTMLElement): View {
    const place = root.getBoundingClientRect();
    const marks = [...root.querySelectorAll("[data-sky-mark]")].map((mark) => boxAround(mark, place));
    const [text, cards] = marks;
    const top = cards?.top ?? 0;
    const below = [...(root.parentElement?.querySelectorAll("[data-sky-clear]") ?? [])].map((content) => boxAround(content, place));
    const boxes = [...marks, ...below.map((box) => ({ ...box, top: Math.max(box.top, top) }))];
    return {
        width: place.width,
        height: Math.ceil(place.height) + BELOW_PAGE,
        top: 0,
        boxes,
        veil: { boxes, distance: 160 },
        galaxyHeight: root.querySelector("[data-sky-page]")?.getBoundingClientRect().height,
        glow: text && glowBehind(text, top, place.width),
        nebulaScale: 6,
    };
}

/** On the left, where the galaxy does not reach: around the text, down to the end of the first screen. */
function glowBehind(text: Box, end: number, width: number): Glow {
    const y = (text.top + text.bottom) / 2;
    return { x: width * 0.15, y, radiusX: Math.max(200, width * 0.27), radiusY: end - y };
}

/**
 * The background of the home page and of the sign-in page: the sky behind the whole page,
 * which scrolls with it. It is one picture that stays on the way between them. The stars go
 * around the marks, empty boxes where the home page has its text and its cards
 * (styles/landing.css), and around every element marked with `data-sky-clear`, which has to
 * lie below the first screen. Its parent has to be a stacking context, or the sky lies
 * behind the colour of the page.
 */
export function PageSky() {
    const rootRef = useSky(lookAtPage, SKIES.dark);
    return (
        <div ref={rootRef} aria-hidden="true" className="landing-sky absolute inset-0 -z-10 overflow-hidden pointer-events-none">
            <div data-sky-page className="landing-sky-page">
                <Container className="px-4 sm:px-6 lg:px-8">
                    <div data-sky-mark className="landing-sky-text" />
                    <div data-sky-mark className="landing-sky-cards" />
                </Container>
            </div>
            <canvas className="absolute left-0 top-0" />
        </div>
    );
}

/** What the header hides of the pattern on other pages. Without one the edge of the window would cut a large star. */
const UNDER_HEADER = 56;

function lookAtScreen(root: HTMLElement): View {
    const place = root.getBoundingClientRect();
    const boxes = [...(root.parentElement?.querySelectorAll("[data-sky-clear]") ?? [])].map((content) => boxAround(content, place));
    return {
        width: place.width,
        height: place.height,
        top: UNDER_HEADER,
        boxes,
        // In a wide window a short way out would show as the edge of a black box.
        veil: { boxes, distance: Math.max(160, place.width * 0.15) },
        largeStars: Math.round((place.width * place.height) / LARGE_STAR_AREA),
        nebulaScale: 4,
    };
}

/**
 * The background of the other pages before sign-in: the sky over the whole window, which
 * does not scroll. It goes around the elements marked with `data-sky-clear`. They are
 * measured when the page opens, so their size has to be there from the start. A page
 * without marks gives its text a ground of its own (components/sky-sheet.tsx). The parent
 * has to be a stacking context, as that of `PageSky`.
 */
export function ScreenSky({ alwaysDark = false }: { alwaysDark?: boolean }) {
    const { forcedTheme, resolvedTheme } = useTheme();
    const isLight = !alwaysDark && (forcedTheme ?? resolvedTheme) === "light";
    const rootRef = useSky(lookAtScreen, isLight ? SKIES.light : SKIES.dark);
    return (
        <div ref={rootRef} aria-hidden="true" className="absolute inset-0 -z-10 overflow-hidden pointer-events-none">
            <canvas className="absolute left-0 top-0" />
        </div>
    );
}
