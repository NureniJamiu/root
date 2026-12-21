-- Experimental protocol logs: protocol headers, conditions and trial rows
-- linked to dataset / canvas cards. Mirror of the EXPERIMENTAL_PROTOCOLS
-- block in src/lib/schema.ts.

CREATE TABLE IF NOT EXISTS "experimental_protocol" (
  "id"                   TEXT PRIMARY KEY NOT NULL,
  "projectId"            TEXT NOT NULL,
  "userId"               TEXT NOT NULL,
  "title"                TEXT NOT NULL,
  "description"          TEXT NOT NULL DEFAULT '',
  "design"               TEXT NOT NULL,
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
  "role"              TEXT NOT NULL,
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
