import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getMovieDetails, TmdbTimeoutError } from '@/lib/tmdb';

// What lib/tmdb.ts leaves to Node's own fetch: that a request out of time is
// really closed, and not only forgotten. Real connections to a server on this
// machine; only the clock of the client is a fake one. The rules of the limits:
// __tests__/unit/tmdb-request-time-limit.test.ts.

const TMDB_BASE = 'https://api.themoviedb.org/3';
const nodeFetch = globalThis.fetch;

let server: Server;
let respond: (res: ServerResponse) => void;
let requests: number;
let sockets: Set<Socket>;
let opened: number;

// Waits for what happens on the wire; the fake clock stands still meanwhile.
async function until(what: string, condition: () => boolean) {
  const end = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Never happened: ${what}`);
    await nextTurn();
  }
}

beforeEach(async () => {
  requests = opened = 0;
  sockets = new Set();
  server = createServer((_req, res) => { requests++; respond(res); });
  server.on('connection', (socket) => {
    opened++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  process.env.TMDB_API_TOKEN = 'test-token';
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) =>
    nodeFetch(String(url).replace(TMDB_BASE, `http://127.0.0.1:${port}`), init));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.TMDB_API_TOKEN;
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
});

it.each<[string, typeof respond]>([
  ['the server never answers',               () => {}],
  ['the server stops in the middle of the body', (res) => { res.writeHead(200, { 'Content-Length': 100 }); res.write('{"id":'); }],
])('%s: each attempt is closed when its time is over, and the call ends with the limit', async (_what, behaviour) => {
  respond = behaviour;
  const failure = getMovieDetails(1).then(() => null, (err: unknown) => err);

  await until('the first request', () => requests === 1);
  await vi.advanceTimersByTimeAsync(10_000);
  await until('the first connection is closed', () => sockets.size === 0);

  await vi.advanceTimersByTimeAsync(1_000);
  await until('the second request', () => requests === 2);
  await vi.advanceTimersByTimeAsync(4_000);
  await until('the second connection is closed', () => sockets.size === 0);

  expect(await failure).toBeInstanceOf(TmdbTimeoutError);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requests).toBe(2);
});

it('a refusal whose body never ends is closed at once', async () => {
  respond = (res) => { res.writeHead(404, { 'Content-Length': 100 }); res.write('{'); };

  await expect(getMovieDetails(1)).rejects.toMatchObject({ name: 'TmdbHttpError', status: 404 });
  await until('the connection is closed', () => sockets.size === 0);
});

it('a whole answer leaves its connection to the next requests', async () => {
  respond = (res) => { res.setHeader('Content-Type', 'application/json'); res.end('{"id":1}'); };

  for (let i = 0; i < 10; i++) await expect(getMovieDetails(1)).resolves.toEqual({ id: 1 });

  // Node's fetch opens a second one when requests follow without a pause.
  expect(requests).toBe(10);
  expect(opened).toBeLessThanOrEqual(2);
});
