// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { ensureSchema } from '../schema';

const MIGRATIONS = path.resolve(__dirname, '../../../migrations');

function tables(db: Database.Database): Array<{ type: string; name: string; sql: string | null }> {
  return db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<{ type: string; name: string; sql: string | null }>;
}

function names(db: Database.Database): Set<string> {
  return new Set(tables(db).map((t) => t.name));
}

/** The columns of every table, independent of how the table was created. */
function shapes(db: Database.Database): Record<string, Array<Record<string, unknown>>> {
  const out: Record<string, Array<Record<string, unknown>>> = {};
  for (const { name } of db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>) {
    out[name] = (
      db.prepare(`PRAGMA table_info("${name}")`).all() as Array<Record<string, unknown>>
    )
      .map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt_value: c.dflt_value, pk: c.pk }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }
  return out;
}

describe('D1 migrations', () => {
  it('add up to the same tables and columns the local database gets', () => {
    const local = new Database(':memory:');
    ensureSchema(local);

    const d1 = new Database(':memory:');
    const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
    expect(files[0]).toBe('0001_init.sql');
    for (const file of files) d1.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));

    expect(tables(d1).map((t) => `${t.type}:${t.name}`)).toEqual(tables(local).map((t) => `${t.type}:${t.name}`));
    expect(shapes(d1)).toEqual(shapes(local));
  });

  it('includes the collaboration and governance tables and indexes', () => {
    const local = new Database(':memory:');
    ensureSchema(local);
    const present = names(local);
    for (const name of [
      'project_member',
      'project_invite',
      'object_grant',
      'object_comment',
      'change_event',
      'project_snapshot',
      'document_snapshot',
      'project_seen',
      'erasure_event',
      'idx_project_member_user',
      'idx_project_invite_project',
      'idx_object_grant_user',
      'idx_object_comment_target',
      'idx_object_comment_project',
      'idx_change_event_project',
      'idx_change_event_object',
      'idx_project_snapshot_project',
      'idx_document_snapshot_document',
      'idx_erasure_event_at',
      'idx_ai_usage_project',
    ]) {
      expect(present, `missing ${name}`).toContain(name);
    }
  });

  it('upgrades an older local file in place, keeping rows', () => {
    const db = new Database(':memory:');
    for (const file of fs
      .readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && !['0005_collaboration.sql', '0006_comment_tombstones.sql', '0014_tracked_changes_version_history.sql'].includes(f))
      .sort()) {
      db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
    }
    db.prepare(
      "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES ('p1', 'u1', 'Old project', '{}', 0, '', '')",
    ).run();
    db.prepare(
      "INSERT INTO dismissed_observation (userId, projectId, key, fingerprint) VALUES ('u1', 'p1', 'k1', 'f1')",
    ).run();

    ensureSchema(db);

    const projectColumns = (db.prepare('PRAGMA table_info("project")').all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(projectColumns).toContain('deletedAt');
    expect(projectColumns).toContain('purgeAfter');
    expect(
      (db.prepare('PRAGMA table_info("ai_usage")').all() as Array<{ name: string }>).map((c) => c.name),
    ).toContain('projectId');

    // The old dismissal survives, and a second person can now dismiss the same observation.
    expect(db.prepare('SELECT COUNT(*) AS n FROM dismissed_observation').get()).toEqual({ n: 1 });
    db.prepare(
      "INSERT INTO dismissed_observation (userId, projectId, key, fingerprint) VALUES ('u2', 'p1', 'k1', 'f1')",
    ).run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM dismissed_observation').get()).toEqual({ n: 2 });
    expect(db.prepare("SELECT title FROM project WHERE id = 'p1'").get()).toEqual({ title: 'Old project' });
  });

  it('includes the Evidence Library tables and indexes', () => {
    const local = new Database(':memory:');
    ensureSchema(local);
    const present = names(local);

    const expected = [
      'library_entry',
      'paper_text',
      'evidence_item',
      'evidence_dimension',
      'project_inclusion',
      'ingestion_job',
      'duplicate_dismissed',
      'dismissed_observation',
      'library_blob',
      // indexes
      'idx_library_entry_user',
      'idx_library_entry_doi',
      'idx_library_entry_dup',
      'uq_library_original_hash',
      'idx_evidence_item_entry',
      'idx_inclusion_entry',
      'idx_job_claim',
    ];
    for (const name of expected) expect(present, `missing ${name}`).toContain(name);
  });

  it('includes the Document Studio tables and indexes', () => {
    const local = new Database(':memory:');
    ensureSchema(local);
    const present = names(local);
    for (const name of [
      'document_structure',
      'document_region',
      'formatting_profile',
      'idx_document_structure_project',
      'idx_document_region_project',
      'idx_formatting_profile_project',
    ]) {
      expect(present, `missing ${name}`).toContain(name);
    }
  });

  it('every top-level Library table carries a userId column', () => {
    const local = new Database(':memory:');
    ensureSchema(local);

    // Per design decision D4 every top-level Library table is user-scoped.
    // paper_text / evidence_item / evidence_dimension are keyed by entryId and
    // inherit their scope from the owning library_entry.
    const directlyScoped = [
      'library_entry',
      'project_inclusion',
      'ingestion_job',
      'duplicate_dismissed',
      'dismissed_observation',
      'library_blob',
    ];
    for (const table of directlyScoped) {
      const cols = (local.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols, `${table} should have userId`).toContain('userId');
    }
  });

  it('enforces one Original_File hash per user', () => {
    const local = new Database(':memory:');
    ensureSchema(local);

    const insert = (id: string, userId: string, sha: string) =>
      local
        .prepare(
          'INSERT INTO library_entry (id, userId, contentState, verificationStatus, origin, metadata, originalSha256, createdAt, updatedAt) ' +
            "VALUES (?, ?, 'full-text', 'verified', 'researcher', '{}', ?, '', '')",
        )
        .run(id, userId, sha);

    insert('a', 'u1', 'hash1');
    // Same hash, different user: allowed.
    expect(() => insert('b', 'u2', 'hash1')).not.toThrow();
    // Same hash, same user: rejected by the unique index.
    expect(() => insert('c', 'u1', 'hash1')).toThrow();
  });

  it('allows one inclusion per project and entry', () => {
    const local = new Database(':memory:');
    ensureSchema(local);

    const insert = (projectId: string, entryId: string) =>
      local
        .prepare(
          'INSERT INTO project_inclusion (projectId, entryId, userId, status, origin, createdAt, updatedAt) ' +
            "VALUES (?, ?, 'u1', 'accepted', 'researcher', '', '')",
        )
        .run(projectId, entryId);

    insert('p1', 'e1');
    expect(() => insert('p1', 'e1')).toThrow();
    expect(() => insert('p2', 'e1')).not.toThrow();
  });
});
