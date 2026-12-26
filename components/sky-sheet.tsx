import { ReactNode } from "react";
import { ScreenSky } from "@/components/starry-sky";
import { Container } from "@/components/ui/container";
import "@/styles/sky-sheet.css";

/**
 * A page of text before sign-in. The sky stays where it is and the page scrolls over it, on
 * a translucent ground as wide as its container: no text can be read on the bare sky.
 */
export function SkySheet({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <div className="relative isolate h-full bg-indigo-100 dark:bg-black">
            <ScreenSky />
            <div className="sky-sheet flex flex-col h-full overflow-y-auto">
                <Container className={className}>{children}</Container>
            </div>
        </div>
    );
}
