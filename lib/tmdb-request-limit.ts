import type { NextResponse } from "next/server";
import { limitRefusal } from "@/lib/rate-limit";

/**
 * The request limits of the routes that ask TMDb, per account. Two counters, so
 * that moving through a list, which reads one title after another, does not block
 * the search or the adding of a title.
 *
 *  - Only a request that is about to ask TMDb is counted: an answer
 *    from the database or from a cache that still holds is neither counted nor
 *    refused.
 *  - Such a request takes one place, however many calls it makes. No route makes
 *    more than three on one place: the numbers below count on that.
 *  - Refused, or the limit could not be checked: TMDb is not asked.
 *  - Thumbnails from TMDb's image server are not counted.
 */
const WINDOW_MS   = 10_000;
const ACTIONS_MAX = 20;
const READS_MAX   = 40;

/** Called right before TMDb is asked. Throws when it must not be asked. */
export type BeforeTmdb = () => Promise<void>;

/** TMDb must not be asked for this request. `response` is the route's answer: 429, or 503 when the limit could not be checked. */
export class TmdbRequestRefusedError extends Error {
    constructor(readonly response: NextResponse) {
        super(`TMDb request refused: ${response.status}`);
        this.name = "TmdbRequestRefusedError";
    }
}

function placeForOneRequest(scope: string, userId: string, limit: number): BeforeTmdb {
    let place: Promise<void> | undefined;
    const take = async () => {
        const refusal = await limitRefusal({ scope, id: userId }, limit, WINDOW_MS);
        if (refusal) throw new TmdbRequestRefusedError(refusal);
    };
    return () => (place ??= take());
}

/** Searches, people, trends, posters, and a title that the catalogue does not hold. Made anew for each request. */
export const tmdbActionLimit = (userId: string) => placeForOneRequest("tmdb:actions", userId, ACTIONS_MAX);

/** What the panes load by themselves while a list is walked through: frames, "where to watch", the franchise. Made anew for each request. */
export const tmdbReadLimit = (userId: string) => placeForOneRequest("tmdb:reads", userId, READS_MAX);
