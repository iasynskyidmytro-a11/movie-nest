import { spawn, type ChildProcess } from "child_process";
import { randomBytes } from "crypto";
import fs from "fs";
import http from "http";
import path from "path";
import { parse } from "dotenv";
import { LANDING_IMAGE_NAMES } from "@/lib/landing-images";
import { removeTestCertificate, startTlsSmtp, testCertificate } from "../helpers/smtp-tls-stub";
import { APP_PORT, APP_URL, OUTBOX_PORT, RESULTS_FOLDER } from "./addresses";
import { fillCatalogue } from "./catalogue";
import { createE2eDatabase, e2eDatabaseUrl } from "./database";

/**
 * Everything the browser tests run against, started by Playwright
 * (`webServer` in playwright.config.mts): a database, a mail server that
 * delivers nothing, and a production build of the app behind `server.js`.
 *
 * In this order and in one process, because Playwright starts its web servers
 * before its global setup: a database prepared there would come too late.
 */

/** In the folder that Git, ESLint and Knip leave out already; the usual build beside it stays as it is. */
const BUILD_FOLDER = ".next/e2e";

let child: ChildProcess | undefined;

function stop(code: number): never {
    child?.kill("SIGKILL");
    process.exit(code);
}

/** The variables of the app. No value of the developer's own environment files gets in. */
function appEnvironment(certificate: string, mailPort: number): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    // Next.js and Prisma read these files by themselves, and both leave a
    // variable alone that is set already - also one that is set to nothing.
    for (const file of fs.readdirSync(".")) {
        if (!/^\.env($|\.)/.test(file) || file.endsWith(".example")) continue;
        for (const name of Object.keys(parse(fs.readFileSync(file)))) env[name] = "";
    }
    return {
        ...env,
        NEXT_DIST_DIR:         BUILD_FOLDER,
        NEXT_TELEMETRY_DISABLED: "1",
        DATABASE_URL:          e2eDatabaseUrl(),
        DIRECT_URL:            e2eDatabaseUrl(),
        NEXTAUTH_URL:          APP_URL,
        NEXT_PUBLIC_APP_URL:   APP_URL,
        // New in every run: a cookie that outlives the run is worth nothing.
        NEXTAUTH_SECRET:       randomBytes(32).toString("hex"),
        RATE_LIMIT_STORE:      "postgres",
        RATE_LIMIT_KEY_SECRET: randomBytes(32).toString("hex"),
        CLIENT_IP_TRUST:       "none",
        MAIL_DAILY_LIMIT:      "1000",
        GOOGLE_CLIENT_ID:      "not-a-real-client",
        GOOGLE_CLIENT_SECRET:  "not-a-real-secret",
        SMTP_HOST:             "localhost",
        SMTP_PORT:             String(mailPort),
        SMTP_USER:             "e2e",
        SMTP_PASS:             "smtp-password-of-the-test",
        FROM_EMAIL:            "e2e@db-test.invalid",
        NODE_EXTRA_CA_CERTS:   certificate,
        // Without a token `lib/tmdb.ts` stops before it sends anything.
        TMDB_API_TOKEN:        "",
        // Made-up files: the browser gets each of them from `keepInside` (test.ts).
        LANDING_IMAGES:        LANDING_IMAGE_NAMES.map((name, i) => `${name} file${i}.jpg`).join("\n"),
    };
}

/** `next build`. What it printed is shown only when it failed. */
async function build(env: NodeJS.ProcessEnv): Promise<void> {
    const next = spawn(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), "build"], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
    });
    child = next;
    let output = "";
    next.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    next.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    const code = await new Promise<number | null>((resolve) => next.on("close", resolve));
    if (code !== 0) throw new Error(`next build failed:\n${output}`);
}

async function main(): Promise<void> {
    // Playwright ends this process with everything it has started. When
    // Playwright itself is killed, the pipe it holds is closed.
    process.stdin.on("close", () => stop(1)).resume();

    await createE2eDatabase();
    await fillCatalogue();

    const mail = await startTlsSmtp("starttls");
    const certificate = path.resolve(RESULTS_FOLDER, "mail-server.pem");
    fs.mkdirSync(RESULTS_FOLDER, { recursive: true });
    fs.copyFileSync(testCertificate().file, certificate);
    removeTestCertificate();
    http.createServer((_request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(mail.connections.flatMap(({ message }) => (message ? [message.text] : []))));
    }).listen(OUTBOX_PORT, "127.0.0.1");

    const env = appEnvironment(certificate, mail.port);
    // Another address than the one the server is started with. Next.js writes a
    // `NEXT_PUBLIC_` variable into the code when it builds; the origin check has
    // to compare with the address of the start, or no sign-in here succeeds.
    await build({ ...env, NEXT_PUBLIC_APP_URL: "https://address-of-the-build.invalid" });

    child = spawn(process.execPath, ["server.js", "-p", String(APP_PORT), "-H", "localhost"], {
        env,
        stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("exit", (code) => process.exit(code ?? 1));
}

main().catch((error: unknown) => {
    console.error(`[e2e] the stand did not start: ${error instanceof Error ? error.message : String(error)}`);
    stop(1);
});
