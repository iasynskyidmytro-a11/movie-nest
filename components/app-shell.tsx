import { ReactNode } from 'react';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#dbe4ff] bg-[url('/backgrounds/web-light.svg')] dark:bg-[#121212] dark:bg-[url('/backgrounds/web-dark.svg')]">
      <Header />
      <div className="flex-1 overflow-hidden">
        {children}
      </div>
      <Footer />
    </div>
  );
}
