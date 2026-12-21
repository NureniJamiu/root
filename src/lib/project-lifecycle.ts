/**
 * The lifecycle of a project: trash, restore and purge, plus erasing a whole
 * account.
 *
 * Deletion is destructive, so the order is deliberate. A purge removes the
 * project's rows and every blob under its prefix, then writes an
 * `erasure_event` — proof that the erasure happened, with no research content.
 * Library originals are never touched: a project only ever held inclusions.
 *
 * The sweep rides the existing one-minute tick. `purgeExpired` is idempotent,
 * because a project that is no longer there simply removes nothing.
 */

import type { AuditStore } from './audit-store';
import type { BlobStore } from './blob-store';
import type { CommentStore } from './comment-store';
import type { DocumentStore } from './document-store';
import type { MembershipStore } from './membership-store';
import type { ProjectStore, TrashedProject } from './project-store';
import type { RetentionStore } from './retention';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

interface RemovalStatements {
  removeProjectStatements(projectId: string): SqlStatement[];
}

export interface ProjectLifecycleDeps {
  readonly sql: Sql;
  readonly projects: Pick<
    ProjectStore,
    'trash' | 'restore' | 'listTrashed' | 'retentionInfo' | 'expired' | 'removeStatements'
  >;
  readonly documents: Pick<DocumentStore, 'removeProjectStatements' | 'removeProjectBlobs'>;
  readonly datasets?: RemovalStatements;
  readonly analyses?: RemovalStatements;
  readonly qualitative?: RemovalStatements;
  readonly protocols?: RemovalStatements;
  readonly searchIndex: RemovalStatements;
  readonly comments: Pick<CommentStore, 'removeProjectStatements'>;
  readonly audit: Pick<AuditStore, 'record' | 'removeProjectStatements'>;
  readonly memberships: Pick<MembershipStore, 'removeProjectStatements'>;
  readonly retention: Pick<RetentionStore, 'recordErasure' | 'accountRemovalStatements'>;
  readonly blobs?: BlobStore | undefined;
  /** `PROJECT_RETENTION_DAYS`, resolved once. */
  readonly retentionDays?: number;
  readonly now?: () => string;
}

export type PurgeReason = 'restore window ended' | 'deleted on request' | 'account erasure';

export function createProjectLifecycle(deps: ProjectLifecycleDeps) {
  const now = deps.now ?? (() => new Date().toISOString());
  const retentionDays = deps.retentionDays ?? 30;

  async function trash(userId: string, projectId: string): Promise<TrashedProject | null> {
    const trashed = await deps.projects.trash(userId, projectId, retentionDays, now());
    if (!trashed) return null;
    await deps.audit
      .record({
        projectId,
        actorId: userId,
        actorKind: 'researcher',
        event: {
          action: 'project.trashed',
          objectKind: 'project',
          objectId: projectId,
          summary: `Moved “${trashed.title || 'Untitled'}” to the trash`,
          metadata: { purgeAfter: trashed.purgeAfter },
        },
      })
      .catch((error: unknown) => console.error('Failed to record the trash event', error));
    return trashed;
  }

  async function restore(userId: string, projectId: string): Promise<boolean> {
    const restored = await deps.projects.restore(userId, projectId);
    if (!restored) return false;
    await deps.audit
      .record({
        projectId,
        actorId: userId,
        actorKind: 'researcher',
        event: {
          action: 'project.restored',
          objectKind: 'project',
          objectId: projectId,
          summary: 'Restored the project from the trash',
        },
      })
      .catch((error: unknown) => console.error('Failed to record the restore event', error));
    return true;
  }

  /**
   * Delete a project for good: rows first, then every blob under its prefix,
   * then the erasure proof. Missing projects remove nothing and are not proof.
   */
  async function purge(userId: string, projectId: string, reason: PurgeReason = 'deleted on request'): Promise<boolean> {
    const results = await deps.sql.batch([
      ...deps.documents.removeProjectStatements(projectId),
      ...(deps.datasets ? deps.datasets.removeProjectStatements(projectId) : []),
      ...(deps.analyses ? deps.analyses.removeProjectStatements(projectId) : []),
      ...(deps.qualitative ? deps.qualitative.removeProjectStatements(projectId) : []),
      ...(deps.protocols ? deps.protocols.removeProjectStatements(projectId) : []),
      ...deps.searchIndex.removeProjectStatements(projectId),
      ...deps.comments.removeProjectStatements(projectId),
      ...deps.audit.removeProjectStatements(projectId),
      ...deps.memberships.removeProjectStatements(projectId),
      ...deps.projects.removeStatements(userId, projectId),
    ]);
    // The project row delete is always the last statement.
    const removed = (results[results.length - 1]?.changes ?? 0) > 0;
    if (!removed) return false;

    await deps.documents.removeProjectBlobs(projectId);
    await deps.retention.recordErasure({
      userId,
      scope: 'project',
      projectId,
      reason,
      at: now(),
    });
    return true;
  }

  /** Purge every project whose restore window has closed. Returns how many. */
  async function purgeExpired(limit = 20): Promise<number> {
    const expired = await deps.projects.expired(now(), limit);
    let purged = 0;
    for (const project of expired) {
      if (await purge(project.userId, project.id, 'restore window ended')) purged += 1;
    }
    return purged;
  }

  /**
   * Erase a person's account: every project they own, their library, their
   * personal settings and auth rows. Usage and billing rows keep only an
   * opaque subject hash, so accounting survives without identifying anyone.
   */
  async function eraseAccount(userId: string, email: string): Promise<void> {
    const owned = await deps.sql.all<{ id: string }>('SELECT id FROM project WHERE userId = ?', userId);
    for (const project of owned) {
      await purge(userId, project.id, 'account erasure');
    }

    const proof = await deps.retention.recordErasure({
      userId,
      scope: 'account',
      reason: 'account erasure',
      at: now(),
    });
    await deps.sql.batch([
      stmt('UPDATE ai_usage SET userId = ? WHERE userId = ?', proof.subjectHash, userId),
      stmt('UPDATE billing_account SET userId = ? WHERE userId = ?', proof.subjectHash, userId),
      ...deps.retention.accountRemovalStatements(userId, email),
    ]);
    await deps.blobs?.deletePrefix(`library/${userId}/`);
  }

  return { trash, restore, purge, purgeExpired, eraseAccount, retentionDays };
}

export type ProjectLifecycle = ReturnType<typeof createProjectLifecycle>;
