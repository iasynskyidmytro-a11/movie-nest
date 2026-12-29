const { PHASE_DEVELOPMENT_SERVER } = require('next/constants');

// ── HTTP security headers ──────────────────────────────
// Sent with every answer: pages, API answers, redirects, files. What each
// header is for and what was measured:
// docs/project-context/AUTH_AND_SECURITY.md, "HTTP security headers".
//
// A new outside source in the BROWSER - an image host, a video player, a
// font, a script - has to be added to the policy below, or the browser
// refuses it. Requests the SERVER makes (the TMDb API, mail) are not the
// browser's and do not belong here.

/**
 * Content-Security-Policy.
 * `dev` is true only for `next dev`, which cannot work without `eval`.
 */
function contentSecurityPolicy(dev) {
  return [
    // Anything not named below: this site only.
    "default-src 'self'",
    // Script FILES: this site only. Inline scripts stay allowed, because
    // Next.js writes them into every page (the data React needs to take the
    // page over, the list of script files, the theme switch that runs
    // before the first paint). Refusing them takes a nonce made for each
    // request, and that takes rendering every page on request. Allowing
    // them limits the protection against injected scripts (XSS).
    // `eval` is refused outside `next dev`.
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
    // Stylesheet files: this site only. Inline styles stay allowed: React
    // `style` attributes, and the <style> tags that the dialog, toast and
    // theme libraries add while the page runs.
    "style-src 'self' 'unsafe-inline'",
    // Posters and photos come straight from TMDb's image host. `data:` is
    // the grain texture in app/globals.css.
    "img-src 'self' data: https://image.tmdb.org",
    "font-src 'self'",
    // fetch, XHR, WebSocket: this site's own API only.
    "connect-src 'self'",
    // What Movie Nest may show inside itself: the trailer player.
    "frame-src https://www.youtube.com",
    // Who may show Movie Nest inside their own page: nobody.
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

// Browser features the app never uses - switched off for the pages and for
// anything shown inside them. The features the trailer player asks for
// (autoplay, fullscreen, picture-in-picture and the like) are not listed
// and keep working.
const permissionsPolicy = [
  'camera', 'microphone', 'geolocation', 'payment', 'usb', 'serial', 'hid',
  'bluetooth', 'midi', 'magnetometer', 'display-capture', 'screen-wake-lock',
  'idle-detection', 'xr-spatial-tracking', 'browsing-topics',
].map((feature) => `${feature}=()`).join(', ');

function securityHeaders(dev) {
  return [
    { key: 'Content-Security-Policy', value: contentSecurityPolicy(dev) },
    // The same "nobody may frame the site" for browsers that predate
    // `frame-ancestors`.
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    // Another site learns the address of this site, never the page or its
    // query string (sign-in links carry a secret there). Do not tighten
    // this to `no-referrer` or `same-origin`: the YouTube player refuses
    // to play ("error 153") when it is told nothing about the embedding
    // site.
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: permissionsPolicy },
  ];
}

// "Use HTTPS only" - told to browsers only when the request did arrive
// through HTTPS, as the hosting proxy reports it. On plain http://localhost
// it is not sent at all. 300 seconds is short on purpose: a browser forgets
// the rule within minutes, so a mistake in the HTTPS setup cannot lock
// visitors out for long. `includeSubDomains` and `preload` are a decision of
// the domain's owner and are not set.
const strictTransportSecurity = {
  source: '/(.*)',
  has: [{ type: 'header', key: 'x-forwarded-proto', value: 'https' }],
  headers: [{ key: 'Strict-Transport-Security', value: 'max-age=300' }],
};

/** @type {(phase: string) => import('next').NextConfig} */
module.exports = (phase) => ({
  // Set by the browser tests alone (__tests__/e2e/stand.ts): their build goes
  // beside the usual one and does not replace it. `next build` and server.js
  // have to be given the same folder. tsconfig.json names the types of that
  // build as well, or Next.js writes them there by itself.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  reactStrictMode: true,
  // Do not name the framework to every visitor (`X-Powered-By: Next.js`).
  poweredByHeader: false,
  // Without this a bare `next dev` writes a block of its own into
  // AGENTS.md, which holds the rules of this project.
  agentRules: false,
  // No picture of the app needs the optimizer. Switched on, /_next/image
  // answers without a session, and Next.js prints the address that a visitor
  // gives it: docs/ARCHITECTURE_DECISIONS.md, "Next.js and React features that
  // are left out".
  images: { unoptimized: true },
  // Pages that existed while accounts had passwords. Sign-in is now one
  // page; old bookmarks and links from old emails land on it instead of a
  // 404. Query strings are passed through, so /login/code?callbackUrl=...
  // keeps working. These run before the proxy (proxy.ts).
  async redirects() {
    return [
      '/login/code',
      '/signup',
      '/forgot-password',
      '/reset-password',
      '/verify-email',
    ].map((source) => ({ source, destination: '/login', permanent: false }));
  },
  async headers() {
    return [
      { source: '/(.*)', headers: securityHeaders(phase === PHASE_DEVELOPMENT_SERVER) },
      strictTransportSecurity,
    ];
  },
});
