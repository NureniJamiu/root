-- Collaboration and governance: members, object grants, comments, change
-- history, checkpoints and erasure proof; trash/restore columns on projects;
-- per-project AI usage; per-person observation dismissals.
-- Mirror of the COLLABORATION block and altered tables in src/lib/schema.ts.

ALTER TABLE "project" ADD COLUMN "deletedAt"  TEXT;
ALTER TABLE "project" ADD COLUMN "purgeAfter" TEXT;

ALTER TABLE "ai_usage" ADD COLUMN "projectId" TEXT;
CREATE INDEX IF NOT EXISTS "idx_ai_usage_project" ON "ai_usage" ("projectId", "createdAt");

-- Dismissals were keyed by project alone, which collides once a project has
-- more than one member. Rebuild with userId in the key.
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

CREATE TABLE IF NOT EXISTS "project_member" (
  "projectId" TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "role"      TEXT NOT NULL,                       -- supervisor | viewer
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
  "role"       TEXT NOT NULL,                      -- supervisor | viewer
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
  "capability" TEXT NOT NULL,                      -- view | comment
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
  "createdAt"         TEXT NOT NULL,
  "updatedAt"         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_object_comment_target" ON "object_comment" ("projectId", "objectKind", "objectId", "createdAt");
CREATE INDEX IF NOT EXISTS "idx_object_comment_project" ON "object_comment" ("projectId", "status", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "change_event" (
  "id"         TEXT PRIMARY KEY NOT NULL,
  "projectId"  TEXT NOT NULL,
  "actorId"    TEXT,
  "actorKind"  TEXT NOT NULL,                      -- researcher | supervisor | ai | system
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
