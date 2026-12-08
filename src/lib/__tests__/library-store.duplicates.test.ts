// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore, duplicateKeys } from '../library-store';
import type { LibraryStore, PublicationMetadata } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';

/**
 * Thorough unit coverage for the duplicate-detection surface of
 * `createLibraryStore` (task 4.3): the pure `duplicateKeys` deriver and the
 * store methods `findByDoi`, `findBySha256`, `findDuplicates`,
 * `suspectedDuplicates`, `dismissDuplicate` and `isDismissed`
 * (Requirements 3.1, 3.2, 3.4, 3.7). The existing `library-store.test.ts`
 * carries only light smoke coverage; the specifics live here.
 */

const USER = 'user-1';
const OTHER = 'user-2';

/** Canonical (string-sorted) pair, mirroring the store's own ordering. */
function pair(a: string, b: string): { entryA: string; entryB: string } {
  return a <= b ? { entryA: a, entryB: b } : { entryA: b, entryB: a };
}

describe('library store — duplicate detection', () => {
  let db: Database.Database;
  let sql: Sql;
  let store: LibraryStore;

  beforeEach(() => {
    db = new Database(':memory:');
    ensureSchema(db);
    sql = sqliteSql(db);
    store = createLibraryStore(sql, sqliteBlobStore(sql));
  });

  /* ---------------------------------------------------------------------- */
  /* duplicateKeys (pure)                                                   */
  /* ---------------------------------------------------------------------- */

  describe('duplicateKeys', () => {
    it('normalises a DOI: strips resolver/doi: prefixes and lowercases', () => {
      const expected = '10.1000/abc';
      for (const doi of [
        '10.1000/abc',
        '10.1000/ABC',
        'doi:10.1000/ABC',
        'https://doi.org/10.1000/abc',
        'http://doi.org/10.1000/abc',
        'https://dx.doi.org/10.1000/ABC',
        'http://dx.doi.org/10.1000/abc',
        '  https://doi.org/10.1000/ABC  ',
      ]) {
        expect(duplicateKeys({ doi }).normalisedDoi).toBe(expected);
      }
    });

    it('yields a null DOI when absent, non-string or not DOI-shaped', () => {
      expect(duplicateKeys({}).normalisedDoi).toBeNull();
      expect(duplicateKeys({ doi: '' }).normalisedDoi).toBeNull();
      expect(duplicateKeys({ doi: '   ' }).normalisedDoi).toBeNull();
      expect(duplicateKeys({ doi: 'not a doi' }).normalisedDoi).toBeNull();
      expect(duplicateKeys({ doi: 42 }).normalisedDoi).toBeNull();
      // Registrant must be 4–9 digits with a non-empty suffix.
      expect(duplicateKeys({ doi: '10.1/x' }).normalisedDoi).toBeNull();
      expect(duplicateKeys({ doi: '10.1000/' }).normalisedDoi).toBeNull();
    });

    it('normalises a title: case, punctuation, diacritics and whitespace', () => {
      expect(duplicateKeys({ title: 'My Paper!' }).normalisedTitle).toBe('my paper');
      expect(duplicateKeys({ title: '  My   Paper  ' }).normalisedTitle).toBe('my paper');
      // Punctuation becomes a word boundary rather than fusing words.
      expect(duplicateKeys({ title: 'co-operative study' }).normalisedTitle).toBe('co operative study');
      expect(duplicateKeys({ title: 'Café RÉSUMÉ' }).normalisedTitle).toBe('cafe resume');
      expect(duplicateKeys({ title: '“Quoted” — dashed…' }).normalisedTitle).toBe('quoted dashed');
    });

    it('yields a null title when absent, non-string or empty after normalisation', () => {
      expect(duplicateKeys({}).normalisedTitle).toBeNull();
      expect(duplicateKeys({ title: '' }).normalisedTitle).toBeNull();
      expect(duplicateKeys({ title: '   ' }).normalisedTitle).toBeNull();
      // Punctuation-only titles normalise to the empty string → null.
      expect(duplicateKeys({ title: '!!!' }).normalisedTitle).toBeNull();
      expect(duplicateKeys({ title: 123 }).normalisedTitle).toBeNull();
    });

    it('reads pubYear from a year number, a "YYYY" string, or a date prefix', () => {
      expect(duplicateKeys({ year: 2020 }).pubYear).toBe(2020);
      expect(duplicateKeys({ year: '2020' }).pubYear).toBe(2020);
      expect(duplicateKeys({ date: '2019' }).pubYear).toBe(2019);
      expect(duplicateKeys({ date: '2019-05' }).pubYear).toBe(2019);
      expect(duplicateKeys({ date: '2019-05-21' }).pubYear).toBe(2019);
      // A date present takes precedence over a separate year field.
      expect(duplicateKeys({ date: '2018-01-01', year: 2020 }).pubYear).toBe(2018);
    });

    it('yields a null pubYear when absent or unusable', () => {
      expect(duplicateKeys({}).pubYear).toBeNull();
      expect(duplicateKeys({ year: 'twenty' }).pubYear).toBeNull();
      expect(duplicateKeys({ year: 2020.5 }).pubYear).toBeNull();
      // A non-four-digit year string is not accepted.
      expect(duplicateKeys({ year: '99' }).pubYear).toBeNull();
      // A date not starting with four digits yields nothing.
      expect(duplicateKeys({ date: 'May 2019' }).pubYear).toBeNull();
    });
  });

  /* ---------------------------------------------------------------------- */
  /* EXACT duplicate: Normalised_DOI                                        */
  /* ---------------------------------------------------------------------- */

  describe('findByDoi / findDuplicates (exact, by DOI)', () => {
    it('matches regardless of the raw input prefix or case', async () => {
      const kept = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'A', doi: '10.1234/xyz' },
      });
      for (const raw of [
        '10.1234/xyz',
        '10.1234/XYZ',
        'doi:10.1234/XYZ',
        'https://doi.org/10.1234/xyz',
        'http://dx.doi.org/10.1234/XYZ',
      ]) {
        expect((await store.findByDoi(USER, raw))!.id).toBe(kept.id);
      }
    });

    it('returns null for a non-DOI input and when nothing matches', async () => {
      await store.create(USER, 'free', { origin: 'researcher', metadata: { doi: '10.1234/xyz' } });
      expect(await store.findByDoi(USER, 'not-a-doi')).toBeNull();
      expect(await store.findByDoi(USER, '10.1234/other')).toBeNull();
    });

    it('finds an exact DOI match across every Content_State', async () => {
      const states = ['processing', 'full-text', 'metadata-only', 'failed'] as const;
      for (const [i, contentState] of states.entries()) {
        const doi = `10.1000/state-${i}`;
        const entry = await store.create(USER, 'free', {
          contentState,
          origin: 'researcher',
          metadata: { doi },
        });
        expect((await store.findByDoi(USER, doi.toUpperCase()))!.id).toBe(entry.id);
        const matches = await store.findDuplicates(USER, { doi: `doi:${doi}` });
        expect(matches).toEqual([{ entryId: entry.id, kind: 'exact' }]);
      }
    });

    it('reports exact over suspected when both DOI and title+year match', async () => {
      const kept = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'Shared Title', year: 2020, doi: '10.1000/abc' },
      });
      const matches = await store.findDuplicates(USER, {
        title: 'shared  title',
        year: 2020,
        doi: 'https://doi.org/10.1000/ABC',
      });
      expect(matches).toEqual([{ entryId: kept.id, kind: 'exact' }]);
    });

    it('excludes a given id with excludeId', async () => {
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { doi: '10.1000/abc' },
      });
      expect(await store.findDuplicates(USER, { doi: '10.1000/abc' }, entry.id)).toEqual([]);
    });

    it('is user-scoped: another user never matches', async () => {
      const mine = await store.create(USER, 'free', { origin: 'researcher', metadata: { doi: '10.1000/abc' } });
      await store.create(OTHER, 'free', { origin: 'researcher', metadata: { doi: '10.1000/abc' } });
      expect((await store.findByDoi(USER, '10.1000/abc'))!.id).toBe(mine.id);
      expect(await store.findByDoi('user-3', '10.1000/abc')).toBeNull();
      expect(await store.findDuplicates('user-3', { doi: '10.1000/abc' })).toEqual([]);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* findBySha256                                                           */
  /* ---------------------------------------------------------------------- */

  describe('findBySha256', () => {
    it('finds the entry whose Original_File has the given hash, in any job state', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
      const hash = (await store.putOriginal(USER, entry.id, bytes, 'application/pdf'))!;

      // A still-queued ingestion job does not hide the SHA-256 match.
      const now = new Date().toISOString();
      db.prepare(
        "INSERT INTO ingestion_job (id, entryId, userId, status, stage, stageDone, createdAt, updatedAt) VALUES ('job-1', ?, ?, 'queued', 'ingesting', '[]', ?, ?)",
      ).run(entry.id, USER, now, now);

      expect((await store.findBySha256(USER, hash))!.id).toBe(entry.id);
    });

    it('returns null when no entry carries the hash', async () => {
      await store.create(USER, 'free', { origin: 'researcher' });
      expect(await store.findBySha256(USER, 'f'.repeat(64))).toBeNull();
    });

    it('is user-scoped', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const hash = (await store.putOriginal(USER, entry.id, new Uint8Array([1, 2, 3]), 'application/pdf'))!;
      expect(await store.findBySha256(OTHER, hash)).toBeNull();
    });
  });

  /* ---------------------------------------------------------------------- */
  /* SUSPECTED duplicate: Normalised_Title + pubYear                        */
  /* ---------------------------------------------------------------------- */

  describe('suspectedDuplicates / findDuplicates (suspected, by title+year)', () => {
    it('flags same title + year once, in canonical order', async () => {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'My Paper!', year: 2020 } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'my  paper', year: 2020 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });

    it('matches titles differing only by case, punctuation or diacritics', async () => {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Étude: a Study', year: 2015 } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'etude a study', year: 2015 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });

    it('findDuplicates reports a suspected match for a candidate not yet stored', async () => {
      const existing = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A Title', year: 2011 } });
      const matches = await store.findDuplicates(USER, { title: 'a  title', year: 2011 });
      expect(matches).toEqual([{ entryId: existing.id, kind: 'suspected' }]);
    });

    it('does not flag when the year differs', async () => {
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Same', year: 2020 } });
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Same', year: 2021 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([]);
    });

    it('does not flag when either title or year is missing', async () => {
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'No Year' } });
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'No Year' } });
      await store.create(USER, 'free', { origin: 'researcher', metadata: { year: 2020 } });
      await store.create(USER, 'free', { origin: 'researcher', metadata: { year: 2020 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([]);
    });

    it('excludes a pair whose DOIs both exist and differ', async () => {
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021, doi: '10.1000/x' } });
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021, doi: '10.2000/y' } });
      expect(await store.suspectedDuplicates(USER)).toEqual([]);
    });

    it('still flags when only one of the pair has a DOI', async () => {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021, doi: '10.1000/x' } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });

    it('still flags when both DOIs are present and equal', async () => {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021, doi: '10.1000/x' } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021, doi: 'DOI:10.1000/X' } });
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });

    it('reports every unordered pair once within a group of three', async () => {
      const meta: PublicationMetadata = { title: 'Group', year: 2000 };
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: meta });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: meta });
      const c = await store.create(USER, 'free', { origin: 'researcher', metadata: meta });
      const expected = [pair(a.id, b.id), pair(a.id, c.id), pair(b.id, c.id)];
      const got = await store.suspectedDuplicates(USER);
      expect(got).toHaveLength(3);
      expect(got).toEqual(expect.arrayContaining(expected));
      // Each returned pair is in canonical order.
      for (const p of got) expect(p.entryA <= p.entryB).toBe(true);
    });

    it('is user-scoped: a pair spanning two users is never flagged', async () => {
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Cross', year: 2020 } });
      await store.create(OTHER, 'free', { origin: 'researcher', metadata: { title: 'Cross', year: 2020 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([]);
      expect(await store.suspectedDuplicates(OTHER)).toEqual([]);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Keys maintained on update                                              */
  /* ---------------------------------------------------------------------- */

  describe('keys maintained on metadata update', () => {
    it('re-derives the DOI key so detection follows the new metadata', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { doi: '10.1000/old' } });
      expect((await store.findByDoi(USER, '10.1000/old'))!.id).toBe(entry.id);

      await store.update(USER, entry.id, { metadata: { doi: '10.1000/new' } });
      expect(await store.findByDoi(USER, '10.1000/old')).toBeNull();
      expect((await store.findByDoi(USER, '10.1000/new'))!.id).toBe(entry.id);
    });

    it('re-derives title and year so a suspected pair appears after an edit', async () => {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Alpha', year: 2020 } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Beta', year: 2020 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([]);

      // Align b's title with a's: they now share title + year.
      await store.update(USER, b.id, { metadata: { title: 'alpha', year: 2020 } });
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* "Not duplicates" ledger                                                */
  /* ---------------------------------------------------------------------- */

  describe('dismissDuplicate / isDismissed', () => {
    async function suspectedPairFixture() {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Same', year: 2019 } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'same', year: 2019 } });
      return { a, b };
    }

    it('stores a canonical pair and reports isDismissed regardless of arg order', async () => {
      const { a, b } = await suspectedPairFixture();
      expect(await store.dismissDuplicate(USER, b.id, a.id)).toBe(true);
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(true);
      expect(await store.isDismissed(USER, b.id, a.id)).toBe(true);
    });

    it('excludes a dismissed pair from suspectedDuplicates', async () => {
      const { a, b } = await suspectedPairFixture();
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
      await store.dismissDuplicate(USER, a.id, b.id);
      expect(await store.suspectedDuplicates(USER)).toEqual([]);
    });

    it('re-flags after either entry\u2019s title changes', async () => {
      const { a, b } = await suspectedPairFixture();
      await store.dismissDuplicate(USER, a.id, b.id);
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(true);
      expect(await store.suspectedDuplicates(USER)).toEqual([]);

      // Changing a's title away from the dismissal snapshot clears the
      // dismissal (the stored title no longer matches). Here b still has the
      // old title, so the pair is no longer a title match either.
      await store.update(USER, a.id, { metadata: { title: 'Changed', year: 2019 } });
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(false);

      // Bring both titles back together on the new value: they are suspected
      // again, and the stale snapshot keeps the dismissal cleared so the pair
      // re-flags.
      await store.update(USER, b.id, { metadata: { title: 'changed', year: 2019 } });
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(false);
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });

    it('re-flags after either entry\u2019s year changes', async () => {
      const { a, b } = await suspectedPairFixture();
      await store.dismissDuplicate(USER, a.id, b.id);
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(true);
      expect(await store.suspectedDuplicates(USER)).toEqual([]);

      // Changing b's year clears the dismissal snapshot; the pair no longer
      // shares a year, so it is not suspected for now.
      await store.update(USER, b.id, { metadata: { title: 'same', year: 2020 } });
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(false);

      // Align both years on the new value: suspected again, still not dismissed.
      await store.update(USER, a.id, { metadata: { title: 'same', year: 2020 } });
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(false);
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });

    it('is a no-op when the two ids are equal', async () => {
      const { a } = await suspectedPairFixture();
      expect(await store.dismissDuplicate(USER, a.id, a.id)).toBe(false);
      expect(await store.isDismissed(USER, a.id, a.id)).toBe(false);
    });

    it('is a no-op when either entry is missing or foreign', async () => {
      const { a, b } = await suspectedPairFixture();
      expect(await store.dismissDuplicate(USER, a.id, 'no-such-entry')).toBe(false);
      // b belongs to USER, so a foreign-user dismissal of (a, b) finds neither.
      expect(await store.dismissDuplicate(OTHER, a.id, b.id)).toBe(false);
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(false);
      // The genuine pair is still flagged.
      expect(await store.suspectedDuplicates(USER)).toEqual([pair(a.id, b.id)]);
    });

    it('isDismissed is false when no dismissal was ever recorded', async () => {
      const { a, b } = await suspectedPairFixture();
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(false);
    });

    it('scopes dismissals per user', async () => {
      const { a, b } = await suspectedPairFixture();
      await store.dismissDuplicate(USER, a.id, b.id);
      // Another user sharing nothing here sees no dismissal for these ids.
      expect(await store.isDismissed(OTHER, a.id, b.id)).toBe(false);
    });
  });
});
