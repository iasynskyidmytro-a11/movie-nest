import type { ReactNode } from "react";
import { vi } from "vitest";
import { AnimationProvider } from "@/contexts/animation-context";
import { LANDING_IMAGE_NAMES } from "@/lib/landing-images";

/** LANDING_IMAGES with a made-up file for every image. */
export const ALL_IMAGES = LANDING_IMAGE_NAMES.map((name, i) => `${name} file${i}.jpg`).join("\n");

/** The home page or the sign-in page in its layout, as the server puts them together with this LANDING_IMAGES. */
export async function entryPage(path: "/" | "/login", images: string): Promise<ReactNode> {
    // The variable is read when the modules are loaded.
    vi.resetModules();
    vi.doMock("@/lib/env", () => ({ LANDING_IMAGES: images }));
    const { default: Layout } = await import("@/app/(public)/(entry)/layout");
    const [{ default: Page }, { default: Below }] = path === "/"
        ? await Promise.all([import("@/app/(public)/(entry)/page"), import("@/app/(public)/(entry)/@below/page")])
        : await Promise.all([import("@/app/(public)/(entry)/login/page"), import("@/app/(public)/(entry)/@below/login/page")]);
    return <AnimationProvider><Layout below={<Below />}><Page /></Layout></AnimationProvider>;
}

/** The images of TMDB in it. */
export const postersIn = (element: Element) =>
    [...element.querySelectorAll("img")].map((image) => image.src).filter((src) => src.startsWith("https://image.tmdb.org/"));
