"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Film, Menu, X, LogOut, Settings } from "lucide-react";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { AnimationToggle } from "@/components/ui/animation-toggle";
import { useAnimation } from "@/contexts/animation-context";
import { Container } from "@/components/ui/container";
import { Glitch } from "@/components/ui/glitch";
import { useSession } from "next-auth/react";
import { logOut } from "@/lib/log-out";
import { toast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const routes: { label: string; path: string }[] = [
  { label: "Nest", path: "/nest" },
  { label: "Planned", path: "/wishlist" },
  { label: "Top", path: "/top-movies" },
  { label: "Franchises", path: "/franchises" },
  { label: "Search", path: "/discover" },
  { label: "People", path: "/people" },
  { label: "Guide", path: "/guide" },
];

// Exact match or a nested path. The trailing slash keeps a route from
// matching an unrelated one that only shares its prefix.
function isActiveRoute(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}

export function Header() {
  const pathname = usePathname();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const logOutInFlight = useRef(false);
  const { data: session } = useSession();
  const { animationsEnabled } = useAnimation();
  const { setTheme } = useTheme();

  useEffect(() => {
    if (isMenuOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = 'unset';
    }
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [isMenuOpen]);

  // The session is ended on the server first; the cookie is cleared only
  // after that (lib/log-out.ts). When the server step gets a 503 or no
  // answer, whether the session has ended is NOT known: the database may
  // still carry the request out after the time limit. So the message
  // claims neither outcome and offers the same action again. A repeat ends
  // a session that is still there, and for one that has ended meanwhile
  // the server answers "it is over" and the cookie is cleared as usual.
  const handleLogout = async () => {
    // A ref, not the state: the "Try again" button in the message below
    // keeps the handler of the render it was created in, and that render's
    // state would always say "not signing out".
    if (logOutInFlight.current) return;
    logOutInFlight.current = true;
    setIsLoggingOut(true);
    const result = await logOut("/", () => setTheme("dark"));
    if (result.ok) return;

    logOutInFlight.current = false;
    setIsLoggingOut(false);
    toast({
      variant: "destructive",
      // Long enough to read it and to press "Try again".
      duration: 15000,
      title: "Sign-out not confirmed",
      description: "We couldn't confirm the sign-out. Please check your session and try again.",
      action: (
        <ToastAction altText="Try again" onClick={() => void handleLogout()}>
          Try again
        </ToastAction>
      ),
    });
  };

  const getDisplayName = () => {
    if (session?.user?.nickname) return session.user.nickname;
    if (session?.user?.name) return session.user.name;
    if (!session?.user?.email) return '';
    return session.user.email.split('@')[0];
  };

  const truncateText = (text: string, maxLength: number) => {
    if (!text) return '';
    if (text.length <= maxLength) return text;
    return `${text.substring(0, maxLength)}...`;
  };

  const truncatedName = truncateText(getDisplayName(), 30);

  return (
    <header className="w-full bg-indigo-200 dark:bg-[#121212] border-b border-indigo-400 dark:border-white/30 relative z-50">
      <Container className="h-16 flex items-center px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center gap-16">
            <Link href="/" className="flex items-center gap-2 shrink-0">
              <Film className="h-6 w-6 text-indigo-700 dark:text-yellow-300" />
              <Glitch fontSize={35} animated={animationsEnabled}>MOVIE NEST</Glitch>
            </Link>

            <nav className="hidden lg:flex items-center gap-1">
              {routes.map((route) => (
                  <Link
                      key={route.path}
                      href={route.path}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all duration-200 ${
                          isActiveRoute(pathname, route.path)
                              ? 'bg-indigo-700 text-white dark:bg-amber-400 dark:text-black'
                              : 'text-black dark:text-zinc-300 hover:bg-indigo-100 dark:hover:bg-zinc-800 hover:text-indigo-700 dark:hover:text-amber-400'
                      }`}
                  >
                    {route.label}
                  </Link>
              ))}
            </nav>
          </div>

          <div className="hidden lg:flex items-center gap-2">
            <AnimationToggle />
            <ThemeToggle />
            {session?.user && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" className="text-black dark:text-zinc-400 hover:text-indigo-700 hover:bg-transparent hover:scale-105 dark:hover:text-amber-400 dark:hover:bg-transparent transition-colors max-w-[18.75rem] truncate">
                    {truncatedName}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 bg-white dark:bg-zinc-900 border-gray-200 dark:border-zinc-800">
                  <DropdownMenuItem asChild className="text-zinc-600 dark:text-zinc-400 hover:text-indigo-700 hover:bg-indigo-50 dark:hover:text-amber-400 dark:hover:bg-zinc-800 cursor-pointer">
                    <Link href="/settings">
                      <Settings className="mr-2 h-4 w-4" />
                      <span>Settings</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => void handleLogout()}
                    disabled={isLoggingOut}
                    className="text-zinc-600 dark:text-zinc-400 hover:text-indigo-700 hover:bg-indigo-50 dark:hover:text-amber-400 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>{isLoggingOut ? "Signing out..." : "Log out"}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          <button
            className="lg:hidden text-black dark:text-white z-50"
            onClick={() => setIsMenuOpen(!isMenuOpen)}
          >
            {isMenuOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
        </div>
      </Container>

      <AnimatePresence>
        {isMenuOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40"
              onClick={() => setIsMenuOpen(false)}
            />
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: "spring", damping: 20 }}
              className="fixed top-0 right-0 h-full w-full sm:w-[25rem] bg-indigo-200 dark:bg-[#121212] z-40 p-6 pt-24"
            >

              <nav className="flex flex-col gap-4">
                {routes.map((route) => (
                  <Link
                    key={route.path}
                    href={route.path}
                    className={`text-lg py-2 transition-colors ${
                      isActiveRoute(pathname, route.path)
                        ? 'text-indigo-700 dark:text-amber-400 font-semibold'
                        : 'text-black dark:text-white hover:text-indigo-700 dark:hover:text-yellow-300'
                    }`}
                    onClick={() => setIsMenuOpen(false)}
                  >
                    {route.label}
                  </Link>
                ))}
                <div className="flex items-center gap-2 py-2">
                  <AnimationToggle />
                  <ThemeToggle />
                </div>
                {session?.user && (
                  <>
                    <Link
                      href="/settings"
                      onClick={() => setIsMenuOpen(false)}
                      className="flex items-center text-gray-800 dark:text-white text-lg py-2 hover:text-indigo-700 dark:hover:text-yellow-300 transition-colors"
                    >
                      <Settings className="mr-2 h-5 w-5" />
                      Settings
                    </Link>
                    <button
                      onClick={() => void handleLogout()}
                      disabled={isLoggingOut}
                      className="flex items-center text-gray-800 dark:text-white text-lg py-2 hover:text-indigo-700 dark:hover:text-yellow-300 transition-colors disabled:opacity-60"
                    >
                      <LogOut className="mr-2 h-5 w-5" />
                      {isLoggingOut ? "Signing out..." : "Log out"}
                    </button>
                  </>
                )}
              </nav>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </header>
  );
}