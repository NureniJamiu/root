-- Evidence Library tables (src/lib/library-store.ts, src/lib/blob-store.ts).
-- Mirror of the LIBRARY block in src/lib/schema.ts so D1 and local SQLite
-- (ensureSchema) create identical tables.

CREATE TABLE IF NOT EXISTS "library_entry" (
  "id"                 TEXT PRIMARY KEY NOT NULL,
  "userId"             TEXT NOT NULL,
  "contentState"       TEXT NOT NULL,            -- processing | full-text | metadata-only | failed
  "verificationStatus" TEXT NOT NULL,            -- verified | mismatch | unverified | incomplete | (pending)
  "origin"             TEXT NOT NULL,            -- researcher | ai | import
  "sourceQuality"      TEXT NOT NULL DEFAULT 'not-assessed',
  "metadata"           TEXT NOT NULL,            -- Publication_Metadata JSON
  "registryRecord"     TEXT,                     -- stored Scholarly_Registry record JSON
  "normalisedDoi"      TEXT,                      -- null when no DOI
  "normalisedTitle"    TEXT,
  "pubYear"            INTEGER,
  "originalKey"        TEXT,                      -- blob key, null until stored
  "originalMime"       TEXT,
  "originalSha256"     TEXT,                      -- hex; UNIQUE per user enforced below
  "pageNotes"          TEXT,                      -- not-extractable pages, >400-page note
  "createdAt"          TEXT NOT NULL,
  "updatedAt"          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_library_entry_user" ON "library_entry" ("userId", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "idx_library_entry_doi"  ON "library_entry" ("userId", "normalisedDoi");
CREATE INDEX IF NOT EXISTS "idx_library_entry_dup"  ON "library_entry" ("userId", "normalisedTitle", "pubYear");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_library_original_hash" ON "library_entry" ("userId", "originalSha256");

CREATE TABLE IF NOT EXISTS "paper_text" (
  "entryId"   TEXT NOT NULL,
  "version"   INTEGER NOT NULL,                  -- 1-based, monotonic
  "bodyKey"   TEXT NOT NULL,                     -- blob key for fullText
  "blocks"    TEXT NOT NULL,                     -- JSON: [{kind,page,start,end,extractable}]
  "length"    INTEGER NOT NULL,                  -- fullText length
  "pageCount" INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  PRIMARY KEY ("entryId", "version")
);

CREATE TABLE IF NOT EXISTS "evidence_item" (
  "id"           TEXT PRIMARY KEY NOT NULL,
  "entryId"      TEXT NOT NULL,
  "dimensionId"  TEXT NOT NULL,                  -- one of the 11 Dimension_Ids
  "text"         TEXT NOT NULL,
  "itemKind"     TEXT NOT NULL,                  -- stated | interpretation
  "confidence"   TEXT NOT NULL,                  -- supported | partially-supported | uncertain
  "reviewStatus" TEXT NOT NULL,                  -- candidate | accepted | verified | rejected
  "variableRole" TEXT,                           -- only for the variables dimension
  "derivesFrom"  TEXT,                           -- JSON array of stated item ids (interpretation)
  "anchor"       TEXT,                           -- Passage_Anchor JSON; null only in publication dim
  "provenance"   TEXT NOT NULL,                  -- Extracted_Provenance JSON
  "createdAt"    TEXT NOT NULL,
  "updatedAt"    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_evidence_item_entry" ON "evidence_item" ("entryId", "dimensionId");

CREATE TABLE IF NOT EXISTS "evidence_dimension" (  -- the per-dimension state; items live above
  "entryId"         TEXT NOT NULL,
  "dimensionId"     TEXT NOT NULL,
  "state"           TEXT NOT NULL,                -- pending|found|absent|not-extractable|not-applicable
  "reason"          TEXT,                          -- <=300 chars when absent/not-*
  "setByResearcher" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("entryId", "dimensionId")
);

CREATE TABLE IF NOT EXISTS "project_inclusion" (
  "projectId" TEXT NOT NULL,
  "entryId"   TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "status"    TEXT NOT NULL,                     -- candidate | accepted | rejected
  "origin"    TEXT NOT NULL,                     -- researcher | ai | import
  "relevance" TEXT NOT NULL DEFAULT 'not-assessed',
  "reason"    TEXT,                               -- AI-stated reason, plain text
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  PRIMARY KEY ("projectId", "entryId")            -- exactly one inclusion per project+entry
);
CREATE INDEX IF NOT EXISTS "idx_inclusion_entry" ON "project_inclusion" ("entryId");

CREATE TABLE IF NOT EXISTS "ingestion_job" (
  "id"             TEXT PRIMARY KEY NOT NULL,
  "entryId"        TEXT NOT NULL,
  "userId"         TEXT NOT NULL,
  "status"         TEXT NOT NULL,                -- queued | running | succeeded | failed
  "stage"          TEXT NOT NULL,                -- current Pipeline_Stage
  "stageDone"      TEXT NOT NULL,                -- JSON set of completed stages
  "failedStage"    TEXT,
  "reason"         TEXT,                         -- plain-language failure reason
  "leaseOwner"     TEXT,
  "leaseExpiresAt" TEXT,
  "stageStartedAt" TEXT,
  "createdAt"      TEXT NOT NULL,
  "updatedAt"      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_job_claim" ON "ingestion_job" ("status", "leaseExpiresAt");

CREATE TABLE IF NOT EXISTS "duplicate_dismissed" (  -- "not duplicates" pairs (Requirement 3.7)
  "userId" TEXT NOT NULL,
  "entryA" TEXT NOT NULL,                          -- ids sorted so the pair is canonical
  "entryB" TEXT NOT NULL,
  "titleA" TEXT NOT NULL, "yearA" INTEGER,         -- re-flag only if these change
  "titleB" TEXT NOT NULL, "yearB" INTEGER,
  PRIMARY KEY ("userId", "entryA", "entryB")
);

CREATE TABLE IF NOT EXISTS "dismissed_observation" (  -- Requirement 17.10
  "userId"      TEXT NOT NULL,
  "projectId"   TEXT NOT NULL,
  "key"         TEXT NOT NULL,                     -- stable per observation (ruleId+ids / ai key)
  "fingerprint" TEXT NOT NULL,                     -- of the concerned items; changes => re-show
  PRIMARY KEY ("projectId", "key")
);

-- Node-only fallback for blob bytes when there is no R2 binding; on Workers the
-- same keys go to R2 through the BlobStore interface.
CREATE TABLE IF NOT EXISTS "library_blob" (
  "userId" TEXT NOT NULL,
  "key"    TEXT NOT NULL,
  "mime"   TEXT NOT NULL,
  "bytes"  BLOB NOT NULL,
  PRIMARY KEY ("userId", "key")
);
