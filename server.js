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

const fs = require('fs');
const http = require('http');
const path = require('path');
const util = require('util');

/** The header this server writes. The same name is in `lib/client-ip.ts` (a test keeps the two equal). */
const PEER_ADDRESS_HEADER = 'x-movienest-peer-address';

/** Set before Next.js starts: tells the app that it runs behind this file. */
const SERVER_MARK = Symbol.for('movienest.server');

/** Where the monitoring of the app is, once Next.js has started it: `lib/monitoring.ts`. */
const MONITOR = Symbol.for('movienest.monitoring');

/** How long requests in progress get to finish after a stop signal. */
const SHUTDOWN_GRACE_MS = 10000;

/**
 * What follows them has limits of its own, so that a stop always ends, after 14
 * seconds at the latest. The monitoring limits its last write itself, to 2 seconds:
 * the one here is for a monitoring that does not.
 */
const AFTER_ANSWER_MS = 500;
const LAST_WRITE_MS = 2500;
const CLOSE_APP_MS = 1000;

/**
 * A start that cannot work, in words written here: the only errors whose text
 * `startErrorMessage` prints. Their text never repeats what was found in an
 * option or a variable, because a secret can stand in the wrong place.
 */
class StartError extends Error {}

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
        else throw new StartError(`argument ${i + 1} is an unknown option (known: --dev, -p / --port, -H / --hostname)`);
    }
    const rawPort = options.port !== undefined ? options.port : (env.PORT || '3000');
    const port = Number(rawPort);
    if (!/^\d{1,5}$/.test(String(rawPort)) || port < 1 || port > 65535) {
        throw new StartError(`${options.port !== undefined ? 'the value of -p / --port' : 'PORT'} is not a port number from 1 to 65535`);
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

/** Every code that a call of the system can fail with, and those of a file that is missing from the installation. */
const ERROR_CODES = new Set([
    ...[...util.getSystemErrorMap().values()].map(([name]) => name),
    'MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_REQUIRE_ESM',
]);

/** The kind of an error for the log: a class of JavaScript itself, any other is an "Error", and a code that is on the list. Its text and a name of its own stay out. */
function errorKind(err) {
    try {
        if (!(err instanceof Error)) return 'unknown error';
        const { name, code } = err;
        const kind = typeof name === 'string' && /Error$/.test(name) && typeof globalThis[name] === 'function' ? name : 'Error';
        return ERROR_CODES.has(code) ? `${kind} ${code}` : kind;
    } catch {
        return 'unknown error';
    }
}

/** What was asked for, without the address: that can hold what a person searched for, or the secret of a link. */
function requestKind(req) {
    const method = http.METHODS.includes(req.method) ? req.method : 'non-standard';
    const url = String(req.url);
    const target = url.startsWith('/api/') ? 'the API' : url.startsWith('/_next/') ? 'a file of Next.js' : 'a page';
    return `${method} request for ${target}`;
}

/**
 * Whether Next.js would take the request for a call of a Server Action. The app
 * has none, and Next.js prints such a call whole, also with `quiet`: the header
 * as it was sent, and a stack with the paths of the server.
 *
 * The rule is the one of Next.js, except for a form in the URL encoding: Next.js
 * prints nothing about that, and NextAuth is called with it.
 */
function isServerActionCall(req) {
    if (req.method !== 'POST') return false;
    const type = req.headers['content-type'];
    return req.headers['next-action'] !== undefined || (type !== undefined && type.startsWith('multipart/form-data'));
}

/**
 * Asks the monitoring, when there is one. An error of its own changes nothing: neither
 * the answer nor the line of the log. `lib/monitoring.ts` does the same for the rest of
 * the app, and says once that the monitoring fails.
 */
function askMonitor(question, otherwise) {
    try {
        const monitor = globalThis[MONITOR];
        return monitor ? question(monitor) : otherwise;
    } catch {
        return otherwise;
    }
}

const countAnswer500 = () => askMonitor((monitor) => monitor.count('answers.500'));

/** Writes a line, unless the same one has been written often enough. */
function writeLine(line, log) {
    if (askMonitor((monitor) => monitor.line(line), true)) log(line);
}

/**
 * What the HTTP server calls for every request: stamp first, then Next.js.
 * `underWay` has the requests whose handling has not ended, for `installShutdown`.
 */
function createRequestListener(handle, log = console.error, underWay = new Set()) {
    return function onRequest(req, res) {
        if (isServerActionCall(req)) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Server Actions and multipart/form-data are not supported' }));
            return;
        }
        stampPeerAddress(req);
        const kind = requestKind(req);
        const handling = Promise.resolve()
            .then(() => handle(req, res))
            .then(() => {
                // Next.js is started with `quiet`. What fails before the code
                // of a route runs, such as a file missing from the build,
                // does not reach `onRequestError` either: without this line
                // the log would say nothing about it.
                if (res.statusCode !== 500) return;
                countAnswer500();
                writeLine(`[server] a ${kind} was answered with 500`, log);
            })
            .catch((err) => {
                // Next.js answers its own errors; this is for what it could
                // not. Only the kind of the error is written - no address,
                // no URL, no header.
                if (res.headersSent) {
                    // The visitor has the status already. The answer breaks off,
                    // and it is one with 500 only when that status says so.
                    if (res.statusCode === 500) countAnswer500();
                    writeLine(`[server] a request could not be handled after its answer had begun (${errorKind(err)})`, log);
                    res.destroy();
                    return;
                }
                countAnswer500();
                writeLine(`[server] a request could not be handled (${errorKind(err)})`, log);
                res.statusCode = 500;
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.end('Internal Server Error');
            });
        underWay.add(handling);
        const isOver = () => underWay.delete(handling);
        handling.then(isOver, isOver);
        // Next.js waits for ever with a file that the visitor has given up.
        res.once('close', () => { if (!res.writableFinished) isOver(); });
    };
}

/** Whether the work has ended within the time. Work that fails has ended as well. */
function endsWithin(ms, work) {
    let timer;
    const ended = Promise.resolve().then(work).then(() => true, () => true);
    const isLate = new Promise((resolve) => { timer = setTimeout(resolve, ms, false); });
    return Promise.race([ended, isLate]).finally(() => clearTimeout(timer));
}

/** No new connections; resolves when the last request has its answer. */
function closeServer(server) {
    return new Promise((resolve) => {
        // Again and again: a connection that is kept open after its answer holds the
        // server for seconds more, until the client or a time limit closes it.
        const idle = setInterval(() => server.closeIdleConnections(), 100);
        server.close(() => { clearInterval(idle); resolve(); });
        server.closeIdleConnections();
    });
}

/**
 * Stops the server in order, one step after the other:
 *
 * 1. `begin` tells the monitoring at once: it begins no work of its own any more, and
 *    goes on collecting what the requests in progress bring.
 * 2. No new connections; the requests in progress may finish within the grace period.
 * 3. `finish` writes what the monitoring has in memory, also when they did not.
 * 4. Next.js is closed, and the process ends with 0. It ends with 1 when the requests
 *    or Next.js took too long, and never because of the monitoring.
 *
 * Each step has its own time, and a second signal changes nothing. Returns the
 * function that does it (the signal handlers call it).
 */
function installShutdown(server, closeApp, {
    signals = ['SIGTERM', 'SIGINT'],
    graceMs = SHUTDOWN_GRACE_MS,
    lastWriteMs = LAST_WRITE_MS,
    closeAppMs = CLOSE_APP_MS,
    underWay = new Set(),
    exit = process.exit,
    log = console.log,
    begin = () => askMonitor((monitor) => monitor.beginStop()),
    finish = () => askMonitor((monitor) => monitor.stop()),
    on = (signal, handler) => process.on(signal, handler),
} = {}) {
    const seconds = (ms) => `${Math.round(ms / 1000)} s`;
    let stopping = false;
    async function stop(signal) {
        if (stopping) return;
        stopping = true;
        begin();
        log(`[server] ${signal}: no new connections; finishing the requests in progress`);
        const isAnswered = await endsWithin(graceMs, () => closeServer(server));
        // An error of a request can be reported, and its 500 counted, right after the answer.
        if (isAnswered) await endsWithin(AFTER_ANSWER_MS, () => Promise.all(underWay));
        else log(`[server] still busy after ${seconds(graceMs)} - stopping anyway`);
        await endsWithin(lastWriteMs, finish);
        if (!isAnswered) return exit(1);
        const isClosed = await endsWithin(closeAppMs, closeApp);
        if (!isClosed) log(`[server] Next.js was not closed within ${seconds(closeAppMs)} - stopping anyway`);
        exit(isClosed ? 0 : 1);
    }
    for (const signal of signals) on(signal, () => void stop(signal));
    return stop;
}

/** What a failed `listen` says, in words. The port has been checked: it is a number. */
function listenErrorMessage(err, port) {
    if (err && err.code === 'EADDRINUSE') {
        return `[server] port ${port} is already in use. Stop the other server, or start this one with another port: -p <port>`;
    }
    if (err && err.code === 'EACCES') return `[server] no permission to listen on port ${port}`;
    if (err && (err.code === 'EADDRNOTAVAIL' || err.code === 'ENOTFOUND')) {
        return `[server] the interface named by -H / --hostname or LISTEN_HOST is not one of this computer (${err.code})`;
    }
    return `[server] could not start listening (${errorKind(err)})`;
}

/** What a start that failed before `listen` says. */
function startErrorMessage(err, hasBuild) {
    if (err instanceof StartError) return `[server] could not start: ${err.message}`;
    const reason = hasBuild ? '' : ': there is no production build, run `npm run build` first';
    return `[server] could not start (${errorKind(err)})${reason}`;
}

async function main(argv = process.argv.slice(2)) {
    const options = readOptions(argv, process.env);
    // What `next dev` and `next start` do themselves: the mode decides
    // NODE_ENV, not the other way round.
    process.env.NODE_ENV = options.dev ? 'development' : 'production';
    globalThis[SERVER_MARK] = { peerAddressHeader: PEER_ADDRESS_HEADER };

    const next = require('next');
    const app = next({
        dev: options.dev,
        port: options.port,
        hostname: options.hostname || 'localhost',
        // Next.js prints an error of a route or a page whole, with the values
        // of a query in it. `onRequestError` in `instrumentation.ts` writes
        // the line instead. A failed start is printed all the same.
        quiet: !options.dev,
    });
    const underWay = new Set();
    const server = http.createServer(createRequestListener(app.getRequestHandler(), undefined, underWay));
    server.on('error', (err) => {
        console.error(listenErrorMessage(err, options.port));
        process.exit(1);
    });

    await app.prepare();
    // Fast Refresh talks to the dev server over a WebSocket.
    if (options.dev) server.on('upgrade', app.getUpgradeHandler());
    installShutdown(server, () => app.close(), { underWay });

    server.listen(options.port, options.hostname, () => {
        const mode = options.dev ? 'development' : 'production';
        const place = options.hostname
            ? `port ${options.port} of the interface that -H / --hostname or LISTEN_HOST names`
            : `http://localhost:${options.port}`;
        console.log(`> Movie Nest (${mode}) is ready on ${place}`);
    });
}

if (require.main === module) {
    main().catch((err) => {
        if (process.env.NODE_ENV === 'development' && !(err instanceof StartError)) {
            console.error('[server] could not start:', err);
        } else {
            const buildId = path.join(process.cwd(), process.env.NEXT_DIST_DIR || '.next', 'BUILD_ID');
            console.error(startErrorMessage(err, fs.existsSync(buildId)));
        }
        process.exit(1);
    });
}

module.exports = {
    PEER_ADDRESS_HEADER,
    SERVER_MARK,
    MONITOR,
    SHUTDOWN_GRACE_MS,
    readOptions,
    stampPeerAddress,
    createRequestListener,
    installShutdown,
    listenErrorMessage,
    startErrorMessage,
    main,
};
