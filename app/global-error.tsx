'use client';

// Last-resort error boundary: fires only when the root layout itself fails
// to render. The error.tsx files of the route groups render inside it, so
// they cannot help then. Next.js requires this file to render its own
// <html>/<body>. Keep it minimal: it must not depend on anything that might
// also be broken (no providers, no Tailwind through the layout, no custom
// fonts).

import { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';

interface GlobalErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalError({ error, reset }: GlobalErrorProps) {
  useEffect(() => {
    console.error('[global-error.tsx]', error);
  }, [error]);

  const isDev = process.env.NODE_ENV === 'development';

  // next-themes lives inside the layout that just failed, so the theme comes
  // from a pure-CSS `prefers-color-scheme` query (no JS, no context). A user
  // whose in-app theme differs from the OS setting sees the OS theme here -
  // acceptable on a catastrophic-error path.
  return (
    <html lang="en">
      <head>
        <style
          dangerouslySetInnerHTML={{
            __html: `
              :root {
                --bg:                 #ffffff;
                --fg:                 #18181b;
                --muted:              #6b7280;
                --code:               #6b7280;
                --accent:             #f59e0b;
                --primary-bg:         #4338ca;
                --primary-fg:         #ffffff;
                --secondary-bg:       transparent;
                --secondary-fg:       #18181b;
                --secondary-border:   #d4d4d8;
                --pre-bg:             #f4f4f5;
                --pre-fg:             #27272a;
              }
              @media (prefers-color-scheme: dark) {
                :root {
                  --bg:               #0a0a0a;
                  --fg:               #f4f4f5;
                  --muted:            #a1a1aa;
                  --code:             #52525b;
                  --accent:           #fbbf24;
                  --primary-bg:       #fde047;
                  --primary-fg:       #000000;
                  --secondary-bg:     transparent;
                  --secondary-fg:     #f4f4f5;
                  --secondary-border: #3f3f46;
                  --pre-bg:           #18181b;
                  --pre-fg:           #d4d4d8;
                }
              }
            `,
          }}
        />
      </head>
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          paddingTop: '96px',
          paddingRight: '24px',
          paddingBottom: '48px',
          paddingLeft: '24px',
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
          background: 'var(--bg)',
          color: 'var(--fg)',
        }}
      >
        <AlertTriangle
          width={64}
          height={64}
          color="var(--accent)"
          style={{ marginBottom: '24px' }}
        />

        <h1 style={{ fontSize: '28px', fontWeight: 700, margin: '0 0 12px' }}>
          Something went wrong
        </h1>

        <p
          style={{
            fontSize: '16px',
            color: 'var(--muted)',
            marginBottom: '32px',
            textAlign: 'center',
            maxWidth: '480px',
          }}
        >
          We&rsquo;re sorry for the trouble. Please try again in a moment.
        </p>

        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center', marginBottom: '32px' }}>
          <button
            onClick={reset}
            style={{
              padding: '10px 20px',
              borderRadius: '8px',
              background: 'var(--primary-bg)',
              color: 'var(--primary-fg)',
              border: 'none',
              fontSize: '14px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Try again
          </button>
          <a
            href="/nest"
            style={{
              padding: '10px 20px',
              borderRadius: '8px',
              background: 'var(--secondary-bg)',
              color: 'var(--secondary-fg)',
              border: '1px solid var(--secondary-border)',
              fontSize: '14px',
              fontWeight: 500,
              textDecoration: 'none',
            }}
          >
            Back to your nest
          </a>
        </div>

        {error.digest && (
          <p style={{ fontSize: '12px', color: 'var(--code)', fontFamily: 'monospace', margin: 0 }}>
            Error code: {error.digest}
          </p>
        )}

        {isDev && (
          <details style={{ marginTop: '32px', maxWidth: '720px', width: '100%' }}>
            <summary
              style={{
                fontSize: '14px',
                color: 'var(--muted)',
                cursor: 'pointer',
                padding: '8px 0',
              }}
            >
              Stack trace (dev only)
            </summary>
            <pre
              style={{
                margin: '12px 0 0 0',
                padding: '16px',
                borderRadius: '8px',
                background: 'var(--pre-bg)',
                color: 'var(--pre-fg)',
                fontSize: '12px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                overflow: 'auto',
                maxHeight: '320px',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}
            >
              {error.stack ?? error.message}
            </pre>
          </details>
        )}
      </body>
    </html>
  );
}
