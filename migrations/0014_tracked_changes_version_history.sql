-- Tracked changes, range-anchored comments with suggestions, and document
-- version history. Mirror of the schema changes in src/lib/schema.ts.

ALTER TABLE "object_comment" ADD COLUMN "anchorStart" INTEGER;
ALTER TABLE "object_comment" ADD COLUMN "anchorEnd" INTEGER;
ALTER TABLE "object_comment" ADD COLUMN "anchorQuote" TEXT;
ALTER TABLE "object_comment" ADD COLUMN "suggestion" TEXT;

CREATE TABLE IF NOT EXISTS "document_version" (
  "id"                  TEXT PRIMARY KEY NOT NULL,
  "documentId"          TEXT NOT NULL,
  "projectId"           TEXT NOT NULL,
  "version"             INTEGER NOT NULL,
  "title"               TEXT NOT NULL,
  "content"             TEXT NOT NULL,
  "structure"           TEXT,
  "wordCount"           INTEGER NOT NULL DEFAULT 0,
  "authorId"            TEXT NOT NULL,
  "summary"             TEXT NOT NULL DEFAULT '',
  "restoredFromVersion" INTEGER,
  "createdAt"           TEXT NOT NULL,
  UNIQUE ("documentId", "version")
);
CREATE INDEX IF NOT EXISTS "idx_document_version_document" ON "document_version" ("documentId", "version" DESC);
