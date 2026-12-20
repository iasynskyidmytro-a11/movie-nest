'use strict';

/**
 * The HTTP server of Movie Nest: `npm run dev` and `npm start` both run this
 * file. It is a Next.js custom server - the documented way to start Next.js
 * from your own code (Next.js docs, "How to set up a custom server"). Only
 * public APIs are used: `http.createServer` and `req.socket.remoteAddress`
 * of Node.js, `next()`, `getRequestHandler()` and `getUpgradeHandler()` of
 * Next.js. Nothing inside Node.js or Next.js is replaced or patched.
 *
 * Why the app has a server of its own at all: code inside Next.js (a route
 * handler, the sign-in callback) cannot see the network address a request
 * really came from - only headers, and every header can be sent by the
 * client. This file owns the HTTP server, so it knows the address of the
 * connection, and it hands that address on in ONE header that it writes on
 * every request, whatever the client sent under that name
 * (`stampPeerAddress`). `lib/client-ip.ts` is the only reader. The address
 * is used for the request limits and for nothing else: it is not logged
 * and not stored.
 *
 *   node server.js --dev     development (in place of `next dev`)
 *   node server.js           production  (in place of `next start`)
 *
 * Port: `-p 3001`, `--port 3001` or PORT; 3000 otherwise. Unlike `next
 * dev`, a busy port is an error here - no other port is picked silently.
 * Interface: `-H` / `--hostname` or LISTEN_HOST; all interfaces otherwise.
 *
 * `next build` does not use this file. Because of it the build must NOT be
 * switched to `output: "standalone"`: Next.js cannot combine that mode with
 * a custom server (same page of its docs).
 */

const http = require('http');

/** The header this server writes. The same name is in `lib/client-ip.ts` (a test keeps the two equal). */
const PEER_ADDRESS_HEADER = 'x-movienest-peer-address';

/** Set before Next.js starts: tells the app that it runs behind this file. */
const SERVER_MARK = Symbol.for('movienest.server');

/** How long requests in progress get to finish after a stop signal. */
const SHUTDOWN_GRACE_MS = 10000;

/** The options of one start. Throws on a port that is not one. */
function readOptions(argv, env) {
    const options = { dev: false, port: undefined, hostname: undefined };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--dev') options.dev = true;
        else if (arg === '-p' || arg === '--port') options.port = argv[++i] === undefined ? '' : argv[i];
        else if (arg.startsWith('--port=')) options.port = arg.slice('--port='.length);
        else if (arg === '-H' || arg === '--hostname') options.hostname = argv[++i];
        else if (arg.startsWith('--hostname=')) options.hostname = arg.slice('--hostname='.length);
        else throw new Error(`unknown option "${arg}" (known: --dev, -p / --port, -H / --hostname)`);
    }
    const rawPort = options.port !== undefined ? options.port : (env.PORT || '3000');
    const port = Number(rawPort);
    if (!/^\d{1,5}$/.test(String(rawPort)) || port < 1 || port > 65535) {
        throw new Error(`"${rawPort}" is not a port number`);
    }
    const hostname = options.hostname !== undefined ? options.hostname : (env.LISTEN_HOST || undefined);
    return { dev: options.dev, port, hostname };
}

/**
 * Writes the address of the connection onto the request - always, and as
 * the ONLY value of that header in the parsed headers, which is what
 * Next.js and the app read. Whatever the client sent under that name is
 * replaced: one line, several lines (they arrive joined into one value) or
 * another spelling of the name (Node.js lower-cases every name). An empty
 * value means the connection is already gone.
 *
 * `req.rawHeaders`, the unparsed list, is left as it arrived: Node.js
 * builds the parsed headers from it by a count taken earlier, so changing
 * it here would be the kind of interference this file avoids - and nothing
 * in Next.js reads it.
 */
function stampPeerAddress(req) {
    const address = (req.socket && req.socket.remoteAddress) || '';
    req.headers[PEER_ADDRESS_HEADER] = address;
    // The same headers with every value as a list (a second view Node.js keeps).
    if (req.headersDistinct) req.headersDistinct[PEER_ADDRESS_HEADER] = [address];
    return address;
}

/** What the HTTP server calls for every request: stamp first, then Next.js. */
function createRequestListener(handle, log = console.error) {
    return function onRequest(req, res) {
        stampPeerAddress(req);
        Promise.resolve()
            .then(() => handle(req, res))
            .catch((err) => {
                // Next.js answers its own errors; this is for what it could
                // not. Only the kind of the error is written - no address,
                // no URL, no header.
                log(`[server] a request could not be handled (${(err && err.name) || 'unknown error'})`);
                if (res.headersSent) {
                    res.destroy();
                    return;
                }
                res.statusCode = 500;
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.end('Internal Server Error');
            });
    };
}

/**
 * Stops the server in order: no new connections, the requests in progress
 * may finish, idle keep-alive connections are closed, then Next.js is
 * closed and the process ends with 0. If that takes longer than the grace
 * period the process ends with 1. A second signal changes nothing.
 * Returns the function that does it (the signal handlers call it).
 */
function installShutdown(server, closeApp, {
    signals = ['SIGTERM', 'SIGINT'],
    graceMs = SHUTDOWN_GRACE_MS,
    exit = process.exit,
    log = console.log,
    on = (signal, handler) => process.on(signal, handler),
} = {}) {
    let stopping = false;
    function stop(signal) {
        if (stopping) return;
        stopping = true;
        log(`[server] ${signal}: no new connections; finishing the requests in progress`);
        const forced = setTimeout(() => {
            log(`[server] still busy after ${Math.round(graceMs / 1000)} s - stopping anyway`);
            exit(1);
        }, graceMs);
        if (typeof forced.unref === 'function') forced.unref();
        server.close(() => {
            Promise.resolve()
                .then(() => closeApp())
                .catch(() => {})
                .then(() => { clearTimeout(forced); exit(0); });
        });
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    }
    for (const signal of signals) on(signal, () => stop(signal));
    return stop;
}

/** What a failed `listen` says, in words. */
function listenErrorMessage(err, port) {
    if (err && err.code === 'EADDRINUSE') {
        return `[server] port ${port} is already in use. Stop the other server, or start this one with another port: -p <port>`;
    }
    if (err && err.code === 'EACCES') return `[server] no permission to listen on port ${port}`;
    return `[server] could not start listening (${(err && (err.code || err.name)) || 'unknown error'})`;
}

async function main(argv = process.argv.slice(2)) {
    const options = readOptions(argv, process.env);
    // What `next dev` and `next start` do themselves: the mode decides
    // NODE_ENV, not the other way round.
    process.env.NODE_ENV = options.dev ? 'development' : 'production';
    globalThis[SERVER_MARK] = { peerAddressHeader: PEER_ADDRESS_HEADER };

    const next = require('next');
    const app = next({ dev: options.dev, port: options.port, hostname: options.hostname || 'localhost' });
    const server = http.createServer(createRequestListener(app.getRequestHandler()));
    server.on('error', (err) => {
        console.error(listenErrorMessage(err, options.port));
        process.exit(1);
    });

    await app.prepare();
    // Fast Refresh talks to the dev server over a WebSocket.
    if (options.dev) server.on('upgrade', app.getUpgradeHandler());
    installShutdown(server, () => app.close());

    server.listen(options.port, options.hostname, () => {
        const mode = options.dev ? 'development' : 'production';
        console.log(`> Movie Nest (${mode}) is ready on http://${options.hostname || 'localhost'}:${options.port}`);
    });
}

if (require.main === module) {
    main().catch((err) => {
        console.error(`[server] could not start: ${(err && err.message) || err}`);
        process.exit(1);
    });
}

module.exports = {
    PEER_ADDRESS_HEADER,
    SERVER_MARK,
    SHUTDOWN_GRACE_MS,
    readOptions,
    stampPeerAddress,
    createRequestListener,
    installShutdown,
    listenErrorMessage,
    main,
};
