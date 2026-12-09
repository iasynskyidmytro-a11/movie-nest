"use client";

import { useTheme } from "next-themes";
import { Sun, Moon } from "lucide-react";
import { useEffect, useState } from "react";
import { VhsOverlay } from "@/components/vhs-overlay";
import { useAnimation } from "@/contexts/animation-context";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const { animationsEnabled } = useAnimation();
  const [mounted, setMounted] = useState(false);
  const [isTransitioning, setIsTransitioning] = useState(false);

  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  const handleToggle = () => {
    if (isTransitioning) return;
    if (animationsEnabled) {
      setIsTransitioning(true);
    } else {
      setTheme(theme === "dark" ? "light" : "dark");
    }
  };

  return (
    <>
      <TooltipProvider delayDuration={800}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              onClick={handleToggle}
              disabled={isTransitioning}
              className="p-2 rounded-md text-black hover:text-indigo-700 hover:bg-transparent hover:scale-110 dark:text-zinc-400 dark:hover:text-amber-400 transition-all"
              aria-label="Toggle theme"
            >
              {theme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {theme === "dark" ? "Switch to light" : "Switch to dark"}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      {isTransitioning && (
        <VhsOverlay
          onMidpoint={() => setTheme(theme === "dark" ? "light" : "dark")}
          onComplete={() => {
            setIsTransitioning(false);
            window.dispatchEvent(new CustomEvent('theme-switched'));
          }}
          duration={900}
        />
      )}
    </>
  );
}
