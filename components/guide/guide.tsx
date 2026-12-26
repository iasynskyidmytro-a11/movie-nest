import "@/styles/guide.css";
import { Features } from "@/components/guide/features";
import { GettingStarted } from "@/components/guide/getting-started";
import { GuideFrame } from "@/components/guide/guide-frame";
import { Reference } from "@/components/guide/reference";

/** The User Guide: docs/project-context/FEATURES.md, "The User Guide". */
export function Guide() {
    return (
        <GuideFrame>
            <h1 className="sr-only">Guide</h1>
            <div className="text-[0.9375rem] leading-[1.7] text-gray-700 [@media(max-height:1080px)]:text-[1.0625rem] dark:text-zinc-300">
                <GettingStarted />
                <Features />
                <Reference />
            </div>
        </GuideFrame>
    );
}
