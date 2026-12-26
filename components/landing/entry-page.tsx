"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";

/**
 * What the home page and the sign-in page stand in. It stays when the visitor goes from one
 * to the other, so it is put back to its top there, and tells the styles which page it is.
 */
export function EntryPage({ children }: { children: ReactNode }) {
    const scroller = useRef<HTMLDivElement>(null);
    const pathname = usePathname();
    useLayoutEffect(() => { scroller.current?.scrollTo(0, 0); }, [pathname]);
    return (
        // The place of the scroll bar is kept on a page that needs none: the wall would move aside.
        <div ref={scroller} className="flex-1 overflow-y-auto overflow-x-hidden bg-black text-white [scrollbar-gutter:stable] [&_:focus-visible]:outline-white">
            <div className="grain-overlay" aria-hidden="true" />

            {/* All page content, above the background. */}
            <div data-page={pathname === "/login" ? "login" : "home"} className="relative z-10 flex min-h-full flex-col">
                {children}
            </div>
        </div>
    );
}
