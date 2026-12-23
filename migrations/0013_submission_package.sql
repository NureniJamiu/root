-- Versioned submission packages. Each row names the document revision and
-- content hash it was built from, with a snapshot for exact traceability.
-- Mirror of the SUBMISSIONS block in src/lib/schema.ts.

CREATE TABLE IF NOT EXISTS "submission_package" (
  "id"                  TEXT PRIMARY KEY NOT NULL,
  "projectId"           TEXT NOT NULL,
  "documentId"          TEXT NOT NULL,
  "userId"              TEXT NOT NULL,
  "version"             INTEGER NOT NULL,
  "documentRevision"    INTEGER NOT NULL,
  "contentHash"         TEXT NOT NULL,
  "venue"               TEXT NOT NULL,
  "formattingProfileId" TEXT,
  "anonymised"          INTEGER NOT NULL DEFAULT 1,
  "keywordsJson"        TEXT NOT NULL DEFAULT '[]',
  "snapshotJson"        TEXT NOT NULL,
  "createdAt"           TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_submission_package_version" ON "submission_package" ("documentId", "version");
CREATE INDEX IF NOT EXISTS "idx_submission_package_document" ON "submission_package" ("documentId", "version" DESC);
