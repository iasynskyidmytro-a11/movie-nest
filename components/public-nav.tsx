"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Film } from "lucide-react";
import { Glitch } from "@/components/ui/glitch";
import { Container } from "@/components/ui/container";
import { AnimationToggle } from "@/components/ui/animation-toggle";
import { useAnimation } from "@/contexts/animation-context";

export function PublicNav() {
    const isHomePage = usePathname() === "/";
    const { animationsEnabled } = useAnimation();
    return (
        <nav className="sticky top-0 z-50 w-full bg-zinc-950 border-b border-white/30">
            <Container className="h-14 flex items-center justify-between px-4 sm:px-6 lg:px-8">
                <div className="flex items-center gap-6">
                    <Link href="/" className="flex items-center gap-2 shrink-0">
                        <Film className="h-5 w-5 text-indigo-700 dark:text-amber-400" />
                        <Glitch fontSize={22} animated={animationsEnabled}>MOVIE NEST</Glitch>
                    </Link>
                    {!isHomePage && (
                        <Link
                            href="/"
                            className="px-4 py-2 rounded-lg text-sm font-semibold transition-all duration-200 text-black dark:text-zinc-300 hover:bg-indigo-100 dark:hover:bg-zinc-800 hover:text-indigo-700 dark:hover:text-amber-400"
                        >
                            Homepage
                        </Link>
                    )}
                </div>
                <div className="flex items-center gap-4">
                    <AnimationToggle />
                    {isHomePage && (
                        <Link
                            href="/login"
                            className="text-sm bg-indigo-700 text-white font-semibold px-4 py-1.5 rounded-lg hover:bg-indigo-600 dark:bg-amber-400 dark:text-black dark:hover:bg-amber-300 transition-colors"
                        >
                            Sign in
                        </Link>
                    )}
                </div>
            </Container>
        </nav>
    );
}
