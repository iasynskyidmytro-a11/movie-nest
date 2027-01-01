import type { Instrumentation } from "next";
import { SettingError } from "@/lib/setting-error";

// `process.env.NEXT_PHASE` while `next build` runs (PHASE_PRODUCTION_BUILD
// in next/constants).
const BUILD_PHASE = "phase-production-build";

export async function register() {
    // Runs once at server startup (Node.js runtime only — not Edge).
    if (process.env.NEXT_RUNTIME !== "nodejs") return;
    // What follows stays in this function: the build for the Edge runtime leaves
    // out what stands behind the check above. A function of its own would be
    // taken in, with modules of Node.js that do not exist there.
    try {
        // Importing lib/env triggers all env validation; any missing required vars
        // throw immediately with a clear message before the server accepts requests.
        const env = await import("./lib/env");

        // What follows belongs to a running server only. A build must not
        // depend on the server's settings, must not open a database connection
        // and must not leave a timer behind.
        if (process.env.NEXT_PHASE === BUILD_PHASE) return;

        // The app's own address, which the origin check compares with. A wrong
        // one throws here, and nothing is served (see the next check).
        const { appOrigin } = await import("./lib/app-url");
        appOrigin();

        // The limiter's settings. A wrong one throws here: Next.js logs "Failed
        // to prepare server" with the message (it names the variable) and then
        // answers every request with a bare 500 - nothing is served with wrong
        // settings. The rules: `rateLimitConfig` in lib/env.ts.
        env.rateLimitConfig();

        // The limit on emails: a wrong one stops the serving the same way.
        if (env.mailDailyLimit() === 0) {
            console.warn("[mail-budget] MAIL_DAILY_LIMIT is 0: no email is sent");
        }

        // Whose word about a caller's network address is believed
        // (`readClientIpConfig` in lib/env.ts). A wrong setting stops the
        // serving the same way.
        const clientIp = await import("./lib/client-ip");
        clientIp.checkClientIpSetup();

        // The address of a connection is known only to `server.js`. A production
        // server started any other way (`next start`) could not tell one caller
        // from another, so it serves nothing rather than limit nobody. In
        // development the same mistake is not fatal: the requests limited per
        // address are refused and the log says why.
        if (process.env.NODE_ENV === "production" && !clientIp.startedThroughServer()) {
            throw new SettingError(
                "[server] start the app with `npm start` (node server.js), not with `next start`: " +
                "only server.js knows the network address of a connection",
            );
        }

        const { missingLandingImages } = await import("./lib/landing-images");
        const missingImages = missingLandingImages(env.LANDING_IMAGES);
        if (missingImages) console.warn(missingImages);
        const { missingGuideImages } = await import("./lib/guide-images");
        const missingInGuide = missingGuideImages(env.GUIDE_IMAGES);
        if (missingInGuide) console.warn(missingInGuide);

        // In development neither a commit nor the build says what runs.
        if (process.env.NODE_ENV !== "development") {
            if (env.appCommit() === null) {
                console.warn("[env] APP_COMMIT is not the id of a commit (7 to 40 hexadecimal digits) and is left out");
            }
            const { appVersion } = await import("./lib/app-version");
            const version = appVersion();
            console.log(`[server] version: ${version}`);
        }

        // Expired counters of the request limits are removed by a timer in this
        // process - one per process, however often this is reached.
        const { startRateLimitCleanup } = await import("./lib/rate-limit");
        startRateLimitCleanup();

        // Counters and incidents (docs/MONITORING.md). The app works without them,
        // so nothing here stops the start.
        if (process.env.NODE_ENV === "production") {
            try {
                (await import("./lib/monitoring/start")).startMonitoring();
            } catch (err) {
                const { logError } = await import("./lib/log-error");
                logError("[monitoring] could not be started", err);
            }
        }
    } catch (err) {
        // Next.js prints what is thrown here whole, with the paths of the
        // server in its stack, and serves nothing afterwards.
        if (process.env.NODE_ENV === "development") throw err;
        const { printableError } = await import("./lib/log-error");
        throw printableError(err);
    }
}

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/**
 * Next.js calls this for an error of a route or a page that our code did not
 * catch. In production the line written here is the only one that names it
 * (`quiet` in `server.js`); in development Next.js prints the error itself.
 *
 * `request.path` has the query string and `request.headers` the cookies:
 * neither is written. `routePath` is the pattern, such as `/api/item/[id]`.
 */
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
    if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV === "development") return;
    const { errorDigest, logError } = await import("./lib/log-error");
    const method = METHODS.includes(request.method) ? request.method : "other method";
    const digest = errorDigest(err);
    logError(
        `[request] ${method} ${context.routePath} failed (${context.routeType}${digest ? `, digest ${digest}` : ""})`,
        err,
        `[request] ${method} ${context.routePath} failed (${context.routeType})`,
    );
};
