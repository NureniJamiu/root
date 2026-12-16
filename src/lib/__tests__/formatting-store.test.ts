// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { makePdf } from '../../../e2e/pdf';
import { sqliteBlobStore } from '../blob-store';
import { createFormattingStore, FormattingError } from '../formatting-store';
import type { FormattingStore } from '../formatting-store';
import { createProjectStore } from '../project-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';
const OTHER = 'user-2';

describe('formatting profile store and guidelines PDF extraction', () => {
  let store: FormattingStore;
  let projectId: string;

  beforeEach(async () => {
    const db = new Database(':memory:');
    ensureSchema(db);
    const sql = sqliteSql(db);
    projectId = (await createProjectStore(sql).create(USER, { title: 'Dissertation' })).id;
    store = createFormattingStore(sql, sqliteBlobStore(sql));
  });

  it('extracts candidate rules with verbatim page/quote anchors from a guidelines PDF as proposed, then confirms', async () => {
    const pdfBuffer = makePdf([
      { y: 720, text: 'Faculty of Graduate Studies Formatting Guidelines' },
      { y: 690, text: 'Format all pages on US Letter size paper with margins of 30 mm and left binding margin 38 mm.' },
      { y: 660, text: 'Use Georgia 11 pt font with double-spaced body text and Harvard referencing.' },
      { y: 630, text: 'The Abstract must not exceed 250 words. Include Introduction, Methodology, Results, and Conclusion.' },
    ]);

    const proposed = await store.extractFromPdf(USER, projectId, 'grad-guidelines.pdf', new Uint8Array(pdfBuffer));
    expect(proposed.status).toBe('proposed');
    expect(proposed.name).toBe('grad guidelines');
    expect(proposed.rules.pageSize).toBe('Letter');
    expect(proposed.rules.fontFamily).toBe('Georgia');
    expect(proposed.rules.bodyFontSizePt).toBe(11);
    expect(proposed.rules.lineSpacing).toBe(2.0);
    expect(proposed.rules.marginsMm).toEqual({ top: 30, right: 30, bottom: 30, left: 38 });
    expect(proposed.rules.citationStyle).toBe('harvard');
    expect(proposed.rules.abstractMaxWords).toBe(250);
    expect(proposed.anchors.length).toBeGreaterThanOrEqual(4);
    expect(proposed.anchors.every((a) => a.page === 1 && a.quote.length > 10)).toBe(true);

    // Other users cannot inspect or modify the profile.
    await expect(store.list(OTHER, projectId)).rejects.toBeInstanceOf(FormattingError);

    // Researcher confirms the proposed profile.
    const confirmed = await store.update(USER, projectId, proposed.id, { status: 'confirmed' });
    expect(confirmed.status).toBe('confirmed');
    expect((await store.list(USER, projectId))[0]?.status).toBe('confirmed');
  });
});
