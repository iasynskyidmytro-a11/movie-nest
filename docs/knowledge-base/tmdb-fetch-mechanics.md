# TMDb fetch mechanics

How `lib/tmdb.ts` makes one request to TMDb: a concurrency limit, retries, backoff and jitter.

## What is a "library" and what is "our code"

| Component | What it is | Where from |
|---|---|---|
| **`p-limit`** | an npm package (a library) | `import pLimit from 'p-limit'` (line 1 of `lib/tmdb.ts`) |
| **`jitter()`** | Our own function | `lib/tmdb.ts`: `function jitter() { return Math.random() * JITTER_MAX_MS }` |
| **`exponentialBackoffMs()`** | Our function | `lib/tmdb.ts` |
| **`parseRetryAfterMs()`** | Our function | `lib/tmdb.ts` |
| **`tmdbFetch()` / `tmdbFetchInner()`** | Our code | `lib/tmdb.ts` |

The constants, at the top of `lib/tmdb.ts`: `MAX_RETRIES = 3`, `BASE_BACKOFF_MS = 1_000`, `MAX_BACKOFF_MS = 10_000`, `JITTER_MAX_MS = 500`.

## What jitter really is

It is **3 lines of code**:

```ts
function jitter(): number {
  return Math.random() * JITTER_MAX_MS;  // [0, 500) ms
}
```

`Math.random()` returns `[0, 1)`, we multiply by 500 → we get a random number of 0-500 ms. That is all. No dependencies.

**Purpose:** to add randomness to every backoff, to avoid a "thundering herd" (all retries waking up at the same time).

## How `p-limit(4)` works

`p-limit` is a **semaphore implementation**. Inside it is roughly:

```ts
// A simplified example of what p-limit does
function pLimit(maxConcurrency) {
  let active = 0;
  const queue = [];

  return function limited(fn) {
    return new Promise((resolve, reject) => {
      const run = async () => {
        active++;
        try {
          resolve(await fn());
        } catch (err) {
          reject(err);
        } finally {
          active--;
          if (queue.length > 0) {
            queue.shift()();  // start the next one from the queue
          }
        }
      };

      if (active < maxConcurrency) {
        run();
      } else {
        queue.push(run);
      }
    });
  };
}
```

So it is a **FIFO queue + an `active` counter**. At most 4 "in work" at once; the 5th waits in the queue.

4 is the default: the limit is read from the `TMDB_MAX_CONCURRENCY` environment variable. There is one limiter per server process, shared by every caller.

## The full flow of one request (as you would tell it to a programmer)

```
1. Someone calls tmdbFetch('/movie/550')

2. limiter(() => tmdbFetchInner(...)) ← p-limit wrap
   ↓
   p-limit checks: active < 4?
   ├── Yes → runs at once (active++)
   └── No  → puts it in the queue

3. tmdbFetchInner starts. A retry loop, up to 3 retries:

   ┌─────────────────────────────────────────────┐
   │ attempt = 0..3 (4 attempts max)             │
   │                                              │
   │  fetch(url, { Authorization: Bearer ... })  │
   │                                              │
   │  ┌─ res.ok (200-299) → return JSON ✅      │
   │  │                                          │
   │  ├─ status === 429 (TMDb rate-limited)     │
   │  │  delay = parseRetryAfterMs(header)      │
   │  │       = min(seconds × 1000, 10000)      │
   │  │       + jitter()                        │
   │  │  await sleep(delay) → continue          │
   │  │                                          │
   │  ├─ status 500-599 (TMDb is down)          │
   │  │  delay = exponentialBackoffMs(attempt) │
   │  │       = min(1000 × 2^attempt, 10000)    │
   │  │       + jitter()                        │
   │  │  await sleep(delay) → continue          │
   │  │                                          │
   │  ├─ network error (TCP, DNS, abort)        │
   │  │  The same as 5xx                        │
   │  │                                          │
   │  └─ Other 4xx (404, 401, ...) → throw ❌  │
   │       (not a transient - our bug)           │
   └─────────────────────────────────────────────┘

4. limiter frees the slot (active--), takes the next one from the queue
```

The last attempt does not wait: a 429 or 5xx on attempt 3 is thrown like a 4xx, as a `TmdbHttpError` that carries the status and the endpoint; a network error on attempt 3 is re-thrown as it is. A missing or unreadable `Retry-After` header counts as 1 second.

## Exponential backoff formula

```ts
function exponentialBackoffMs(attempt: number): number {
  const base = Math.min(BASE_BACKOFF_MS * Math.pow(2, attempt), MAX_BACKOFF_MS);
  return base + jitter();
}
```

Delay schedule:

| Attempt | base (without jitter) | With jitter (0-500) | Total |
|---|---|---|---|
| 0 | 1000 × 2⁰ = 1000 ms | +0-500 ms | 1000-1500 ms |
| 1 | 1000 × 2¹ = 2000 ms | +0-500 ms | 2000-2500 ms |
| 2 | 1000 × 2² = 4000 ms | +0-500 ms | 4000-4500 ms |

There is no delay after attempt 3: it is the last try. (The `MAX_BACKOFF_MS` cap of 10 seconds is never reached by this schedule; it bounds a large `Retry-After`.)

## Why exactly `Math.random() * 500`, and not `* 1000` or `* 100`

It is a **trade-off**:
- **A small jitter** (for example 50 ms) - "spreads" the thundering herd less
- **A large jitter** (1000 ms+) - delays the retry disproportionately long
- **500 ms** - the golden mean: enough to scatter 10+ parallel retries, but it does not add catastrophically much delay

## How to explain it in one paragraph

> "We have a semaphore with 4 slots through p-limit (an npm library). Requests wait in a FIFO queue until a slot is free. Every request has retry logic: up to 3 retries, exponential backoff (1s → 2s → 4s), plus jitter (our simple `Math.random() * 500`) to avoid a thundering herd on synchronous 429s. TMDb's Retry-After header is handled separately - for a 429 we take their recommended value, capped at 10s, instead of the expo backoff. Network errors and 5xx are handled the same way. Lethal 4xx (404, 401) are thrown at once - that is our bug, not a transient."

## Why it matters

| Problem | How it is solved |
|---|---|
| TMDb bans for a burst - 429 | semaphore=4 → we never hit in a burst |
| TMDb is temporarily down - 5xx | Exponential backoff → we recover automatically |
| Network blip (TCP reset) | The same backoff |
| Thundering herd on synchronized 429 | Jitter → we scatter the retries in time |
| Endless waiting | MAX_RETRIES=3 + MAX_BACKOFF=10s → no more than ~30s of waiting in the worst case (three 429s with a long `Retry-After`); ~7-8.5s for 5xx or network errors |
| TMDb itself says when to retry | Parse `Retry-After` → we listen exactly (up to 10s) |

This is **production-grade resilience** for one API call.
