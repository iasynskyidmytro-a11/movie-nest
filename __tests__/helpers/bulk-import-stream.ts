import { expect } from "vitest";

/**
 * What the two bulk-import routes (the import and its preview) share in
 * their tests: reading the event stream they answer with, and the answer of
 * a TMDB title search they both match against.
 */

export interface SseEvent {
    event: string | null;
    data:  unknown;
}

/**
 * Reads an event stream to its end. One event is one `data: ...` block,
 * optionally named by an `event: ...` line before it; blocks are separated
 * by an empty line. Reading is also what makes the route process the items.
 */
export async function drainSse(response: Response): Promise<SseEvent[]> {
    expect(response.body).not.toBeNull();
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const events: SseEvent[] = [];

    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let sep: number;
        while ((sep = buffer.indexOf("\n\n")) !== -1) {
            const block = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);

            let eventName: string | null = null;
            let data = "";
            for (const line of block.split("\n")) {
                if (line.startsWith("event: ")) eventName = line.slice(7);
                else if (line.startsWith("data: ")) data += line.slice(6);
            }
            events.push({ event: eventName, data: data.length > 0 ? JSON.parse(data) : null });
        }
    }
    return events;
}

/**
 * What TMDB answers to a title search (movies: `title`, `release_date`;
 * TV: `name`, `first_air_date`). A hit is well above the matcher's floors
 * of votes and popularity unless it says otherwise.
 */
export function tmdbSearchResult(hits: Array<{ id: number } & Record<string, unknown>>) {
    return { results: hits.map((hit) => ({ vote_count: 100, popularity: 50, ...hit })) };
}
