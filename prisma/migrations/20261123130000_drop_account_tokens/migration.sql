-- Google OAuth tokens are not stored any more.
--
-- The app only signs people in; it never calls a Google API on their
-- behalf, and nothing ever read these columns. Two of the existing rows
-- held an access token and an ID token from the sign-in that created them
-- (short-lived, long expired); no row held a refresh token.
--
-- Kept, untouched: "id", "userId", "type", "provider" and
-- "providerAccountId" - the Google account's permanent id ("sub"), which is
-- what a returning Google sign-in is matched on.
--
-- Irreversible for the token values. No CASCADE: if anything depended on
-- one of these columns the statement fails instead of taking it along.

-- AlterTable
ALTER TABLE "Account" DROP COLUMN "access_token",
DROP COLUMN "expires_at",
DROP COLUMN "id_token",
DROP COLUMN "oauth_token",
DROP COLUMN "oauth_token_secret",
DROP COLUMN "refresh_token",
DROP COLUMN "scope",
DROP COLUMN "session_state",
DROP COLUMN "token_type";
