/**
 * Marks the answers of a route handler as not to be stored: whatever it
 * answers - a list, an empty list, "not found", an error - is sent with
 * `Cache-Control: no-store`, so neither the browser nor anything between it
 * and the server keeps a copy.
 *
 * Wrap every handler whose answer says something about the account: its
 * library, its marks on shared catalog rows ("in my library"), its
 * settings, its sessions - and the health check, whose answer is true for
 * the moment only. An answer built from the shared catalog alone stays
 * unwrapped, with its own caching, even when the route needs a session.
 * `__tests__/integration/api-cache-guard.test.ts` makes that
 * choice explicit for every exported method of every route file.
 *
 * Only `Cache-Control` is touched; a handler that throws still throws.
 */
const NO_STORE = Symbol.for("movie-nest.no-store");

type RouteHandler<Args extends unknown[]> = (...args: Args) => Response | Promise<Response>;

export function noStore<Args extends unknown[]>(
    handler: RouteHandler<Args>,
    // `noTransform`: for a streamed answer, which a proxy must not buffer or
    // re-encode on the way (the progress lines of the bulk import).
    options: { noTransform?: boolean } = {},
): (...args: Args) => Promise<Response> {
    const value = options.noTransform ? "no-store, no-transform" : "no-store";
    const wrapped = async (...args: Args): Promise<Response> =>
        withCacheControl(await handler(...args), value);
    Object.defineProperty(wrapped, NO_STORE, { value: true });
    return wrapped;
}

/** True for a handler that went through `noStore`. */
export function isNoStore(handler: unknown): boolean {
    return typeof handler === "function" && (handler as { [NO_STORE]?: boolean })[NO_STORE] === true;
}

function withCacheControl(response: Response, value: string): Response {
    try {
        response.headers.set("Cache-Control", value);
        return response;
    } catch {
        // Headers that cannot be changed (`Response.redirect`, an answer
        // handed on from `fetch`): the same answer once more, with headers
        // that can.
        const headers = new Headers(response.headers);
        headers.set("Cache-Control", value);
        return new Response(response.body, {
            status:     response.status,
            statusText: response.statusText,
            headers,
        });
    }
}
