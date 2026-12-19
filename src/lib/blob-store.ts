/**
 * Where image bytes live when they are too big for a database row.
 *
 * On a local SQLite file the stores keep images in their own tables, as they
 * always have. Cloudflare D1 caps a row at 2 MB, so on Workers the stores are
 * given a `BlobStore` backed by an R2 bucket and keep only a pointer row.
 */

import type { R2Bucket } from './cloudflare';
import { bytesOf, stmt } from './sql';
import type { Sql } from './sql';

export interface Blob {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

export interface BlobStore {
  put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  get(key: string): Promise<Blob | null>;
  delete(keys: readonly string[]): Promise<void>;
  /** Delete every blob whose key starts with `prefix`. */
  deletePrefix(prefix: string): Promise<void>;
}

/** Keys used by the stores, all under one project so a project deletes cleanly. */
export const blobKeys = {
  project: (projectId: string) => `projects/${projectId}/`,
  canvasImage: (projectId: string, imageId: string) => `projects/${projectId}/images/${imageId}`,
  projectSnapshot: (projectId: string, version: number) => `projects/${projectId}/snapshots/v${version}.json`,
  documentAsset: (projectId: string, assetId: string) => `projects/${projectId}/assets/${assetId}`,
  datasetSource: (projectId: string, datasetId: string) => `projects/${projectId}/datasets/${datasetId}/source`,
  datasetVersion: (projectId: string, datasetId: string, version: number) =>
    `projects/${projectId}/datasets/${datasetId}/versions/v${version}.json`,
  // Library blobs live per user and per entry, apart from the project keys so
  // they survive project deletion (see design decision D4).
  libraryEntry: (u: string, e: string) => `library/${u}/${e}/`,
  libraryOriginal: (u: string, e: string) => `library/${u}/${e}/original`,
  libraryText: (u: string, e: string, v: number) => `library/${u}/${e}/text/v${v}`,
};

export function r2BlobStore(bucket: R2Bucket): BlobStore {
  return {
    async put(key, bytes, mime) {
      await bucket.put(key, bytes, { httpMetadata: { contentType: mime } });
    },
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      return {
        bytes: new Uint8Array(await object.arrayBuffer()),
        mime: object.httpMetadata?.contentType ?? 'application/octet-stream',
      };
    },
    async delete(keys) {
      // R2 deletes at most 1,000 keys per call.
      for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
    },
    async deletePrefix(prefix) {
      let cursor: string | undefined;
      do {
        const page = await bucket.list(cursor ? { prefix, cursor } : { prefix });
        if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    },
  };
}

/**
 * The owning user of a library blob, taken from its key. Library keys are
 * `library/<userId>/<entryId>/…` (design decision D4), so the second segment
 * is the user. A key in any other shape has no owner.
 */
function userIdOfKey(key: string): string | null {
  const parts = key.split('/');
  return parts[0] === 'library' && parts.length > 2 && parts[1] ? parts[1] : null;
}

/**
 * The Node fallback: on a local SQLite file there is no R2 binding, so library
 * blobs (originals up to 25 MB, Paper_Text bodies) go in the `library_blob`
 * table instead. The table's DDL lives in `schema.ts`. The `userId` column is
 * read out of the key so one `BlobStore` interface serves both runtimes.
 */
export function sqliteBlobStore(sql: Sql): BlobStore {
  function requireUser(key: string): string {
    const userId = userIdOfKey(key);
    if (!userId) throw new Error(`blob key is not a library key: ${key}`);
    return userId;
  }
  return {
    async put(key, bytes, mime) {
      await sql.run(
        'INSERT INTO library_blob (userId, key, mime, bytes) VALUES (?, ?, ?, ?) ' +
          'ON CONFLICT (userId, key) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes',
        requireUser(key),
        key,
        mime,
        Uint8Array.from(bytes),
      );
    },
    async get(key) {
      const row = await sql.first<{ mime: string; bytes: unknown }>(
        'SELECT mime, bytes FROM library_blob WHERE userId = ? AND key = ?',
        requireUser(key),
        key,
      );
      return row ? { bytes: bytesOf(row.bytes), mime: row.mime } : null;
    },
    async delete(keys) {
      if (keys.length === 0) return;
      await sql.batch(keys.map((key) => stmt('DELETE FROM library_blob WHERE userId = ? AND key = ?', requireUser(key), key)));
    },
    async deletePrefix(prefix) {
      const userId = userIdOfKey(prefix) ?? userIdOfKey(`${prefix}x`);
      if (!userId) throw new Error(`blob prefix is not a library prefix: ${prefix}`);
      await sql.run('DELETE FROM library_blob WHERE userId = ? AND key LIKE ? ESCAPE ?', userId, `${likeEscape(prefix)}%`, '\\');
    },
  };
}

/**
 * The Node fallback for project blobs (history snapshots): `project_asset`
 * already holds a project's bytes, so snapshot JSON lives there too and a
 * purge that deletes the project's rows leaves nothing behind. Keys are
 * `projects/<projectId>/…`, as on R2.
 */
export function sqliteProjectBlobStore(sql: Sql): BlobStore {
  function splitKey(key: string): { projectId: string; id: string } | null {
    const parts = key.split('/');
    if (parts[0] !== 'projects' || !parts[1]) return null;
    return { projectId: parts[1], id: parts.slice(2).join('/') };
  }

  function splitPrefix(prefix: string): { projectId: string; id: string } | null {
    const parts = prefix.split('/');
    if (parts[0] !== 'projects' || !parts[1]) return null;
    return { projectId: parts[1], id: parts.slice(2).join('/') };
  }

  function requireKey(key: string): { projectId: string; id: string } {
    const parsed = splitKey(key);
    if (!parsed || !parsed.id) throw new Error(`blob key is not a project key: ${key}`);
    return parsed;
  }

  return {
    async put(key, bytes, mime) {
      const { projectId, id } = requireKey(key);
      await sql.run(
        'INSERT INTO project_asset (projectId, id, mime, bytes, createdAt) VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT (projectId, id) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes',
        projectId,
        id,
        mime,
        Uint8Array.from(bytes),
        new Date().toISOString(),
      );
    },
    async get(key) {
      const { projectId, id } = requireKey(key);
      const row = await sql.first<{ mime: string; bytes: unknown }>(
        'SELECT mime, bytes FROM project_asset WHERE projectId = ? AND id = ?',
        projectId,
        id,
      );
      return row ? { bytes: bytesOf(row.bytes), mime: row.mime } : null;
    },
    async delete(keys) {
      if (keys.length === 0) return;
      await sql.batch(
        keys.map((key) => {
          const { projectId, id } = requireKey(key);
          return stmt('DELETE FROM project_asset WHERE projectId = ? AND id = ?', projectId, id);
        }),
      );
    },
    async deletePrefix(prefix) {
      const parsed = splitPrefix(prefix);
      if (!parsed) throw new Error(`blob prefix is not a project prefix: ${prefix}`);
      if (!parsed.id) {
        await sql.run('DELETE FROM project_asset WHERE projectId = ?', parsed.projectId);
        return;
      }
      await sql.run(
        'DELETE FROM project_asset WHERE projectId = ? AND id LIKE ? ESCAPE ?',
        parsed.projectId,
        `${likeEscape(parsed.id)}%`,
        '\\',
      );
    },
  };
}

/** Escape the LIKE wildcards in a literal prefix so it matches verbatim. */
function likeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** An in-memory store, for tests of the R2 code path. */
export function memoryBlobStore(): BlobStore & { readonly keys: () => string[] } {
  const blobs = new Map<string, Blob>();
  return {
    keys: () => [...blobs.keys()].sort(),
    async put(key, bytes, mime) {
      blobs.set(key, { bytes: Uint8Array.from(bytes), mime });
    },
    async get(key) {
      return blobs.get(key) ?? null;
    },
    async delete(keys) {
      for (const key of keys) blobs.delete(key);
    },
    async deletePrefix(prefix) {
      for (const key of [...blobs.keys()]) if (key.startsWith(prefix)) blobs.delete(key);
    },
  };
}
