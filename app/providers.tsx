"use client";

import { useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import { ThemeProvider } from "next-themes";
import { SessionProvider } from "next-auth/react";
import { AnimationProvider } from "@/contexts/animation-context";

interface ProvidersProps {
  children: React.ReactNode;
}

// The home page and the sign-in pages are drawn for the dark theme alone.
function isAlwaysDark(pathname: string): boolean {
  return pathname === "/" || pathname === "/login" || pathname.startsWith("/login/");
}

/**
 * next-themes applies a forced theme in an effect, after the first frame of a page
 * that was reached by a link: that frame would still be light. This component stands
 * before the pages, because the router measures a new page in a layout effect of its
 * own, and whatever has been measured in light colours starts to fade from them.
 */
function ForcedThemeAtOnce({ theme }: { theme: "dark" | undefined }) {
  useLayoutEffect(() => {
    if (!theme) return;
    const html = document.documentElement;
    html.classList.replace("light", theme);
    html.style.colorScheme = theme;
  }, [theme]);
  return null;
}

export function Providers({ children }: ProvidersProps) {
  const forcedTheme = isAlwaysDark(usePathname()) ? "dark" : undefined;

  return (
      <SessionProvider>
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} forcedTheme={forcedTheme} disableTransitionOnChange>
          <ForcedThemeAtOnce theme={forcedTheme} />
          <AnimationProvider>
            {children}
          </AnimationProvider>
        </ThemeProvider>
      </SessionProvider>
  );
}