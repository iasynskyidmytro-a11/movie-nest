"use client";

import { useSyncExternalStore, type ReactNode } from "react";

const subscribe = (onLoad: () => void) => {
    window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
};

/**
 * What lies below the first screen. Until the page has loaded, its pictures are fetched
 * only when they come near (styles/landing.css): on a slow line they kept the wall and
 * the scripts waiting. After that they come by themselves, or a visitor on such a line
 * would scroll to empty frames.
 */
export function LowerPart({ children }: { children: ReactNode }) {
    const loaded = useSyncExternalStore(subscribe, () => document.readyState === "complete", () => false);
    return <div className={loaded ? undefined : "landing-waits"}>{children}</div>;
}
