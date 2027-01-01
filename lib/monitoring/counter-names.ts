/**
 * Everything that is counted, by name. A name is stored as it is, so it holds
 * nothing about a person, an address or a title. The memory of the monitoring is
 * reckoned for 100 names.
 */

/** The data that the app keeps of TMDb's answers. */
export const CACHE_KINDS = [
    "title", "person", "posters", "backdrops", "recommendations", "watch_providers", "franchise", "trending", "search",
] as const;

/**
 * What a read of such data came to. The first three are the whole of the reads;
 * `old_served` comes on top of them, when TMDb gave no usable answer or was not
 * asked, and what was stored went to the visitor in its place. So it is counted
 * with that answer: an error, or a 404 for what is hidden, holds nothing stored.
 */
export const CACHE_RESULTS = ["stored", "expired", "missing", "old_served"] as const;

export const SUBSYSTEMS = ["app", "database", "tmdb", "mail", "visitor"] as const;

const OTHERS = [
    // The process: how often it started, and how many minutes it has been up.
    "process.starts",
    "process.minutes",
    "answers.500",
    "database.failed_queries",

    // A call is one question of the app, an attempt one request over the network.
    "tmdb.calls",
    "tmdb.attempts",
    "tmdb.retries.limited",
    "tmdb.retries.server_error",
    "tmdb.retries.no_answer",
    // How a call ended, all of its attempts included. They add up to the calls.
    "tmdb.ended.ok",
    "tmdb.ended.not_found",
    "tmdb.ended.limited",
    "tmdb.ended.token_refused",
    "tmdb.ended.refused",
    "tmdb.ended.server_error",
    "tmdb.ended.timeout",
    "tmdb.ended.no_answer",
    "tmdb.ended.unreadable",
    "tmdb.ended.not_asked",

    // Requests that a limit of ours refused with 429.
    "refused.actions",
    "refused.reads",
    "refused.recommendations",

    "mail.sent",
    "mail.failed",
    "mail.over_limit",
] as const;

export type CacheKind   = (typeof CACHE_KINDS)[number];
export type CacheResult = (typeof CACHE_RESULTS)[number];
export type Subsystem   = (typeof SUBSYSTEMS)[number];
export type CounterName =
    | (typeof OTHERS)[number]
    | `errors.${Subsystem}`
    | `cache.${CacheKind}.${CacheResult}`;

export const COUNTER_NAMES: readonly CounterName[] = [
    ...OTHERS,
    ...SUBSYSTEMS.map((subsystem) => `errors.${subsystem}` as const),
    ...CACHE_KINDS.flatMap((kind) => CACHE_RESULTS.map((result) => `cache.${kind}.${result}` as const)),
];
