import './globals.css';
import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { Providers } from './providers';
import { Toaster } from "@/components/ui/toaster";

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Movie Nest - Movie & Series Dashboard',
  description: 'Store your favorite movies and TV series',
  icons: {
    icon: '/favicon.ico',
    shortcut: '/favicon.ico',
    apple: '/favicon.ico',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.className} h-screen flex flex-col overflow-hidden bg-[#f0f0f0] dark:bg-[#141414]`}>
          <Providers>
              <Toaster position="top-right" />
              {children}
          </Providers>
      </body>
    </html>
  );
}