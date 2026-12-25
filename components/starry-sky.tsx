"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { Container } from "@/components/ui/container";
import { useAnimation } from "@/contexts/animation-context";
import { createNebulaPainter, type NebulaColors } from "@/lib/nebula";
import type { Box, Veil } from "@/lib/sky-veil";
import {
    createStarField, isNearStar, moveBoxes, moveStars, stopStars,
    type Point, type Star, type StarColor, type StarField,
} from "@/lib/star-field";

type Rgb = readonly [red: number, green: number, blue: number];

interface Sky {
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
    light: {
        colors: { white: [255, 255, 255], blue: [37, 99, 235], yellow: [217, 119, 6], red: [220, 38, 38] },
        halo: 0.35,
        whiteHalo: [79, 70, 229],
        nebula: { edge: [104, 124, 246], cloud: [205, 110, 226], heart: [255, 180, 150], opacity: 0.45 },
    },
};

function rgba([red, green, blue]: Rgb, opacity: number) {
    return `rgba(${red},${green},${blue},${Math.min(1, opacity)})`;
}

/** A canvas and the part of the sky that it shows. */
interface Pane {
    canvas: HTMLCanvasElement;
    left: number;
    width: number;
}

/** What a page shows of the sky, measured on the page. */
interface View {
    width: number;
    height: number;
    /** How far below the beginning of the pattern of the stars the sky begins. */
    top: number;
    /** What the moving stars go around. */
    boxes: Box[];
    /** Where the galaxy fades out, and with it the stars that do not move. */
    veil: Veil;
    /** What never moves: the galaxy, the faint stars and the stars under the boxes. */
    back: Pane[];
    /** The stars that the mouse moves. */
    front: Pane[];
    /** One pixel of the galaxy is painted for this many of the page, and stretched. */
    nebulaScale: number;
    /** Elements whose size changes the view. */
    watched: Element[];
}

/** A larger canvas stays empty in Safari on a phone. */
const MAX_CANVAS_PIXELS = 16_000_000;

/** Clears a canvas of the pane, fits it and lets it be drawn on in the pixels of the field. */
function prepare({ canvas, left, width }: Pane, height: number) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, width * height)));
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
    }
    ctx.setTransform(ratio, 0, 0, ratio, -left * ratio, 0);
    ctx.clearRect(left, 0, width, height);
    return ctx;
}

type PaintNebula = ReturnType<typeof createNebulaPainter>;

function createNebula(pane: Pane, view: View, colors: NebulaColors, paintNebula: PaintNebula) {
    const { width, height, veil, nebulaScale } = view;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(pane.width / nebulaScale));
    canvas.height = Math.max(1, Math.ceil(height / nebulaScale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;
    const image = ctx.createImageData(canvas.width, canvas.height);
    paintNebula(image.data, canvas.width, nebulaScale, { left: pane.left, width, height, veil }, colors);
    ctx.putImageData(image, 0, 0);
    return canvas;
}

/** A star under a text is dimmed: a letter over a bright one could not be read. */
const COVERED_OPACITY = 0.4;

function drawBack(field: StarField, pane: Pane, view: View, sky: Sky, paintNebula: PaintNebula) {
    const ctx = prepare(pane, field.height);
    if (!ctx) return;
    const nebula = createNebula(pane, view, sky.nebula, paintNebula);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(nebula, pane.left, 0, nebula.width * view.nebulaScale, nebula.height * view.nebulaScale);
    for (const star of field.faintStars) {
        ctx.fillStyle = rgba(sky.colors[star.color], star.opacity);
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.globalAlpha = COVERED_OPACITY;
    for (const star of field.coveredStars) drawStar(ctx, star, sky);
    ctx.globalAlpha = 1;
}

function drawStars(field: StarField, pane: Pane, sky: Sky) {
    const ctx = prepare(pane, field.height);
    if (!ctx) return;
    for (const star of field.stars) {
        if (star.x >= pane.left && star.x <= pane.left + pane.width) drawStar(ctx, star, sky);
    }
}

function drawStar(ctx: CanvasRenderingContext2D, { x, y, radius, color, glow }: Star, sky: Sky) {
    const size = radius / 3;
    const haloColor = color === "white" ? sky.whiteHalo : sky.colors[color];
    const haloRadius = (3 + size * size * 11) * (1 + glow * 0.6);
    const halo = ctx.createRadialGradient(x, y, 0, x, y, haloRadius);
    halo.addColorStop(0, rgba(haloColor, sky.halo * (0.5 + size * 0.5) * (1 + glow * 0.6)));
    halo.addColorStop(0.25, rgba(haloColor, sky.halo * 0.35 * (1 + glow)));
    halo.addColorStop(1, rgba(haloColor, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, haloRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = rgba(sky.colors[color], 0.6 + size * 0.4 + glow * 0.3);
    ctx.beginPath();
    ctx.arc(x, y, 0.5 + size * 1.1, 0, Math.PI * 2);
    ctx.fill();
    // Only the larger stars have rays.
    if (size <= 0.62) return;
    const ray = (5 + size * 8) * (1 + glow * 0.5);
    const waist = 0.55 + size * 0.55;
    ctx.beginPath();
    for (let corner = 0; corner < 8; corner++) {
        const angle = (corner * Math.PI) / 4;
        const reach = corner % 2 ? waist : corner % 4 ? ray : ray * 0.72;
        ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
    }
    ctx.fill();
}

/**
 * Draws the sky into the element of the returned ref, and lets a passing mouse move
 * its bright stars (lib/star-field.ts). With the animations switched off it is a
 * still picture. `look` and `sky` have to be the same objects in every render.
 */
function useSky(look: (root: HTMLElement) => View, sky: Sky) {
    const rootRef = useRef<HTMLDivElement>(null);
    const fieldRef = useRef<StarField | null>(null);
    const [paintNebula] = useState(createNebulaPainter);
    const { animationsEnabled } = useAnimation();

    useEffect(() => {
        const root = rootRef.current;
        if (!root) return;

        let view = look(root);
        const fitField = () => {
            const field = fieldRef.current;
            if (!field || field.width !== view.width || field.height !== view.height) {
                return createStarField(view.width, view.height, view.top, view.boxes, view.veil);
            }
            if (JSON.stringify(field.boxes) !== JSON.stringify(view.boxes)) moveBoxes(field, view.boxes, view.veil);
            return field;
        };
        let field = fitField();
        fieldRef.current = field;
        const drawAllBack = () => view.back.forEach((pane) => drawBack(field, pane, view, sky, paintNebula));
        const draw = () => view.front.forEach((pane) => drawStars(field, pane, sky));
        drawAllBack();

        // Calls back once at the start, and that draws the first stars.
        const observer = new ResizeObserver(() => {
            view = look(root);
            const { width, height, boxes } = field;
            field = fitField();
            fieldRef.current = field;
            if (field.width !== width || field.height !== height || field.boxes !== boxes) drawAllBack();
            draw();
        });
        for (const element of view.watched) observer.observe(element);

        if (!animationsEnabled || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            stopStars(field);
            return () => observer.disconnect();
        }

        let mouse: Point | null = null;
        let travel = 0;
        let frame = 0;
        let previousTime = 0;

        const animate = (now: number) => {
            // A tab that was hidden for a while must not make the stars jump.
            const time = previousTime ? Math.min(3, (now - previousTime) / (1000 / 60)) : 1;
            const pushed = travel;
            travel = 0;
            previousTime = now;
            const moving = moveStars(field, mouse, pushed, time);
            draw();
            if (moving || pushed > 0) {
                frame = requestAnimationFrame(animate);
            } else {
                frame = 0;
                previousTime = 0;
            }
        };
        const wake = () => {
            if (!frame) frame = requestAnimationFrame(animate);
        };

        const onPointerMove = (event: PointerEvent) => {
            if (event.pointerType === "touch") return;
            const box = root.getBoundingClientRect();
            const next = { x: event.clientX - box.left, y: event.clientY - box.top };
            if (mouse && isNearStar(field, next)) {
                travel += Math.hypot(next.x - mouse.x, next.y - mouse.y);
                wake();
            }
            mouse = next;
        };
        const onPointerLeave = () => { mouse = null; };

        // Stars that were moving when the theme changed go on from there.
        wake();
        window.addEventListener("pointermove", onPointerMove);
        document.documentElement.addEventListener("pointerleave", onPointerLeave);
        return () => {
            observer.disconnect();
            cancelAnimationFrame(frame);
            window.removeEventListener("pointermove", onPointerMove);
            document.documentElement.removeEventListener("pointerleave", onPointerLeave);
        };
    }, [animationsEnabled, look, paintNebula, sky]);

    return rootRef;
}

function findPanes(root: HTMLElement, layer: "back" | "front", places: { left: number; width: number }[]): Pane[] {
    return [...root.querySelectorAll<HTMLCanvasElement>(`canvas[data-layer="${layer}"]`)].flatMap((canvas, index) => {
        const place = places[index];
        return place ? [{ canvas, ...place }] : [];
    });
}

/** The space the stars leave before the panels. */
const SIDE_GAP = 10;
/** A narrower side holds too few stars to look like a sky. */
const MIN_SIDE = 60;
/** How deep the sky goes under the panels before it is gone, as a share of their width. */
const SKY_DEPTH = 0.32;
/** It begins to fade this far before the panels: their texts need a darker ground than the sides. */
const FADE_LEAD = 140;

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
        back: findPanes(root, "back", [{ left: 0, width }]),
        front: findPanes(root, "front", [
            { left: 0, width: paneWidth },
            { left: width - paneWidth, width: paneWidth },
        ]),
        veil: { boxes: [middle(paneWidth + depth)], distance: depth + FADE_LEAD },
        nebulaScale: 4,
        watched: [root],
    };
}

/**
 * The background after sign-in: the sky on both sides of the panels, fading out
 * under them.
 *
 * Each side has its own canvas for the stars that move, and none goes under the
 * panels: they blur what is behind them, and the browser would blur it again in
 * every frame.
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
            <canvas data-layer="back" className="absolute left-0 top-0" />
            <canvas data-layer="front" className="absolute left-0 top-0" />
            <canvas data-layer="front" className="absolute right-0 top-0" />
        </div>
    );
}

/** The space the stars leave around the content of a page. */
const CONTENT_GAP = 40;

function lookAtPage(root: HTMLElement): View {
    const { left, top, width, height } = root.getBoundingClientRect();
    const contents = [...(root.parentElement?.querySelectorAll("[data-sky-clear]") ?? [])];
    const boxes = contents.map((content) => {
        // The children, not the element: it can be wider than what it shows.
        const parts = [...content.children].map((child) => child.getBoundingClientRect());
        return {
            left: Math.min(...parts.map((part) => part.left)) - left - CONTENT_GAP,
            top: Math.min(...parts.map((part) => part.top)) - top - CONTENT_GAP,
            right: Math.max(...parts.map((part) => part.right)) - left + CONTENT_GAP,
            bottom: Math.max(...parts.map((part) => part.bottom)) - top + CONTENT_GAP,
        };
    });
    return {
        width,
        height,
        top: 0,
        boxes,
        back: findPanes(root, "back", [{ left: 0, width }]),
        front: findPanes(root, "front", [{ left: 0, width }]),
        veil: { boxes, distance: 160 },
        nebulaScale: 6,
        watched: [root, ...contents],
    };
}

/**
 * The background of the pages before sign-in: the sky behind the whole page, which
 * scrolls with it. The stars go around every element marked with `data-sky-clear`.
 * Its parent has to be a stacking context, or the sky lies behind the colour of the
 * page.
 */
export function PageSky() {
    const rootRef = useSky(lookAtPage, SKIES.dark);
    return (
        <div ref={rootRef} aria-hidden="true" className="absolute inset-0 -z-10 overflow-hidden pointer-events-none">
            <canvas data-layer="back" className="absolute left-0 top-0" />
            <canvas data-layer="front" className="absolute left-0 top-0" />
        </div>
    );
}
