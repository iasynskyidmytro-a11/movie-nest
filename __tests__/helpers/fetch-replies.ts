import { vi } from 'vitest';

// A pretend server for tests of code that calls `fetch`.

// What the server says to one request. 'network-error': the request got no
// answer at all.
export type Reply =
    | { status: number; body?: unknown; headers?: Record<string, string> }
    | Response
    | 'network-error';

// The Response `fetch` gives for a reply: a JSON one, unless the reply is a
// Response already. A network error is thrown, as `fetch` throws it.
export function responseOf(reply: Reply): Response {
    if (reply === 'network-error') throw new TypeError('Failed to fetch');
    if (reply instanceof Response) return reply;
    return new Response(JSON.stringify(reply.body ?? {}), {
        status:  reply.status,
        headers: { 'content-type': 'application/json', ...reply.headers },
    });
}

// Replaces `fetch` by a list of answers, one per request in the order the
// requests are sent. An answer may come later (a promise). A request beyond
// the list is answered 500, so a test that compares the requests or their
// number sees an extra one.
export function serverAnswers(...replies: Array<Reply | Promise<Reply>>) {
    const queue = [...replies];
    return vi.spyOn(globalThis, 'fetch').mockImplementation(
        async () => responseOf(await (queue.shift() ?? { status: 500 })),
    );
}

// Every request sent so far, as the server would see it: its method, its
// address and - when it has one - its JSON body.
export function requestsOf(fetchSpy: ReturnType<typeof serverAnswers>) {
    return fetchSpy.mock.calls.map(([url, init]) => {
        const request: { method: string; url: string; body?: unknown } = {
            method: init?.method ?? 'GET',
            url:    String(url),
        };
        if (typeof init?.body === 'string') request.body = JSON.parse(init.body);
        return request;
    });
}
