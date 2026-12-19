-- Analysis workspace tables: quantitative analysis results (native Python and
-- external tool imports), qualitative span-anchored codes and themes.
-- Mirror of the ANALYSIS_WORKSPACE block in src/lib/schema.ts.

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
  "source"                TEXT NOT NULL,
  "tool"                  TEXT NOT NULL,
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
  "quote"                 TEXT NOT NULL,
  "label"                 TEXT NOT NULL,
  "notes"                 TEXT NOT NULL DEFAULT '',
  "status"                TEXT NOT NULL,
  "origin"                TEXT NOT NULL,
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
  "status"                  TEXT NOT NULL,
  "codeIds"                 TEXT NOT NULL,
  "objectiveNodeIds"        TEXT NOT NULL DEFAULT '[]',
  "researchQuestionNodeIds" TEXT NOT NULL DEFAULT '[]',
  "parentThemeId"           TEXT,
  "origin"                  TEXT NOT NULL,
  "createdAt"             TEXT NOT NULL,
  "updatedAt"             TEXT NOT NULL,
  "createdBy"             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_qualitative_theme_project" ON "qualitative_theme" ("projectId", "updatedAt" DESC);
