// Smoke test for the p-limit concurrency cap in lib/tmdb.ts against the real
// TMDB API: fires parallel requests, counts real outbound HTTP calls through a
// patched `fetch` and prints in-flight concurrency over time. Run it after
// touching the retry/limiter code.
//
// Usage: npm run smoke:tmdb-cap   (needs TMDB_API_TOKEN in .env.local or .env)

import 'dotenv/config';
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: '.env.local' });

// Patch fetch BEFORE importing lib/tmdb so every TMDB call goes through it.
// Counting at the network boundary is the point: all callers enter the async
// functions at once, the cap only limits who reaches fetch().
const realFetch = global.fetch;
let fetchInFlight = 0;
let fetchMaxInFlight = 0;
let fetchTotalCalls = 0;
const fetchTimeline: { t: number; type: 'start' | 'end' }[] = [];
const startTime = Date.now();

global.fetch = ((...args: Parameters<typeof realFetch>) => {
  fetchTotalCalls++;
  fetchInFlight++;
  fetchMaxInFlight = Math.max(fetchMaxInFlight, fetchInFlight);
  fetchTimeline.push({ t: Date.now() - startTime, type: 'start' });
  return realFetch(...args).finally(() => {
    fetchInFlight--;
    fetchTimeline.push({ t: Date.now() - startTime, type: 'end' });
  });
}) as typeof realFetch;

import { getMovieDetails, TMDB_MAX_CONCURRENCY } from '@/lib/tmdb';

// 20 real TMDB movie IDs (mostly long-stable popular titles).
const TMDB_IDS = [
  550, 13, 27205, 155, 680, 157336, 11, 24428, 299536, 76341,
  335984, 49026, 49047, 19995, 597, 105, 78, 671, 120, 121,
];

let retryCount = 0;
const completionLog: { id: number; t: number; status: 'ok' | 'fail' }[] = [];

const origWarn = console.warn;
console.warn = (...args: unknown[]) => {
  const msg = String(args[0] ?? '');
  if (msg.startsWith('[tmdbFetch]')) retryCount++;
  origWarn(...args);
};

async function timedFetch(id: number) {
  try {
    const result = await getMovieDetails(id);
    completionLog.push({ id, t: Date.now() - startTime, status: 'ok' });
    return result;
  } catch (err) {
    completionLog.push({ id, t: Date.now() - startTime, status: 'fail' });
    throw err;
  }
}

async function main() {
  if (!process.env.TMDB_API_TOKEN) {
    console.error('TMDB_API_TOKEN not set — cannot run smoke test.');
    process.exit(1);
  }

  console.log('─'.repeat(60));
  console.log(`TMDB_MAX_CONCURRENCY = ${TMDB_MAX_CONCURRENCY}`);
  console.log(`Firing ${TMDB_IDS.length} parallel getMovieDetails calls…`);
  console.log('─'.repeat(60));

  console.time('total wall-time');
  const results = await Promise.allSettled(TMDB_IDS.map(timedFetch));
  console.timeEnd('total wall-time');

  const ok = results.filter((r) => r.status === 'fulfilled').length;
  const fail = results.filter((r) => r.status === 'rejected').length;

  console.log('─'.repeat(60));
  console.log(`OK:                      ${ok}/${TMDB_IDS.length}`);
  console.log(`FAIL:                    ${fail}/${TMDB_IDS.length}`);
  console.log(`Real fetch invocations:  ${fetchTotalCalls}`);
  console.log(`Max simultaneous fetch:  ${fetchMaxInFlight}  (cap = ${TMDB_MAX_CONCURRENCY})`);
  console.log(`Retries logged:          ${retryCount}`);
  console.log('─'.repeat(60));

  console.log('Per-result completion (ms from start):');
  completionLog
    .sort((a, b) => a.t - b.t)
    .forEach(({ id, t, status }, i) => {
      const bar = '█'.repeat(Math.min(40, Math.floor(t / 50)));
      const flag = status === 'ok' ? '✓' : '✗';
      console.log(`  ${String(i + 1).padStart(2, ' ')} ${flag} ${String(id).padStart(7, ' ')}  ${String(t).padStart(5, ' ')}ms  ${bar}`);
    });

  console.log('─'.repeat(60));
  console.log('Real fetch in-flight over time (max per 100ms bucket):');
  let curInFlight = 0;
  const samples: { t: number; n: number }[] = [];
  fetchTimeline.sort((a, b) => a.t - b.t);
  fetchTimeline.forEach((e) => {
    curInFlight += e.type === 'start' ? 1 : -1;
    samples.push({ t: e.t, n: curInFlight });
  });
  const buckets: Record<number, number> = {};
  samples.forEach(({ t, n }) => {
    const bucket = Math.floor(t / 100) * 100;
    buckets[bucket] = Math.max(buckets[bucket] ?? 0, n);
  });
  Object.entries(buckets)
    .sort(([a], [b]) => Number(a) - Number(b))
    .forEach(([t, n]) => {
      const bar = '▓'.repeat(n);
      console.log(`  t=${String(t).padStart(5, ' ')}ms  in-flight=${n}  ${bar}`);
    });

  console.log('─'.repeat(60));
  if (fetchTotalCalls === 0) {
    console.log('❌ Nothing measured: no request went through the patched fetch.');
    process.exitCode = 1;
  } else if (fetchMaxInFlight <= TMDB_MAX_CONCURRENCY) {
    console.log(`✅ Cap held: real concurrent fetch never exceeded ${TMDB_MAX_CONCURRENCY}.`);
  } else {
    console.log(`❌ Cap broken: real concurrent fetch peaked at ${fetchMaxInFlight} > ${TMDB_MAX_CONCURRENCY}.`);
    process.exitCode = 1;
  }

  if (ok === 0) {
    console.log(`❌ All ${TMDB_IDS.length} TMDB calls failed, see the reasons below.`);
    process.exitCode = 1;
  }

  if (fail > 0) {
    console.log('─'.repeat(60));
    console.log('Failures:');
    results.forEach((r, i) => {
      if (r.status === 'rejected') {
        console.log(`  id=${TMDB_IDS[i]}: ${r.reason}`);
      }
    });
  }
}

main().catch((err: unknown) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
