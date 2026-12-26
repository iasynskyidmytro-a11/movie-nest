'use client';

import { Zap, ZapOff } from 'lucide-react';
import { useAnimation } from '@/contexts/animation-context';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export function AnimationToggle() {
  const { animationsEnabled, toggleAnimations } = useAnimation();

  return (
    <TooltipProvider delayDuration={800}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            onClick={toggleAnimations}
            className="p-2 rounded-md text-black hover:text-indigo-700 hover:bg-transparent hover:scale-110 dark:text-zinc-400 dark:hover:text-amber-400 transition-all"
            aria-label="Toggle animations"
            aria-pressed={animationsEnabled}
          >
            {animationsEnabled
              ? <Zap className="h-5 w-5" />
              : <ZapOff className="h-5 w-5" />
            }
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {animationsEnabled ? "Disable animations" : "Enable animations"}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
