'use client';

import { ReactNode, useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';

const BACKGROUND_URL = '/backgrounds/option10.avif';

export function AppShell({ children }: { children: ReactNode }) {
  const { resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const overlay = mounted && resolvedTheme === 'light'
    ? 'rgba(238, 240, 255, 0.93), rgba(224, 228, 255, 0.88)'
    : 'rgba(0, 0, 0, 0.95), rgba(0, 0, 0, 0.6)';

  return (
    <div
      className="h-screen flex flex-col overflow-hidden bg-cover bg-center bg-fixed"
      style={{ backgroundImage: `linear-gradient(to bottom, ${overlay}), url('${BACKGROUND_URL}')` }}
    >
      <Header />
      <div className="flex-1 overflow-hidden">
        {children}
      </div>
      <Footer />
    </div>
  );
}
