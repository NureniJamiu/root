-- Research Document Studio tables: structured chapter/section trees,
-- block-anchored canvas regions, and institutional formatting profiles.
-- Mirror of the DOCUMENT_STUDIO block in src/lib/schema.ts.

CREATE TABLE IF NOT EXISTS "document_structure" (
  "documentId" TEXT PRIMARY KEY NOT NULL,
  "projectId"  TEXT NOT NULL,
  "userId"     TEXT NOT NULL,
  "structure"  TEXT NOT NULL,
  "updatedAt"  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_document_structure_project" ON "document_structure" ("projectId");

CREATE TABLE IF NOT EXISTS "document_region" (
  "documentId"      TEXT NOT NULL,
  "projectId"       TEXT NOT NULL,
  "regionId"        TEXT NOT NULL,
  "nodeId"          TEXT NOT NULL,
  "headingBlockId"  TEXT,
  "nodeFingerprint" TEXT NOT NULL,
  "ownership"       TEXT NOT NULL,
  PRIMARY KEY ("documentId", "regionId", "nodeId")
);
CREATE INDEX IF NOT EXISTS "idx_document_region_project" ON "document_region" ("projectId", "nodeId");

CREATE TABLE IF NOT EXISTS "formatting_profile" (
  "id"            TEXT PRIMARY KEY NOT NULL,
  "projectId"     TEXT NOT NULL,
  "userId"        TEXT NOT NULL,
  "name"          TEXT NOT NULL,
  "status"        TEXT NOT NULL,
  "sourceBlobKey" TEXT,
  "sourceName"    TEXT,
  "rulesJson"     TEXT NOT NULL,
  "anchorsJson"   TEXT NOT NULL,
  "createdAt"     TEXT NOT NULL,
  "updatedAt"     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_formatting_profile_project" ON "formatting_profile" ("projectId", "updatedAt" DESC);
