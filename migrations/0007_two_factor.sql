-- Two-factor authentication (Better Auth's two-factor plugin): the per-user
-- toggle and the table holding an encrypted TOTP secret and backup codes.

ALTER TABLE "user" ADD COLUMN "twoFactorEnabled" INTEGER;

CREATE TABLE IF NOT EXISTS "twoFactor" (
  "id"                      TEXT PRIMARY KEY NOT NULL,
  "secret"                  TEXT NOT NULL,
  "backupCodes"             TEXT NOT NULL,
  "userId"                  TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "verified"                INTEGER,
  "failedVerificationCount" INTEGER,
  "lockedUntil"             TEXT
);
CREATE INDEX IF NOT EXISTS "twoFactor_secret_idx" ON "twoFactor" ("secret");
CREATE INDEX IF NOT EXISTS "twoFactor_userId_idx" ON "twoFactor" ("userId");
