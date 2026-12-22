/**
 * Retention: how long a trashed project may be restored, and the proof that a
 * purge happened.
 *
 * The purge itself is destructive on purpose — it removes the research, the
 * canvases, the comments and the history — so an `erasure_event` is kept
 * instead. It contains only an opaque subject hash, the scope, the project id,
 * the time and a short reason: enough to show that erasure took place, and
 * nothing about what was erased.
 */

import crypto from 'node:crypto';

import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

/** The restore window for a trashed project, in days. */
export const DEFAULT_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 365;

export type ErasureScope = 'project' | 'account';

export interface ErasureEvent {
  readonly id: string;
  readonly subjectHash: string;
  readonly scope: ErasureScope;
  readonly projectId: string | null;
  readonly at: string;
  readonly reason: string;
}

interface ErasureRow {
  id: string;
  subjectHash: string;
  scope: string;
  projectId: string | null;
  at: string;
  reason: string;
}

export interface RetentionOptions {
  /** The server secret used to make subject hashes non-reversible. */
  readonly secret?: string;
  readonly now?: () => string;
}

/** `PROJECT_RETENTION_DAYS`, clamped; a missing or bad value means 30 days. */
export function retentionDays(env: { readonly [key: string]: string | undefined } = {}): number {
  const raw = env.PROJECT_RETENTION_DAYS;
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_RETENTION_DAYS;
  return Math.min(Math.floor(parsed), MAX_RETENTION_DAYS);
}

export function purgeAfter(at: string, days = DEFAULT_RETENTION_DAYS): string {
  return new Date(Date.parse(at) + days * 86_400_000).toISOString();
}

/**
 * A stable, non-reversible subject hash. The secret keeps it from being a
 * plain hash of a user id, which would be guessable.
 */
export function subjectHash(
  secret: string,
  input: { scope: ErasureScope; userId: string; projectId?: string | null; at: string; reason: string },
): string {
  const material = [input.scope, input.userId, input.projectId ?? '', input.at, input.reason].join('\u0000');
  return crypto.createHmac('sha256', secret).update(material).digest('hex');
}

function toErasure(row: ErasureRow): ErasureEvent {
  return {
    id: row.id,
    subjectHash: row.subjectHash,
    scope: row.scope === 'account' ? 'account' : 'project',
    projectId: row.projectId,
    at: row.at,
    reason: row.reason,
  };
}

export function createRetentionStore(sql: Sql, options: RetentionOptions = {}) {
  const now = options.now ?? (() => new Date().toISOString());
  const secret = options.secret ?? 'root-dev-erasure-secret';

  async function recordErasure(input: {
    userId: string;
    scope: ErasureScope;
    projectId?: string | null;
    reason: string;
    at?: string;
  }): Promise<ErasureEvent> {
    const at = input.at ?? now();
    const projectId = input.projectId ?? null;
    const event: ErasureEvent = {
      id: crypto.randomUUID(),
      subjectHash: subjectHash(secret, {
        scope: input.scope,
        userId: input.userId,
        projectId,
        at,
        reason: input.reason,
      }),
      scope: input.scope,
      projectId,
      at,
      reason: input.reason,
    };
    await sql.run(
      `INSERT INTO erasure_event (id, subjectHash, scope, projectId, at, reason) VALUES (?, ?, ?, ?, ?, ?)`,
      event.id,
      event.subjectHash,
      event.scope,
      event.projectId,
      event.at,
      event.reason,
    );
    return event;
  }

  /** Erasure proofs, newest first; for the privacy surface and tests. */
  async function listErasure(limit = 50): Promise<ErasureEvent[]> {
    const rows = await sql.all<ErasureRow>('SELECT * FROM erasure_event ORDER BY at DESC LIMIT ?', limit);
    return rows.map(toErasure);
  }

  /**
   * The statements that end a person's account: their projects' rows are
   * deleted by {@link purge}, this covers everything else that carries their
   * identity or personal data.
   */
  function accountRemovalStatements(userId: string, email: string): SqlStatement[] {
    return [
      stmt('DELETE FROM session WHERE userId = ?', userId),
      stmt('DELETE FROM account WHERE userId = ?', userId),
      stmt('DELETE FROM verification WHERE identifier = ?', email),
      stmt('DELETE FROM project_member WHERE userId = ?', userId),
      stmt('DELETE FROM object_grant WHERE userId = ?', userId),
      stmt('DELETE FROM project_invite WHERE email = ?', email),
      stmt('DELETE FROM dismissed_observation WHERE userId = ?', userId),
      stmt('DELETE FROM ai_user_settings WHERE userId = ?', userId),
      stmt('DELETE FROM ai_user_key WHERE userId = ?', userId),
      stmt('DELETE FROM library_blob WHERE userId = ?', userId),
      stmt('DELETE FROM paper_text WHERE entryId IN (SELECT id FROM library_entry WHERE userId = ?)', userId),
      stmt(
        'DELETE FROM evidence_item WHERE entryId IN (SELECT id FROM library_entry WHERE userId = ?)',
        userId,
      ),
      stmt(
        'DELETE FROM evidence_dimension WHERE entryId IN (SELECT id FROM library_entry WHERE userId = ?)',
        userId,
      ),
      stmt('DELETE FROM project_inclusion WHERE userId = ?', userId),
      stmt('DELETE FROM ingestion_job WHERE userId = ?', userId),
      stmt('DELETE FROM library_entry WHERE userId = ?', userId),
      stmt('DELETE FROM document WHERE userId = ?', userId),
      stmt('DELETE FROM submission_package WHERE userId = ?', userId),
      stmt('DELETE FROM "user" WHERE id = ?', userId),
    ];
  }

  return { recordErasure, listErasure, accountRemovalStatements, retentionDays, purgeAfter };
}

export type RetentionStore = ReturnType<typeof createRetentionStore>;
