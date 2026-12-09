// Profiles the MediaStatusStore listener fan-out: is a `setStatusBatch` API
// needed? Bulk operations (Dashboard `handleSaveWatchlistDraft` /
// `handleBulkMove`) call `store.setStatus` per item, and each call notifies
// listeners synchronously; a batch API is warranted only if that blows the 16ms
// frame budget. Measures the real store under realistic listener loads for
// 100 / 500 / 1000 calls with distinct keys.
//
// Run:  node_modules\.bin\tsx scripts\profile-media-status.ts
// (Pure Node - no React, no DB.)

import { performance } from 'node:perf_hooks';
import { createMediaStatusStore } from '@/lib/media-status-store';
import { buildLibraryId } from '@/lib/library-id';
import type { TLibraryStatus } from '@/types/library-status';
import type { MediaStatusEvent } from '@/types/media-status';

const NEST: TLibraryStatus = { inNest: true, inWishlist: false };
const COUNTS = [100, 500, 1000];
const REPEATS = 5; // median of N runs to damp JIT / GC noise

type Scenario = {
  name: string;
  setup: (store: ReturnType<typeof createMediaStatusStore>, distinctKeys: number) => void;
};

// A subscribeAll listener that does light constant work (the DeepDive
// stack patcher on a shallow stack — scans ~5 entries).
function lightAllListener(): (e: MediaStatusEvent) => void {
  const fakeStack = Array.from({ length: 5 }, (_, i) => ({ id: i, mediaType: 'movie' as const }));
  return (e) => {
    // Mirror applyMovieStatusToStack's scan cost: linear find over a
    // small stack by composite identity.
    fakeStack.find((s) => s.id === e.tmdbId && s.mediaType === e.mediaType);
  };
}

// A subscribeAll listener that scans a large surface-local collection
// (Dashboard membership check over `localMedia` for a power user).
function heavyAllListener(localMediaSize: number): (e: MediaStatusEvent) => void {
  const local = Array.from({ length: localMediaSize }, (_, i) => buildLibraryId(i, 'movie'));
  return (e) => {
    const key = buildLibraryId(e.tmdbId, e.mediaType);
    local.indexOf(key); // worst-case linear membership scan
  };
}

const scenarios: Scenario[] = [
  {
    name: 'bare store (no listeners)',
    setup: () => {},
  },
  {
    name: '1 subscribeAll (DeepDive patcher, shallow stack)',
    setup: (store) => { store.subscribeAll(lightAllListener()); },
  },
  {
    name: '2 subscribeAll (DeepDive + Dashboard membership over 1000)',
    setup: (store) => {
      store.subscribeAll(lightAllListener());
      store.subscribeAll(heavyAllListener(1000));
    },
  },
  {
    name: 'per-key listeners (1 per distinct key, all mounted)',
    setup: (store, distinctKeys) => {
      for (let i = 0; i < distinctKeys; i++) {
        store.subscribeToKey(buildLibraryId(i, 'movie'), () => {});
      }
    },
  },
  {
    name: 'worst-case (2 subscribeAll heavy + per-key)',
    setup: (store, distinctKeys) => {
      store.subscribeAll(lightAllListener());
      store.subscribeAll(heavyAllListener(1000));
      for (let i = 0; i < distinctKeys; i++) {
        store.subscribeToKey(buildLibraryId(i, 'movie'), () => {});
      }
    },
  },
];

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function runOnce(scenario: Scenario, count: number): number {
  // Fresh store per run so no-op suppression never short-circuits
  // (each key is written exactly once with a real change).
  const store = createMediaStatusStore();
  scenario.setup(store, count);

  const t0 = performance.now();
  for (let i = 0; i < count; i++) {
    store.setStatus({ tmdbId: i, mediaType: 'movie', status: NEST });
  }
  const t1 = performance.now();
  return t1 - t0;
}

function main() {
  console.log('=== MediaStatusStore setStatus fan-out profiling ===');
  console.log(`(median of ${REPEATS} runs; distinct keys = bulk-write shape)\n`);

  const header = ['scenario', ...COUNTS.map((c) => `${c} calls`), 'per-call (1000)'];
  const rows: string[][] = [];

  for (const scenario of scenarios) {
    const cells: string[] = [scenario.name];
    let perCall1000 = 0;
    for (const count of COUNTS) {
      // Warm-up once (JIT), then measure REPEATS times.
      runOnce(scenario, count);
      const times = Array.from({ length: REPEATS }, () => runOnce(scenario, count));
      const med = median(times);
      cells.push(`${med.toFixed(2)} ms`);
      if (count === 1000) perCall1000 = (med / 1000) * 1000; // µs
    }
    cells.push(`${perCall1000.toFixed(2)} µs`);
    rows.push(cells);
  }

  // Simple aligned table.
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i].length)),
  );
  const fmt = (cells: string[]) =>
    cells.map((c, i) => c.padEnd(widths[i])).join('  |  ');

  console.log(fmt(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('--+--'));
  for (const r of rows) console.log(fmt(r));

  console.log('\n16ms frame budget reference: a single blocking tick under');
  console.log('16ms is imperceptible. Bulk Save handlers run on an explicit');
  console.log('button press, so even a few tens of ms is acceptable UX.');
}

main();
