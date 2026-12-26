import { TEST_USER_EMAIL_DOMAIN } from "@/lib/test-database-guard";

// What the stand, the configuration and the tests have to agree on.

/** The app is started with this address and takes changes from no other. Its build gets another one on purpose: stand.ts. */
export const APP_PORT = 3100;
export const APP_URL = `http://localhost:${APP_PORT}`;

/** The letters that the mail server of the stand has received, as a JSON list. */
export const OUTBOX_PORT = 3101;
export const OUTBOX_URL = `http://127.0.0.1:${OUTBOX_PORT}`;

/** The account that most tests share. Its library is put back before each of them (`resetLibrary`). */
export const MAIN_ACCOUNT = `e2e@${TEST_USER_EMAIL_DOMAIN}`;

/** Playwright empties this folder before every run. */
export const RESULTS_FOLDER = "test-results";
/** The cookies of the main account: written by `sign-in.setup.ts`, read by every test that does not say otherwise. */
export const SESSION_FILE = `${RESULTS_FOLDER}/session.json`;
