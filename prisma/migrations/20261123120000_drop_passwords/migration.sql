-- Stage 3 of the passwordless work: accounts have no passwords.
--
-- Since stage 2 no application code reads or writes "User"."password" or
-- the "PasswordReset" table. This removes them from the database.
--
-- Irreversible: the stored password hashes are gone after this. Nothing else
-- is touched - no user row, no library row, no sign-in link.
--
-- No CASCADE on purpose: if anything else in the database depended on the
-- column or on the table, these statements fail instead of silently taking
-- it along.

-- DropForeignKey
ALTER TABLE "PasswordReset" DROP CONSTRAINT "PasswordReset_userId_fkey";

-- DropTable
DROP TABLE "PasswordReset";

-- AlterTable
ALTER TABLE "User" DROP COLUMN "password";
