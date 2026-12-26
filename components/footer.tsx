import { Container } from "@/components/ui/container";
import Image from "next/image";
import Link from "next/link";

/**
 * `onWall`: on the sign-in page, where it lies on the posters, begins where the form does,
 * and the links to the terms stand under the form.
 */
export function Footer({ onWall = false }: { onWall?: boolean }) {
  const grey = onWall ? "text-black/70 dark:text-white/80" : "text-black/70 dark:text-white/60";
  return (
      <footer className={`w-full border-t border-indigo-400 dark:border-white/30 py-4 ${onWall ? "login-footer" : "bg-indigo-200 dark:bg-zinc-950 px-[clamp(1rem,(100vw-86rem)/2,9rem)]"}`}>
        <Container className={onWall ? "px-4 sm:px-6 lg:px-8" : undefined}>
          <div className={`flex flex-wrap justify-between items-center gap-x-6 gap-y-2 ${onWall ? "" : "xl:pl-8"}`}>
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-black dark:text-white">
                © 2024-2026 Movie Nest.{" "}
                <Link href="/terms#copyright" className="hover:underline underline-offset-2">
                  All rights reserved.
                </Link>
              </span>
              {!onWall && (
                <div className="flex items-center gap-2">
                  <Link
                    href="/privacy"
                    className={`text-xs ${grey} hover:text-black dark:hover:text-white underline underline-offset-2 transition-colors`}
                  >
                    Privacy Policy
                  </Link>
                  <span className="text-xs text-black/40 dark:text-white/30" aria-hidden="true">|</span>
                  <Link
                    href="/terms"
                    className={`text-xs ${grey} hover:text-black dark:hover:text-white underline underline-offset-2 transition-colors`}
                  >
                    Terms of Service
                  </Link>
                </div>
              )}
            </div>
            {/*
              TMDB API Terms of Use §3 (Attribution): the logo + the
              non-endorsement notice must be displayed prominently. Text is
              verbatim from the ToU - don't paraphrase
              (https://www.themoviedb.org/api-terms-of-use).
            */}
            <a
              href="https://www.themoviedb.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-center gap-2"
            >
              <span className="flex shrink-0 items-center gap-2 bg-black dark:bg-transparent rounded px-2 py-1">
                <Image src="/tmdb-logo.svg" alt="TMDB logo" width={90} height={12} className="h-auto" />
              </span>
              <span className={`text-xs ${grey} group-hover:text-black dark:group-hover:text-white leading-tight transition-colors`}>
                This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
              </span>
            </a>
            <div className={`text-xs font-medium text-black dark:text-white ${onWall ? "" : "xl:pr-8"}`}>
              Designed & developed by{" "}
              <a
                href="https://www.linkedin.com/in/dmytro-yasynskyi-190250456/"
                target="_blank"
                rel="noopener noreferrer"
                className={`${grey} hover:text-black dark:hover:text-white underline underline-offset-2 transition-colors`}
              >
                Dmytro Yasynskyi
              </a>
            </div>
          </div>
        </Container>
      </footer>
  );
}
