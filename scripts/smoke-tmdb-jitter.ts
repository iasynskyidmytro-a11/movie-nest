// Smoke test for the random jitter in tmdbFetch's backoff. Real TMDB rarely
// sends 429 (the cap prevents bursts), so a mocked fetch answers the first
// attempt of each call with 429 + Retry-After: 1 and the retry with 200. Without
// jitter all retries wake at t = 1000ms (thundering herd); with [0, 500) ms of
// jitter they spread over 1000-1500ms. The script prints when each retry woke.
//
// Usage: npm run smoke:tmdb-jitter

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

// Token only needs to exist — fetch is fully mocked, so the value is unused.
process.env.TMDB_API_TOKEN = process.env.TMDB_API_TOKEN ?? 'mock-token';

const startTime = Date.now();
let invocation = 0;
const fetchTimes: number[] = [];

// Mock fetch BEFORE importing lib/tmdb. First N calls (the initial attempt
// of each parallel call) return 429 with Retry-After: 1; everything after
// returns 200 OK so retries succeed.
global.fetch = (async () => {
  invocation++;
  const t = Date.now() - startTime;
  fetchTimes.push(t);

  if (invocation <= N) {
    return {
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '1' }),
    } as unknown as Response;
  }
  return {
    ok: true,
    json: async () => ({ id: 1 }),
  } as unknown as Response;
}) as unknown as typeof global.fetch;

import { getMovieDetails, TMDB_MAX_CONCURRENCY } from '@/lib/tmdb';

// Use exactly TMDB_MAX_CONCURRENCY parallel calls so the cap doesn't
// stagger the retry wave on top of jitter — keeps the visualization clean.
const N = TMDB_MAX_CONCURRENCY;

async function main() {
  console.log('─'.repeat(60));
  console.log(`TMDB_MAX_CONCURRENCY = ${TMDB_MAX_CONCURRENCY}`);
  console.log(`Firing ${N} parallel calls; first attempt of each → 429 (Retry-After: 1)`);
  console.log(`Expected: retries wake somewhere in [1000, 1500) ms with jitter`);
  console.log('─'.repeat(60));

  console.time('total wall-time');
  const results = await Promise.allSettled(
    Array.from({ length: N }, (_, i) => getMovieDetails(i + 1)),
  );
  console.timeEnd('total wall-time');

  const initial = fetchTimes.slice(0, N);
  const retried = fetchTimes.slice(N);

  console.log('─'.repeat(60));
  console.log(`Initial attempts (should be near t = 0):`);
  initial
    .sort((a, b) => a - b)
    .forEach((t, i) => console.log(`  call ${i + 1}: ${String(t).padStart(5, ' ')} ms`));

  console.log('─'.repeat(60));
  console.log(`Retry attempts (jitter visible here — should spread 1000-1500ms):`);
  retried
    .sort((a, b) => a - b)
    .forEach((t, i) => {
      const offsetFromBase = t - 1000;
      const bar = '█'.repeat(Math.max(0, Math.min(50, Math.floor(offsetFromBase / 10))));
      console.log(`  retry ${i + 1}: ${String(t).padStart(5, ' ')} ms  (base 1000 + ~${String(offsetFromBase).padStart(4, ' ')}ms jitter)  ${bar}`);
    });

  if (retried.length >= 2) {
    const min = Math.min(...retried);
    const max = Math.max(...retried);
    const spread = max - min;
    console.log('─'.repeat(60));
    console.log(`Retry wake-up window: ${min} - ${max} ms`);
    console.log(`Spread:               ${spread} ms`);
    console.log('─'.repeat(60));
    if (spread === 0) {
      console.log(`❌ No jitter detected — all retries woke at the exact same instant.`);
    } else if (spread > 0 && max < 1500) {
      console.log(`✅ Jitter working — retries spread ${spread}ms within the [1000, 1500) window.`);
    } else if (max >= 1500) {
      console.log(`⚠ Some retries woke past 1500ms — backoff may be longer than expected (or system load).`);
    }
    console.log(`(Note: jitter is random per call, so spread varies run-to-run. Re-run a few times.)`);
  }

  const ok = results.filter((r) => r.status === 'fulfilled').length;
  if (ok !== N) {
    console.log('─'.repeat(60));
    console.log(`⚠ Only ${ok}/${N} calls eventually succeeded — something is off.`);
  }
}

main().catch((err: unknown) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
