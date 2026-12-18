import { Container } from "@/components/ui/container";
import Image from "next/image";
import Link from "next/link";

export function Footer() {
  const startYear = 2025;
  const currentYear = new Date().getFullYear();

  const yearLabel =
      currentYear > startYear
          ? `${startYear}-${currentYear}`
          : `${startYear}`;

  return (
      <footer className="w-full bg-indigo-200 dark:bg-[#121212] border-t border-indigo-400 dark:border-white/30 py-4 px-36">
        <Container>
          <div className="flex justify-between items-center pl-8">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-black dark:text-white">
                © {yearLabel} Movie Nest. All rights reserved.
              </span>
              <div className="flex items-center gap-2">
                <Link
                  href="/privacy"
                  className="text-xs text-black/60 dark:text-white/50 hover:text-black dark:hover:text-white underline underline-offset-2 transition-colors"
                >
                  Privacy Policy
                </Link>
                <span className="text-xs text-black/40 dark:text-white/30" aria-hidden="true">|</span>
                <Link
                  href="/terms"
                  className="text-xs text-black/60 dark:text-white/50 hover:text-black dark:hover:text-white underline underline-offset-2 transition-colors"
                >
                  Terms of Service
                </Link>
              </div>
            </div>
            {/*
              TMDB API Terms of Use §3 (Attribution): the logo + the
              non-endorsement notice must be displayed prominently. Text is
              verbatim from the ToU — don't paraphrase. Verified 2026-05-15
              against https://www.themoviedb.org/api-terms-of-use.
            */}
            <a
              href="https://www.themoviedb.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 opacity-70 hover:opacity-100 transition-opacity"
            >
              <span className="flex items-center gap-2 bg-black dark:bg-transparent rounded px-2 py-1">
                <Image src="/tmdb-logo.svg" alt="TMDB logo" width={90} height={12} className="h-auto" />
              </span>
              <span className="text-[0.625rem] text-black/60 dark:text-white/50 leading-tight whitespace-nowrap">
                This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
              </span>
            </a>
            <div className="text-sm font-medium text-black dark:text-white pr-8">
              Designed with ♥ by Movie Nest Team
            </div>
          </div>
        </Container>
      </footer>
  );
}
