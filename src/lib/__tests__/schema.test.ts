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

describe('D1 migrations', () => {
  it('add up to the same tables the local database gets', () => {
    const local = new Database(':memory:');
    ensureSchema(local);

    const d1 = new Database(':memory:');
    const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
    expect(files[0]).toBe('0001_init.sql');
    for (const file of files) d1.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));

    expect(tables(d1)).toEqual(tables(local));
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
