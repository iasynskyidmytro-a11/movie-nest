"use client";

import { Glitch } from "@/components/ui/glitch";
import { useAnimation } from "@/contexts/animation-context";

export function HeroTitle() {
    const { animationsEnabled } = useAnimation();
    return (
        <div className="landing-title">
            <Glitch fontSize={72} animated={animationsEnabled}>Movie Nest</Glitch>
        </div>
    );
}
