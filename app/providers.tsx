"use client";

import { ThemeProvider } from "next-themes";
import { SessionProvider } from "next-auth/react";
import { AnimationProvider } from "@/contexts/animation-context";

interface ProvidersProps {
  children: React.ReactNode;
}

export function Providers({ children }: ProvidersProps) {
  return (
      <SessionProvider>
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} disableTransitionOnChange>
          <AnimationProvider>
            {children}
          </AnimationProvider>
        </ThemeProvider>
      </SessionProvider>
  );
}