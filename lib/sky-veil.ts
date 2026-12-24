export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/** Where the sky fades out: there is nothing of it in the boxes, and all of it from `distance` pixels on. */
export interface Veil {
    boxes: readonly Box[];
    distance: number;
}

/** How much of the sky is left at a point: 0 to 1. */
export function skyLeftAt({ boxes, distance }: Veil, x: number, y: number) {
    const clearance = Math.min(...boxes.map((box) => (
        Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom))
    )));
    return rise(0, distance, clearance);
}

/** From 0 at `from` to 1 at `to`, with a soft start and a soft end. */
export function rise(from: number, to: number, value: number) {
    const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
    return t * t * (3 - 2 * t);
}
