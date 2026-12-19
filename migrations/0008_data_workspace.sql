-- Data workspace tables: immutable uploaded datasets, versioned working copies,
-- column-to-variable mappings and deterministic quality flags.
-- Mirror of the DATA_WORKSPACE block in src/lib/schema.ts.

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
