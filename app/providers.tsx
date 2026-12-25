"use client";

import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import { ThemeProvider, useTheme } from "next-themes";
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
 * next-themes applies the theme of a page in an effect, after the first frame of a page
 * that was reached by a link: on the way to a page that is always dark, and back from it,
 * that frame would still have the other theme. This component stands before the pages,
 * because the router measures a new page in a layout effect of its own, and whatever has
 * been measured in the other colours starts to fade from them.
 *
 * A theme that the user chooses is left to next-themes, which holds the CSS transitions
 * back while it changes.
 */
function ThemeOfPageAtOnce() {
  const { theme, forcedTheme } = useTheme();
  const apply = useEffectEvent(() => {
    const next = forcedTheme ?? theme;
    if (next !== "light" && next !== "dark") return;
    const html = document.documentElement;
    html.classList.remove("light", "dark");
    html.classList.add(next);
    html.style.colorScheme = next;
  });
  useLayoutEffect(() => { apply(); }, [forcedTheme]);
  return null;
}

/**
 * When the theme changes, next-themes switches the CSS transitions off and gives them
 * back after a millisecond. If the browser has not computed the new styles by then,
 * every element of the page starts to fade at once, and the change stutters. So they
 * are computed in between: the microtask comes after the effect of next-themes, which
 * runs after this one, and before any timer.
 */
function StylesBeforeTransitions() {
  const { theme, forcedTheme } = useTheme();
  useEffect(() => {
    const next = forcedTheme ?? theme;
    // Nothing is going to change: the first load, or a theme that is there already.
    if (!next || document.documentElement.classList.contains(next)) return;
    queueMicrotask(() => document.body.getBoundingClientRect());
  }, [theme, forcedTheme]);
  return null;
}

export function Providers({ children }: ProvidersProps) {
  const forcedTheme = isAlwaysDark(usePathname()) ? "dark" : undefined;

  return (
      <SessionProvider>
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} forcedTheme={forcedTheme} disableTransitionOnChange>
          <ThemeOfPageAtOnce />
          <StylesBeforeTransitions />
          <AnimationProvider>
            {children}
          </AnimationProvider>
        </ThemeProvider>
      </SessionProvider>
  );
}