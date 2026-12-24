import { ReactNode } from 'react';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { SideSky } from '@/components/starry-sky';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#dbe4ff] dark:bg-[#121212]">
      <Header />
      <div className="relative flex-1 overflow-hidden">
        <SideSky />
        <div className="relative h-full">
          {children}
        </div>
      </div>
      <Footer />
    </div>
  );
}
