'use client';

// Error boundary for the (public) route group (/login, /privacy, /terms).
// Same approach as (app)/error.tsx: the public layout stays visible and the
// error fills the content area. The recovery link goes to /login, because
// /nest would only bounce a signed-out user back through the middleware.
//
// Pair: app/(app)/error.tsx and app/global-error.tsx.

import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { SkySheet } from '@/components/sky-sheet';
import { Button } from '@/components/ui/button';

interface PublicErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function PublicError({ error, reset }: PublicErrorProps) {
  useEffect(() => {
    console.error('[(public)/error.tsx]', error);
  }, [error]);

  const isDev = process.env.NODE_ENV === 'development';

  return (
    <SkySheet className="flex flex-col items-center px-6 pt-24 pb-12 text-gray-900 dark:text-zinc-100">
      <AlertTriangle className="w-16 h-16 text-amber-500 dark:text-amber-400 mb-6" />

      <h1 className="text-3xl font-bold mb-3 text-center">Something went wrong</h1>

      <p className="text-base text-gray-600 dark:text-zinc-400 mb-8 text-center max-w-md">
        We&rsquo;re sorry for the trouble. Please try again in a moment.
      </p>

      <div className="flex flex-wrap gap-3 justify-center mb-8">
        <Button
          onClick={reset}
          className="bg-indigo-700 text-white hover:bg-indigo-800 dark:bg-yellow-300 dark:text-black dark:hover:bg-yellow-400"
        >
          Try again
        </Button>
        <Button asChild variant="outline">
          <Link href="/login">Back to login</Link>
        </Button>
      </div>

      {error.digest && (
        <p className="text-xs text-gray-600 dark:text-zinc-400 font-mono">
          Error code: {error.digest}
        </p>
      )}

      {isDev && (
        <details className="mt-8 max-w-2xl w-full">
          <summary className="text-sm text-gray-500 dark:text-zinc-500 cursor-pointer hover:text-gray-700 dark:hover:text-zinc-300">
            Stack trace (dev only)
          </summary>
          <pre className="mt-3 p-4 rounded-lg bg-gray-100 dark:bg-zinc-900 text-xs text-gray-700 dark:text-zinc-300 overflow-auto max-h-64 whitespace-pre-wrap break-all">
            {error.stack ?? error.message}
          </pre>
        </details>
      )}
    </SkySheet>
  );
}
