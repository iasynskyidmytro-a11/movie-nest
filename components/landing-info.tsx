'use client';
import { Glitch } from '@/components/ui/glitch';
import { useAnimation } from '@/contexts/animation-context';

export function LandingInfo() {
    const { animationsEnabled } = useAnimation();
    return (
        <>
            <Glitch fontSize={80} animated={animationsEnabled}>Movie Nest</Glitch>
            <p className="text-white">A real <span className={"text-yellow-300"}>movie collector</span> deserves a real <span className={"text-yellow-300"}>catalogue</span>.</p>
            <p className="text-white"><span className={"text-yellow-300"}>Manage</span> your collection, your way</p>
            <p className="text-white">keep it all in your <span className={"text-yellow-300"}>Nest</span>.</p>
        </>
    );
}