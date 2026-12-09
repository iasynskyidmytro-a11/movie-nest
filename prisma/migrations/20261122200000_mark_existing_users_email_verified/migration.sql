-- Data-only migration (no schema change).
--
-- Email confirmation is now required before a password account can sign
-- in (`lib/auth.ts` rejects `emailVerified IS NULL`). Accounts that
-- existed before the feature were never asked to confirm anything, so
-- they are treated as confirmed: without this every existing password
-- user would be locked out until they opened a link they were never sent.
--
-- From here on `emailVerified` is filled by the app itself:
--   - Google sign-up        -> set on creation
--   - password sign-up      -> NULL until the emailed link is confirmed
--   - password reset        -> set (the reset link proves mailbox control)
--
-- Idempotent via the IS NULL guard. Runs once per environment, before the
-- new code serves requests; on an empty database it is a no-op.
UPDATE "User"
   SET "emailVerified" = CURRENT_TIMESTAMP
 WHERE "emailVerified" IS NULL;
