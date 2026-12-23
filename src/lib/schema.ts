/**
 * Every table Root stores, in one place.
 *
 * A local SQLite file gets them on start-up (`ensureSchema`); Cloudflare D1
 * gets them from the files in `migrations/`, applied in order by
 * `wrangler d1 migrations apply`. `0001_init.sql` is this SQL as first
 * deployed (`npm run db:migration` rewrites it, which is only safe before
 * the first deploy). After that, change a table here and in a new numbered
 * migration file; a test checks that the migrations add up to this schema.
 */

import type Database from 'better-sqlite3';

/** Better Auth's tables (users, sessions, accounts, reset tokens, rate limits). */
const AUTH = `
CREATE TABLE IF NOT EXISTS "user" (
  "id"            TEXT PRIMARY KEY NOT NULL,
  "name"          TEXT NOT NULL,
  "email"         TEXT NOT NULL UNIQUE,
  "emailVerified" INTEGER NOT NULL DEFAULT 0,
  "image"         TEXT,
  "createdAt"     TEXT NOT NULL,
  "updatedAt"     TEXT NOT NULL,
  "twoFactorEnabled" INTEGER
);

CREATE TABLE IF NOT EXISTS "session" (
  "id"         TEXT PRIMARY KEY NOT NULL,
  "expiresAt"  TEXT NOT NULL,
  "token"      TEXT NOT NULL UNIQUE,
  "createdAt"  TEXT NOT NULL,
  "updatedAt"  TEXT NOT NULL,
  "ipAddress"  TEXT,
  "userAgent"  TEXT,
  "userId"     TEXT NOT NULL REFERENCES "user"("id")
);
CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId");

CREATE TABLE IF NOT EXISTS "account" (
  "id"                     TEXT PRIMARY KEY NOT NULL,
  "accountId"              TEXT NOT NULL,
  "providerId"             TEXT NOT NULL,
  "userId"                 TEXT NOT NULL REFERENCES "user"("id"),
  "accessToken"            TEXT,
  "refreshToken"           TEXT,
  "idToken"                TEXT,
  "accessTokenExpiresAt"   TEXT,
  "refreshTokenExpiresAt"  TEXT,
  "scope"                  TEXT,
  "password"               TEXT,
  "createdAt"              TEXT NOT NULL,
  "updatedAt"              TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" ("userId");

CREATE TABLE IF NOT EXISTS "verification" (
  "id"         TEXT PRIMARY KEY NOT NULL,
  "identifier" TEXT NOT NULL,
  "value"      TEXT NOT NULL,
  "expiresAt"  TEXT NOT NULL,
  "createdAt"  TEXT,
  "updatedAt"  TEXT
);
CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier");

CREATE TABLE IF NOT EXISTS "rateLimit" (
  "id"          TEXT PRIMARY KEY NOT NULL,
  "key"         TEXT NOT NULL UNIQUE,
  "count"       INTEGER NOT NULL,
  "lastRequest" INTEGER NOT NULL
);

-- Better Auth's two-factor plugin: one TOTP secret and encrypted backup codes per user.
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
`;

/** Projects (canvases) and the images on their cards. */
const PROJECTS = `
CREATE TABLE IF NOT EXISTS "project" (
  "id"          TEXT PRIMARY KEY NOT NULL,
  "userId"      TEXT NOT NULL,
  "title"       TEXT NOT NULL,
  "canvas"      TEXT NOT NULL,
  "nodeCount"   INTEGER NOT NULL DEFAULT 0,
  "createdAt"   TEXT NOT NULL,
  "updatedAt"   TEXT NOT NULL,
  "deletedAt"   TEXT,
  "purgeAfter"  TEXT
);
CREATE INDEX IF NOT EXISTS "idx_project_userId_updatedAt" ON "project" ("userId", "updatedAt" DESC);

-- dataUrl is '' when the image itself is in blob storage (R2).
CREATE TABLE IF NOT EXISTS "project_image" (
  "projectId" TEXT NOT NULL,
  "id"        TEXT NOT NULL,
  "dataUrl"   TEXT NOT NULL,
  PRIMARY KEY ("projectId", "id")
);
`;

/** Research documents, what they link to, and the images pasted into them. */
const DOCUMENTS = `
CREATE TABLE IF NOT EXISTS "document" (
  "id"            TEXT PRIMARY KEY NOT NULL,
  "projectId"     TEXT NOT NULL,
  "userId"        TEXT NOT NULL,
  "title"         TEXT NOT NULL,
  "content"       TEXT NOT NULL,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  "revision"      INTEGER NOT NULL DEFAULT 1,
  "wordCount"     INTEGER NOT NULL DEFAULT 0,
  "createdAt"     TEXT NOT NULL,
  "updatedAt"     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_document_project" ON "document" ("projectId", "updatedAt" DESC);

CREATE TABLE IF NOT EXISTS "document_link" (
  "documentId" TEXT NOT NULL,
  "projectId"  TEXT NOT NULL,
  "nodeId"     TEXT NOT NULL,
  "kind"       TEXT NOT NULL,
  PRIMARY KEY ("documentId", "nodeId", "kind")
);
CREATE INDEX IF NOT EXISTS "idx_document_link_project" ON "document_link" ("projectId");

-- bytes is empty when the image itself is in blob storage (R2).
CREATE TABLE IF NOT EXISTS "project_asset" (
  "projectId" TEXT NOT NULL,
  "id"        TEXT NOT NULL,
  "mime"      TEXT NOT NULL,
  "bytes"     BLOB NOT NULL,
  "createdAt" TEXT NOT NULL,
  PRIMARY KEY ("projectId", "id")
);
`;

/** What the AI layer remembers per person (see `ai/ai-store.ts`). */
const AI = `
CREATE TABLE IF NOT EXISTS "ai_usage" (
  "id"           TEXT PRIMARY KEY NOT NULL,
  "userId"       TEXT NOT NULL,
  "feature"      TEXT NOT NULL,
  "provider"     TEXT NOT NULL,
  "model"        TEXT NOT NULL,
  "inputTokens"  INTEGER NOT NULL DEFAULT 0,
  "outputTokens" INTEGER NOT NULL DEFAULT 0,
  "costMicros"   INTEGER,
  "ownKey"       INTEGER NOT NULL DEFAULT 0,
  "createdAt"    TEXT NOT NULL,
  "projectId"    TEXT
);
CREATE INDEX IF NOT EXISTS "idx_ai_usage_userId_createdAt" ON "ai_usage" ("userId", "createdAt");

CREATE TABLE IF NOT EXISTS "ai_user_settings" (
  "userId"  TEXT PRIMARY KEY NOT NULL,
  "modelId" TEXT
);

CREATE TABLE IF NOT EXISTS "ai_user_key" (
  "userId"     TEXT NOT NULL,
  "provider"   TEXT NOT NULL,
  "ciphertext" TEXT NOT NULL,
  "iv"         TEXT NOT NULL,
  "last4"      TEXT NOT NULL,
  "updatedAt"  TEXT NOT NULL,
  PRIMARY KEY ("userId", "provider")
);

CREATE TABLE IF NOT EXISTS "ai_feedback" (
  "id"        TEXT PRIMARY KEY NOT NULL,
  "userId"    TEXT NOT NULL,
  "feature"   TEXT NOT NULL,
  "offered"   INTEGER NOT NULL,
  "accepted"  INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_ai_feedback_userId_createdAt" ON "ai_feedback" ("userId", "createdAt");

CREATE TABLE IF NOT EXISTS "user_plan" (
  "userId"    TEXT PRIMARY KEY NOT NULL,
  "plan"      TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
`;

/** Stripe customers and subscriptions (see `billing/billing-store.ts`). */
const BILLING = `
CREATE TABLE IF NOT EXISTS "billing_account" (
  "userId"            TEXT PRIMARY KEY NOT NULL,
  "customerId"        TEXT NOT NULL UNIQUE,
  "subscriptionId"    TEXT,
  "status"            TEXT,
  "periodEnd"         TEXT,
  "cancelAtPeriodEnd" INTEGER NOT NULL DEFAULT 0,
  "updatedAt"         TEXT NOT NULL
);
`;

/** The project search index (see `ai/search-index.ts`). */
const SEARCH = `
CREATE TABLE IF NOT EXISTS "ai_chunk" (
  "rowid"      INTEGER PRIMARY KEY,
  "userId"     TEXT NOT NULL,
  "projectId"  TEXT NOT NULL,
  "key"        TEXT NOT NULL,
  "source"     TEXT NOT NULL,
  "title"      TEXT NOT NULL,
  "text"       TEXT NOT NULL,
  "ideaIds"    TEXT NOT NULL,
  "hash"       TEXT NOT NULL,
  "embedModel" TEXT,
  "embedding"  BLOB,
  "updatedAt"  TEXT NOT NULL,
  UNIQUE ("projectId", "key")
);

CREATE VIRTUAL TABLE IF NOT EXISTS "ai_chunk_fts" USING fts5(
  "title", "text", content='ai_chunk', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS "ai_chunk_ai" AFTER INSERT ON "ai_chunk" BEGIN
  INSERT INTO "ai_chunk_fts" ("rowid", "title", "text") VALUES (new."rowid", new."title", new."text");
END;
CREATE TRIGGER IF NOT EXISTS "ai_chunk_ad" AFTER DELETE ON "ai_chunk" BEGIN
  INSERT INTO "ai_chunk_fts" ("ai_chunk_fts", "rowid", "title", "text") VALUES ('delete', old."rowid", old."title", old."text");
END;
CREATE TRIGGER IF NOT EXISTS "ai_chunk_au" AFTER UPDATE OF "title", "text" ON "ai_chunk" BEGIN
  INSERT INTO "ai_chunk_fts" ("ai_chunk_fts", "rowid", "title", "text") VALUES ('delete', old."rowid", old."title", old."text");
  INSERT INTO "ai_chunk_fts" ("rowid", "title", "text") VALUES (new."rowid", new."title", new."text");
END;
`;

/**
 * The Evidence Library: entries, their extracted paper text, evidence records,
 * per-project inclusions, the ingestion job queue, and the "not duplicates" /
 * dismissed-observation ledgers (see `src/lib/library-store.ts`). Paper_Text
 * bodies and Original_File bytes live in blob storage (R2), or in the Node-only
 * `library_blob` table when no R2 binding is present.
 */
const LIBRARY = `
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
  PRIMARY KEY ("userId", "projectId", "key")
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
`;

/** Research Document Studio tables (mirrored in `migrations/0004_document_studio.sql`). */
const DOCUMENT_STUDIO = `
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
`;

/** Collaboration and governance: members, grants, comments, history and retention. */
const COLLABORATION = `
CREATE TABLE IF NOT EXISTS "project_member" (
  "projectId" TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "role"      TEXT NOT NULL,                       -- editor | reviewer | supervisor | viewer
  "scopeKind" TEXT NOT NULL DEFAULT 'project',     -- project | objects
  "invitedBy" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  PRIMARY KEY ("projectId", "userId")
);
CREATE INDEX IF NOT EXISTS "idx_project_member_user" ON "project_member" ("userId");

CREATE TABLE IF NOT EXISTS "project_invite" (
  "id"         TEXT PRIMARY KEY NOT NULL,
  "projectId"  TEXT NOT NULL,
  "email"      TEXT NOT NULL,                      -- lower-cased
  "role"       TEXT NOT NULL,                      -- editor | reviewer | supervisor | viewer
  "scopeKind"  TEXT NOT NULL DEFAULT 'project',    -- project | objects
  "tokenHash"  TEXT NOT NULL UNIQUE,               -- SHA-256 of the emailed token
  "invitedBy"  TEXT NOT NULL,
  "expiresAt"  TEXT NOT NULL,
  "scopeJson"  TEXT,                               -- JSON targets when scopeKind = 'objects'
  "acceptedAt" TEXT,
  "revokedAt"  TEXT,
  "createdAt"  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_project_invite_project" ON "project_invite" ("projectId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "object_grant" (
  "projectId"  TEXT NOT NULL,
  "userId"     TEXT NOT NULL,
  "objectKind" TEXT NOT NULL,                      -- node | document | library-entry
  "objectId"   TEXT NOT NULL,
  "capability" TEXT NOT NULL,                      -- view | comment | edit
  "grantedBy"  TEXT NOT NULL,
  "createdAt"  TEXT NOT NULL,
  PRIMARY KEY ("projectId", "userId", "objectKind", "objectId", "capability")
);
CREATE INDEX IF NOT EXISTS "idx_object_grant_user" ON "object_grant" ("projectId", "userId");

CREATE TABLE IF NOT EXISTS "object_comment" (
  "id"                TEXT PRIMARY KEY NOT NULL,
  "projectId"         TEXT NOT NULL,
  "objectKind"        TEXT NOT NULL,               -- node | document | library-entry
  "objectId"          TEXT NOT NULL,
  "parentId"          TEXT,                        -- one reply level
  "authorId"          TEXT NOT NULL,
  "body"              TEXT NOT NULL,
  "objectFingerprint" TEXT NOT NULL,               -- semantic hash at comment time
  "objectSnapshot"    TEXT NOT NULL,               -- compact JSON of the object at comment time
  "status"            TEXT NOT NULL,               -- open | resolved
  "resolvedBy"        TEXT,
  "resolvedAt"        TEXT,
  "deletedAt"         TEXT,                        -- tombstone: body withheld, replies kept
  "deletedBy"         TEXT,
  "anchorStart"       INTEGER,                     -- text range anchor start (ProseMirror position)
  "anchorEnd"         INTEGER,                     -- text range anchor end
  "anchorQuote"       TEXT,                        -- quoted text the anchor pointed at
  "suggestion"        TEXT,                        -- optional proposed replacement text
  "createdAt"         TEXT NOT NULL,
  "updatedAt"         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_object_comment_target" ON "object_comment" ("projectId", "objectKind", "objectId", "createdAt");
CREATE INDEX IF NOT EXISTS "idx_object_comment_project" ON "object_comment" ("projectId", "status", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "change_event" (
  "id"         TEXT PRIMARY KEY NOT NULL,
  "projectId"  TEXT NOT NULL,
  "actorId"    TEXT,
  "actorKind"  TEXT NOT NULL,                      -- researcher | editor | viewer | supervisor | ai | system
  "action"     TEXT NOT NULL,
  "objectKind" TEXT,
  "objectId"   TEXT,
  "beforeHash" TEXT,
  "afterHash"  TEXT,
  "summary"    TEXT NOT NULL,
  "metadata"   TEXT,                               -- JSON: changed fields, feature, model, counts
  "at"         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_change_event_project" ON "change_event" ("projectId", "at" DESC);
CREATE INDEX IF NOT EXISTS "idx_change_event_object" ON "change_event" ("projectId", "objectKind", "objectId", "at" DESC);

CREATE TABLE IF NOT EXISTS "project_snapshot" (
  "projectId" TEXT NOT NULL,
  "version"   INTEGER NOT NULL,
  "blobKey"   TEXT NOT NULL,
  "summary"   TEXT NOT NULL,
  "actorId"   TEXT NOT NULL,
  "byteSize"  INTEGER NOT NULL,
  "createdAt" TEXT NOT NULL,
  PRIMARY KEY ("projectId", "version")
);
CREATE INDEX IF NOT EXISTS "idx_project_snapshot_project" ON "project_snapshot" ("projectId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "document_snapshot" (
  "documentId" TEXT NOT NULL,
  "version"    INTEGER NOT NULL,
  "blobKey"    TEXT NOT NULL,
  "actorId"    TEXT NOT NULL,
  "byteSize"   INTEGER NOT NULL,
  "createdAt"  TEXT NOT NULL,
  PRIMARY KEY ("documentId", "version")
);
CREATE INDEX IF NOT EXISTS "idx_document_snapshot_document" ON "document_snapshot" ("documentId", "createdAt" DESC);

-- Version history for research documents. Restoring an old version copies it
-- into a new document revision and appends a new row here; rows are never changed.
CREATE TABLE IF NOT EXISTS "document_version" (
  "id"                 TEXT PRIMARY KEY NOT NULL,
  "documentId"         TEXT NOT NULL,
  "projectId"          TEXT NOT NULL,
  "version"            INTEGER NOT NULL,
  "title"              TEXT NOT NULL,
  "content"            TEXT NOT NULL,
  "structure"          TEXT,
  "wordCount"          INTEGER NOT NULL DEFAULT 0,
  "authorId"           TEXT NOT NULL,
  "summary"            TEXT NOT NULL DEFAULT '',
  "restoredFromVersion" INTEGER,
  "createdAt"          TEXT NOT NULL,
  UNIQUE ("documentId", "version")
);
CREATE INDEX IF NOT EXISTS "idx_document_version_document" ON "document_version" ("documentId", "version" DESC);

CREATE TABLE IF NOT EXISTS "project_seen" (
  "projectId"  TEXT NOT NULL,
  "userId"     TEXT NOT NULL,
  "lastSeenAt" TEXT NOT NULL,
  PRIMARY KEY ("projectId", "userId")
);

CREATE TABLE IF NOT EXISTS "erasure_event" (
  "id"          TEXT PRIMARY KEY NOT NULL,
  "subjectHash" TEXT NOT NULL,
  "scope"       TEXT NOT NULL,                     -- project | account
  "projectId"   TEXT,
  "at"          TEXT NOT NULL,
  "reason"      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_erasure_event_at" ON "erasure_event" ("at" DESC);
`;

/** Data workspace: immutable datasets, versioned working copies, mappings and quality flags. */
const DATA_WORKSPACE = `
CREATE TABLE IF NOT EXISTS "data_set" (
  "id"                TEXT PRIMARY KEY NOT NULL,
  "projectId"         TEXT NOT NULL,
  "userId"            TEXT NOT NULL,
  "title"             TEXT NOT NULL,
  "description"       TEXT NOT NULL DEFAULT '',
  "kind"              TEXT NOT NULL,
  "sourceFormat"      TEXT NOT NULL,
  "sourceFileName"    TEXT NOT NULL,
  "sourceMime"        TEXT NOT NULL,
  "sourceByteSize"    INTEGER NOT NULL,
  "sourceSha256"      TEXT NOT NULL,
  "sourceBlobKey"     TEXT NOT NULL,
  "instrumentNodeId"  TEXT NOT NULL,
  "objectiveNodeIds"  TEXT NOT NULL,
  "createdAt"         TEXT NOT NULL,
  "updatedAt"         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_data_set_project" ON "data_set" ("projectId", "updatedAt" DESC);

CREATE TABLE IF NOT EXISTS "dataset_version" (
  "id"                    TEXT PRIMARY KEY NOT NULL,
  "datasetId"             TEXT NOT NULL,
  "projectId"             TEXT NOT NULL,
  "versionNumber"         INTEGER NOT NULL,
  "parentVersionNumber"   INTEGER,
  "label"                 TEXT NOT NULL DEFAULT '',
  "dataBlobKey"           TEXT NOT NULL,
  "dataSha256"            TEXT NOT NULL,
  "rowCount"              INTEGER NOT NULL,
  "columnCount"           INTEGER NOT NULL,
  "transformationLog"     TEXT NOT NULL,
  "createdAt"             TEXT NOT NULL,
  "createdBy"             TEXT NOT NULL,
  UNIQUE ("datasetId", "versionNumber")
);
CREATE INDEX IF NOT EXISTS "idx_dataset_version_dataset" ON "dataset_version" ("datasetId", "versionNumber");

CREATE TABLE IF NOT EXISTS "dataset_column" (
  "datasetId"       TEXT NOT NULL,
  "name"            TEXT NOT NULL,
  "ordinal"         INTEGER NOT NULL,
  "variableNodeId"  TEXT,
  PRIMARY KEY ("datasetId", "name")
);
CREATE INDEX IF NOT EXISTS "idx_dataset_column_dataset" ON "dataset_column" ("datasetId");

CREATE TABLE IF NOT EXISTS "dataset_flag" (
  "id"                      TEXT PRIMARY KEY NOT NULL,
  "datasetId"               TEXT NOT NULL,
  "versionNumber"           INTEGER NOT NULL,
  "code"                    TEXT NOT NULL,
  "severity"                TEXT NOT NULL,
  "columnName"              TEXT,
  "rowIndex"                INTEGER,
  "value"                   TEXT,
  "message"                 TEXT NOT NULL,
  "fingerprint"             TEXT NOT NULL,
  "disposition"             TEXT NOT NULL DEFAULT 'pending',
  "note"                    TEXT,
  "resolvedVersionNumber"   INTEGER,
  "disposedAt"              TEXT,
  "disposedBy"              TEXT,
  UNIQUE ("datasetId", "versionNumber", "fingerprint")
);
CREATE INDEX IF NOT EXISTS "idx_dataset_flag_version" ON "dataset_flag" ("datasetId", "versionNumber");
`;

/** Analysis workspace: quantitative results, qualitative codes and themes. */
const ANALYSIS_WORKSPACE = `
CREATE TABLE IF NOT EXISTS "analysis_result" (
  "id"                    TEXT PRIMARY KEY NOT NULL,
  "projectId"             TEXT NOT NULL,
  "userId"                TEXT NOT NULL,
  "datasetId"             TEXT NOT NULL,
  "datasetVersionNumber"  INTEGER NOT NULL,
  "dataSha256"            TEXT NOT NULL,
  "title"                 TEXT NOT NULL,
  "technique"             TEXT NOT NULL,
  "family"                TEXT NOT NULL,
  "source"                TEXT NOT NULL,            -- native | external | qualitative
  "tool"                  TEXT NOT NULL,            -- python-phase1 | R | SPSS | Stata | Python | other
  "parameters"            TEXT NOT NULL,
  "result"                TEXT NOT NULL,
  "assumptions"           TEXT NOT NULL,
  "script"                TEXT,
  "scriptVersion"         TEXT,
  "artifacts"             TEXT NOT NULL DEFAULT '[]',
  "createdAt"             TEXT NOT NULL,
  "createdBy"             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_analysis_result_project" ON "analysis_result" ("projectId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "idx_analysis_result_dataset" ON "analysis_result" ("datasetId", "datasetVersionNumber");

CREATE TABLE IF NOT EXISTS "qualitative_code" (
  "id"                    TEXT PRIMARY KEY NOT NULL,
  "projectId"             TEXT NOT NULL,
  "userId"                TEXT NOT NULL,
  "datasetId"             TEXT NOT NULL,
  "datasetVersionNumber"  INTEGER NOT NULL,
  "dataSha256"            TEXT NOT NULL,
  "rowIndex"              INTEGER NOT NULL,
  "lineLabel"             TEXT,
  "speaker"               TEXT,
  "startOffset"           INTEGER NOT NULL,
  "endOffset"             INTEGER NOT NULL,
  "startMs"               INTEGER,
  "endMs"                 INTEGER,
  "quote"                 TEXT NOT NULL,
  "label"                 TEXT NOT NULL,
  "notes"                 TEXT NOT NULL DEFAULT '',
  "status"                TEXT NOT NULL,            -- candidate | accepted | rejected | merged
  "origin"                TEXT NOT NULL,            -- researcher | ai
  "aiModel"               TEXT,
  "mergedIntoId"          TEXT,
  "createdAt"             TEXT NOT NULL,
  "updatedAt"             TEXT NOT NULL,
  "createdBy"             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_qualitative_code_dataset" ON "qualitative_code" ("datasetId", "datasetVersionNumber");
CREATE INDEX IF NOT EXISTS "idx_qualitative_code_project" ON "qualitative_code" ("projectId", "updatedAt" DESC);

CREATE TABLE IF NOT EXISTS "qualitative_theme" (
  "id"                      TEXT PRIMARY KEY NOT NULL,
  "projectId"               TEXT NOT NULL,
  "userId"                  TEXT NOT NULL,
  "datasetId"               TEXT NOT NULL,
  "datasetVersionNumber"    INTEGER NOT NULL,
  "title"                   TEXT NOT NULL,
  "description"             TEXT NOT NULL DEFAULT '',
  "status"                  TEXT NOT NULL,          -- candidate | accepted | rejected
  "codeIds"                 TEXT NOT NULL,          -- JSON array of code ids
  "objectiveNodeIds"        TEXT NOT NULL DEFAULT '[]',
  "researchQuestionNodeIds" TEXT NOT NULL DEFAULT '[]',
  "parentThemeId"           TEXT,
  "contrastingPerspective"  TEXT NOT NULL DEFAULT '',
  "negativeCaseCodeIds"     TEXT NOT NULL DEFAULT '[]',
  "origin"                  TEXT NOT NULL,          -- researcher | ai
  "createdAt"               TEXT NOT NULL,
  "updatedAt"               TEXT NOT NULL,
  "createdBy"               TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_qualitative_theme_project" ON "qualitative_theme" ("projectId", "updatedAt" DESC);
`;

/**
 * Experimental protocol logs (`data-workspace-decisions.md` §2c, M8):
 * protocol headers linked to canvas cards, defined conditions and the
 * repeated-measures / between-subjects trial log.
 */
const EXPERIMENTAL_PROTOCOLS = `
CREATE TABLE IF NOT EXISTS "experimental_protocol" (
  "id"                   TEXT PRIMARY KEY NOT NULL,
  "projectId"            TEXT NOT NULL,
  "userId"               TEXT NOT NULL,
  "title"                TEXT NOT NULL,
  "description"          TEXT NOT NULL DEFAULT '',
  "design"               TEXT NOT NULL,             -- between | within
  "datasetId"            TEXT,
  "instrumentNodeId"     TEXT,
  "objectiveNodeIds"     TEXT NOT NULL DEFAULT '[]',
  "designNodeId"         TEXT,
  "randomizationNodeId"  TEXT,
  "createdAt"            TEXT NOT NULL,
  "updatedAt"            TEXT NOT NULL,
  "createdBy"            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_experimental_protocol_project" ON "experimental_protocol" ("projectId", "updatedAt" DESC);

CREATE TABLE IF NOT EXISTS "protocol_condition" (
  "id"                TEXT PRIMARY KEY NOT NULL,
  "protocolId"        TEXT NOT NULL,
  "projectId"         TEXT NOT NULL,
  "name"              TEXT NOT NULL,
  "role"              TEXT NOT NULL,                -- experimental | control | other
  "treatmentNodeId"   TEXT,
  "plannedN"          INTEGER,
  "sortOrder"         INTEGER NOT NULL,
  UNIQUE ("protocolId", "name")
);
CREATE INDEX IF NOT EXISTS "idx_protocol_condition_protocol" ON "protocol_condition" ("protocolId", "sortOrder");

CREATE TABLE IF NOT EXISTS "protocol_trial" (
  "id"                TEXT PRIMARY KEY NOT NULL,
  "protocolId"        TEXT NOT NULL,
  "projectId"         TEXT NOT NULL,
  "subjectCode"       TEXT NOT NULL,
  "trialIndex"        INTEGER NOT NULL DEFAULT 1,
  "conditionName"     TEXT NOT NULL,
  "outcome"           REAL,
  "outcomeLabel"      TEXT NOT NULL DEFAULT '',
  "recordedAt"        TEXT,
  "notes"             TEXT NOT NULL DEFAULT '',
  "sequence"          INTEGER NOT NULL,
  "createdAt"         TEXT NOT NULL,
  "createdBy"         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_protocol_trial_protocol" ON "protocol_trial" ("protocolId", "sequence");
`;

/** Versioned submission packages tied to a document revision and content hash. */
const SUBMISSIONS = `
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
`;

export const SCHEMA_SQL = [
  AUTH,
  PROJECTS,
  DOCUMENTS,
  AI,
  SEARCH,
  BILLING,
  LIBRARY,
  DOCUMENT_STUDIO,
  COLLABORATION,
  DATA_WORKSPACE,
  ANALYSIS_WORKSPACE,
  EXPERIMENTAL_PROTOCOLS,
  SUBMISSIONS,
]
  .map((part) => part.trim())
  .join('\n\n');

/** The D1 migration file's contents: the schema, with a header saying where it comes from. */
export function migrationSql(): string {
  return `-- Root's tables, from src/lib/schema.ts (\`npm run db:migration\`).\n-- Once deployed, never edit this file: add a 0002_<name>.sql file for changes.\n\n${SCHEMA_SQL}\n`;
}

/** Create any missing table in a local SQLite file, then apply additive changes. */
export function ensureSchema(db: Database.Database): void {
  db.exec(SCHEMA_SQL);
  migrateLocalSchema(db);
}

function tableColumns(db: Database.Database, table: string): Array<{ name: string; pk: number }> {
  return db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; pk: number }>;
}

function addMissingColumn(db: Database.Database, table: string, column: string, definition: string): void {
  if (tableColumns(db, table).some((c) => c.name === column)) return;
  db.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`);
}

/**
 * Bring an existing local SQLite file up to date. `SCHEMA_SQL` creates missing
 * tables and indexes but cannot add columns to tables that already exist, so
 * additive changes are applied here. D1 gets the same changes from the files in
 * `migrations/`; the schema test checks that both paths end in the same shape.
 */
function migrateLocalSchema(db: Database.Database): void {
  addMissingColumn(db, 'project', 'deletedAt', 'TEXT');
  addMissingColumn(db, 'project', 'purgeAfter', 'TEXT');
  addMissingColumn(db, 'user', 'twoFactorEnabled', 'INTEGER');
  addMissingColumn(db, 'ai_usage', 'projectId', 'TEXT');
  addMissingColumn(db, 'object_comment', 'deletedAt', 'TEXT');
  addMissingColumn(db, 'object_comment', 'deletedBy', 'TEXT');
  addMissingColumn(db, 'object_comment', 'anchorStart', 'INTEGER');
  addMissingColumn(db, 'object_comment', 'anchorEnd', 'INTEGER');
  addMissingColumn(db, 'object_comment', 'anchorQuote', 'TEXT');
  addMissingColumn(db, 'object_comment', 'suggestion', 'TEXT');
  addMissingColumn(db, 'qualitative_theme', 'contrastingPerspective', "TEXT NOT NULL DEFAULT ''");
  addMissingColumn(db, 'qualitative_theme', 'negativeCaseCodeIds', "TEXT NOT NULL DEFAULT '[]'");
  addMissingColumn(db, 'qualitative_code', 'startMs', 'INTEGER');
  addMissingColumn(db, 'qualitative_code', 'endMs', 'INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS "idx_ai_usage_project" ON "ai_usage" ("projectId", "createdAt")');

  // Older files keyed dismissals by project alone; sharing needs one row per
  // person, so rebuild the ledger with userId in the key.
  const primaryKey = tableColumns(db, 'dismissed_observation')
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);
  if (primaryKey.join(',') === 'projectId,key') {
    db.exec(`
      ALTER TABLE "dismissed_observation" RENAME TO "dismissed_observation_legacy";
      CREATE TABLE "dismissed_observation" (
        "userId"      TEXT NOT NULL,
        "projectId"   TEXT NOT NULL,
        "key"         TEXT NOT NULL,
        "fingerprint" TEXT NOT NULL,
        PRIMARY KEY ("userId", "projectId", "key")
      );
      INSERT INTO "dismissed_observation" ("userId", "projectId", "key", "fingerprint")
        SELECT "userId", "projectId", "key", "fingerprint" FROM "dismissed_observation_legacy";
      DROP TABLE "dismissed_observation_legacy";
    `);
  }
}
