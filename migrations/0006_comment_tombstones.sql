-- Comment deletion keeps a tombstone: the body is withheld by the API, the
-- replies stay readable, and the history event records who removed what.
ALTER TABLE "object_comment" ADD COLUMN "deletedAt" TEXT;
ALTER TABLE "object_comment" ADD COLUMN "deletedBy" TEXT;
