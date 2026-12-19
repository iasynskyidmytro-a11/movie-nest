/**
 * The counters of the limiter's memory store. `lib/rate-limit.ts` keeps them
 * on `globalThis`, where TypeScript knows nothing of them: hence the cast.
 */
export const memoryCounters = () =>
    (globalThis as unknown as Record<symbol, Map<string, unknown>>)[Symbol.for("movienest.rateLimit.memory")];
