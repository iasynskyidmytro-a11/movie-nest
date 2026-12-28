import { ReactNode } from 'react';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { SideSky } from '@/components/starry-sky';

/**
 * The frame of every page after sign-in, at least 1280px wide: a narrower window
 * scrolls sideways. In px, because in compact mode 80rem are 1080px. What
 * `data-desktop-shell` changes for the classes inside is said in styles/theme.css.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="h-screen overflow-x-auto overflow-y-hidden bg-[#dbe4ff] dark:bg-[#121212]">
      <div data-desktop-shell className="h-full min-w-[1280px] flex flex-col overflow-hidden">
        <Header />
        <div className="relative flex-1 overflow-hidden">
          <SideSky />
          <div className="relative h-full">
            {children}
          </div>
        </div>
        <Footer />
      </div>
    </div>
  );
}
