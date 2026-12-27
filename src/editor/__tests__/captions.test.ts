// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, test } from 'vitest';

import {
  analyzeCaptions,
  captionLists,
  crossRefText,
  formatCaption,
  listOfFigures,
  listOfTables,
  resolveCrossReference,
  resolveDocumentReferences,
} from '../captions';
import { documentToDocx } from '../export/docx';
import { documentToLatex, escapeLatex } from '../export/latex';
import { documentToMarkdown } from '../export/markdown';
import { documentToPdf } from '../export/pdf';
import { CROSS_REF, FIGURE, documentSchema } from '../schema';

const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const t = (text: string): JSONContent => ({ type: 'text', text });

function figure(id: string, caption: string, src = `/${id}.png`, alt = 'Chart'): JSONContent {
  return {
    type: FIGURE,
    attrs: { id, caption },
    content: [{ type: 'image', attrs: { src, alt } }],
  };
}

function captionedImage(id: string, caption: string, src = `/${id}.png`, alt = 'Diagram'): JSONContent {
  return { type: 'image', attrs: { id, src, alt, caption } };
}

function table(id: string, caption: string | null, rows: readonly [string, string][] = [['Metric', 'Value'], ['Retention', '75%']]): JSONContent {
  return {
    type: 'table',
    attrs: { id, ...(caption === null ? {} : { caption }) },
    content: [
      {
        type: 'tableRow',
        content: rows[0]!.map((text) => ({
          type: 'tableHeader',
          content: [p(t(text))],
        })),
      },
      ...rows.slice(1).map((row) => ({
        type: 'tableRow',
        content: row.map((text) => ({ type: 'tableCell', content: [p(t(text))] })),
      })),
    ],
  };
}

function crossRef(targetId: string, targetType: 'figure' | 'table', label = ''): JSONContent {
  return { type: CROSS_REF, attrs: { targetId, targetType, label } };
}

function doc(...content: JSONContent[]): JSONContent {
  return { type: 'doc', content };
}

function findNode(node: JSONContent, type: string): JSONContent | null {
  if (node.type === type) return node;
  for (const child of node.content ?? []) {
    const found = findNode(child, type);
    if (found) return found;
  }
  return null;
}

const sampleContent = (): JSONContent =>
  doc(
    figure('fig-1', 'First figure'),
    p(t('See '), crossRef('tab-2', 'table'), t('.')),
    table('tab-1', 'First table'),
    captionedImage('fig-2', 'Second figure'),
    table('tab-2', 'Second table'),
    figure('fig-3', 'Third figure'),
  );

describe('caption schema and numbering', () => {
  test('the shared schema accepts figure blocks, captioned images/tables and cross-references', () => {
    const schema = documentSchema();
    const parsed = schema.nodeFromJSON(sampleContent());
    expect(() => parsed.check()).not.toThrow();
    expect(parsed.toJSON()).toBeTruthy();
    expect(() =>
      schema
        .nodeFromJSON(doc(figure('fig-1', 'Caption'), p(t('see '), crossRef('fig-1', 'figure'))))
        .check(),
    ).not.toThrow();
  });

  test('numbers figures and tables independently in reading order', () => {
    const content = sampleContent();
    const index = analyzeCaptions(content);
    expect(index.figures.map((e) => [e.id, e.number, e.label, e.caption])).toEqual([
      ['fig-1', 1, 'Figure 1', 'First figure'],
      ['fig-2', 2, 'Figure 2', 'Second figure'],
      ['fig-3', 3, 'Figure 3', 'Third figure'],
    ]);
    expect(index.tables.map((e) => [e.id, e.number, e.label, e.caption])).toEqual([
      ['tab-1', 1, 'Table 1', 'First table'],
      ['tab-2', 2, 'Table 2', 'Second table'],
    ]);
    expect(index.all).toHaveLength(5);
    expect(listOfFigures(content).map(formatCaption)).toEqual([
      'Figure 1: First figure',
      'Figure 2: Second figure',
      'Figure 3: Third figure',
    ]);
    expect(listOfTables(content).map(formatCaption)).toEqual(['Table 1: First table', 'Table 2: Second table']);
    expect(captionLists(content)).toMatchObject({ figures: index.figures, tables: index.tables });
  });

  test('blocks without captions are not numbered and captioned tables require a caption', () => {
    const content = doc(
      { type: 'image', attrs: { src: '/plain.png', alt: 'Plain' } },
      table('plain-table', null),
      table('empty-caption', '   '),
      captionedImage('fig-only', 'Only figure'),
    );
    const index = analyzeCaptions(content);
    expect(index.figures.map((e) => e.id)).toEqual(['fig-only']);
    expect(index.tables).toHaveLength(0);
  });

  test('a figure block may store its image fields directly', () => {
    const directFigure: JSONContent = {
      type: FIGURE,
      attrs: { id: 'fig-direct', caption: 'Direct', src: '/direct.png', alt: 'Direct alt' },
    };
    const parsed = documentSchema().nodeFromJSON(doc(directFigure));
    expect(() => parsed.check()).not.toThrow();
    const index = analyzeCaptions(doc(directFigure));
    expect(index.figures).toHaveLength(1);
    expect(index.figures[0]).toMatchObject({ id: 'fig-direct', label: 'Figure 1' });
  });
});

describe('cross-references and reordering', () => {
  test('resolves a reference from its stable target id and renumbers after blocks move', () => {
    const reference = crossRef('tab-2', 'table');
    const first = doc(p(t('see '), reference), table('tab-1', 'One'), table('tab-2', 'Two'));
    const firstIndex = analyzeCaptions(first);
    expect(resolveCrossReference(reference, firstIndex)).toMatchObject({
      resolved: true,
      kind: 'table',
      number: 2,
      label: 'Table 2',
      caption: 'Two',
    });

    // Move the target table above the other table; the id follows the table.
    const moved = doc(p(t('see '), reference), table('tab-2', 'Two'), table('tab-1', 'One'));
    const movedIndex = analyzeCaptions(moved);
    expect(movedIndex.tables.map((e) => e.label)).toEqual(['Table 1', 'Table 2']);
    expect(resolveCrossReference(reference, movedIndex)).toMatchObject({
      resolved: true,
      number: 1,
      label: 'Table 1',
      caption: 'Two',
    });

    const resolvedFirst = resolveDocumentReferences(first).content;
    const resolvedMoved = resolveDocumentReferences(moved).content;
    expect(findNode(resolvedFirst, CROSS_REF)!.attrs).toMatchObject({
      resolved: true,
      resolvedNumber: 2,
      resolvedLabel: 'Table 2',
      label: 'Table 2',
    });
    expect(findNode(resolvedMoved, CROSS_REF)!.attrs).toMatchObject({
      resolved: true,
      resolvedNumber: 1,
      resolvedLabel: 'Table 1',
      label: 'Table 1',
    });
  });

  test('reordering figures renumbers the figure blocks, lists and figure references', () => {
    const reference = crossRef('fig-b', 'figure');
    const content = doc(
      figure('fig-a', 'Alpha'),
      figure('fig-b', 'Beta'),
      p(t('Compare '), reference),
    );
    const moved = doc(
      figure('fig-b', 'Beta'),
      figure('fig-a', 'Alpha'),
      p(t('Compare '), reference),
    );
    expect(listOfFigures(content).map((e) => `${e.id}:${e.label}`)).toEqual(['fig-a:Figure 1', 'fig-b:Figure 2']);
    expect(listOfFigures(moved).map((e) => `${e.id}:${e.label}`)).toEqual(['fig-b:Figure 1', 'fig-a:Figure 2']);
    expect(crossRefText(reference, analyzeCaptions(content))).toBe('Figure 2');
    expect(crossRefText(reference, analyzeCaptions(moved))).toBe('Figure 1');
  });

  test('unresolved references keep their last label instead of silently disappearing', () => {
    const index = analyzeCaptions(doc(table('tab-1', 'One')));
    expect(resolveCrossReference(crossRef('gone', 'figure', 'Figure 9'), index)).toEqual({
      resolved: false,
      targetId: 'gone',
      kind: 'figure',
      number: null,
      label: 'Figure 9',
      caption: '',
    });
    expect(crossRefText(crossRef('gone', 'table', ''), index)).toBe('Table ?');
  });
});

describe('caption and reference export', () => {
  test('Markdown renders captions, lists of figures/tables and live cross-references', () => {
    const content = sampleContent();
    const md = documentToMarkdown({ title: 'Study', content, ideas: new Map() });
    expect(md).toContain('## List of Figures\n\n- Figure 1: First figure\n- Figure 2: Second figure\n- Figure 3: Third figure');
    expect(md).toContain('## List of Tables\n\n- Table 1: First table\n- Table 2: Second table');
    expect(md).toContain('![Chart](/fig-1.png)\n\n*Figure 1: First figure*');
    expect(md).toContain('![Diagram](/fig-2.png)\n\n*Figure 2: Second figure*');
    expect(md).toContain('*Table 1: First table*\n\n| Metric | Value |');
    expect(md).toContain('See Table 2.');
    expect(md).not.toContain('Table 3');

    // Moving the target table changes the exported reference text.
    const moved = doc(
      table('tab-2', 'Second table'),
      table('tab-1', 'First table'),
      p(t('See '), crossRef('tab-2', 'table'), t('.')),
    );
    const movedMd = documentToMarkdown({ title: '', content: moved, ideas: new Map() });
    expect(movedMd).toContain('See Table 1.');
    expect(movedMd.indexOf('*Table 1: Second table*')).toBeLessThan(movedMd.indexOf('*Table 2: First table*'));

    const withoutLists = documentToMarkdown({ title: '', content, ideas: new Map(), generateLists: false });
    expect(withoutLists).not.toContain('## List of Figures');
    expect(withoutLists).not.toContain('## List of Tables');
    expect(withoutLists).toContain('See Table 2.');
  });

  test('Markdown escapes caption and cross-reference text', () => {
    const content = doc(
      captionedImage('fig-1', '50% *more*'),
      p(t('see '), crossRef('fig-1', 'figure')),
    );
    const md = documentToMarkdown({ title: '', content, ideas: new Map() });
    expect(md).toContain('*Figure 1: 50% \\*more\\**');
    expect(md).toContain('see Figure 1');
  });

  test('DOCX writes captions, lists of figures/tables and resolved references', async () => {
    const blob = await documentToDocx({ title: 'Study', content: sampleContent(), ideas: new Map() });
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const body = (await zip.file('word/document.xml')?.async('string')) ?? '';
    expect(body).toContain('List of Figures');
    expect(body).toContain('List of Tables');
    expect(body).toContain('Figure 1: First figure');
    expect(body).toContain('Figure 3: Third figure');
    expect(body).toContain('Table 1: First table');
    expect(body).toContain('Table 2: Second table');
    expect(body).toContain('See ');
    expect(body).toContain('Table 2');
    expect(body).toContain('[Image: Chart]');
    expect(body).toContain('[Image: Diagram]');

    const moved = doc(
      table('tab-2', 'Second table'),
      table('tab-1', 'First table'),
      p(t('See '), crossRef('tab-2', 'table'), t('.')),
    );
    const movedBlob = await documentToDocx({ title: '', content: moved, ideas: new Map(), generateLists: false });
    const movedZip = await JSZip.loadAsync(await movedBlob.arrayBuffer());
    const movedBody = (await movedZip.file('word/document.xml')?.async('string')) ?? '';
    expect(movedBody).toContain('See ');
    expect(movedBody).toContain('Table 1');
    expect(movedBody).not.toContain('List of Tables');
  });

  test('PDF writes captions, lists of figures/tables and resolved references', async () => {
    const blob = await documentToPdf({ title: 'Study', content: sampleContent(), ideas: new Map() });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await PDFDocument.load(bytes);
    const loading = getDocument({ data: bytes, useSystemFonts: true });
    const pdf = await loading.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
    }
    await loading.destroy();
    const text = pages.join('\n');

    expect(text).toContain('List of Figures');
    expect(text).toContain('List of Tables');
    expect(text).toContain('Figure 1: First figure');
    expect(text).toContain('Figure 3: Third figure');
    expect(text).toContain('Table 1: First table');
    expect(text).toContain('Table 2: Second table');
    expect(text).toMatch(/See\s+Table\s+2/);
    expect(text).toContain('[Image: Chart]');
    expect(text).toContain('[Image: Diagram]');
  });

  test('LaTeX renders figure/table floats, captions, labels, lists and references', () => {
    const content = sampleContent();
    const tex = documentToLatex({ title: 'Study & Results', content, ideas: new Map(), resolveSrc: (src) => `https://root.app${src}` });
    expect(tex).toContain('\\documentclass{article}');
    expect(tex).toContain('\\title{Study \\& Results}');
    expect(tex).toContain('\\listoffigures');
    expect(tex).toContain('\\listoftables');
    expect(tex).toContain('\\begin{figure}[htbp]');
    expect(tex).toContain('\\includegraphics[width=\\linewidth]{https://root.app/fig-1.png}');
    expect(tex).toContain('\\caption{First figure}');
    expect(tex).toContain('\\label{fig:fig-1}');
    expect(tex).toContain('\\caption{Second figure}');
    expect(tex).toContain('\\label{fig:fig-2}');
    expect(tex).toContain('\\begin{table}[htbp]');
    expect(tex).toContain('\\caption{First table}');
    expect(tex).toContain('\\label{tab:tab-1}');
    expect(tex).toContain('\\caption{Second table}');
    expect(tex).toContain('\\label{tab:tab-2}');
    expect(tex).toContain('See Table~\\ref{tab:tab-2}.');
    expect(tex).not.toContain('\\caption{Third table}');

    const moved = doc(
      table('tab-2', 'Second table'),
      table('tab-1', 'First table'),
      p(t('See '), crossRef('tab-2', 'table'), t('.')),
    );
    const movedTex = documentToLatex({ title: '', content: moved, ideas: new Map() });
    expect(movedTex.indexOf('\\caption{Second table}')).toBeLessThan(movedTex.indexOf('\\caption{First table}'));
    expect(movedTex).toContain('See Table~\\ref{tab:tab-2}.');
    const withoutLists = documentToLatex({ title: '', content, ideas: new Map(), generateLists: false });
    expect(withoutLists).not.toContain('\\listoffigures');
    expect(withoutLists).not.toContain('\\listoftables');
  });

  test('LaTeX escapes special characters in captions and unresolved labels', () => {
    expect(escapeLatex('50% & $5 #1 {a} _b ^c ~d \\e')).toBe(
      '50\\% \\& \\$5 \\#1 \\{a\\} \\_b \\textasciicircum{}c \\textasciitilde{}d \\textbackslash{}e',
    );
    const content = doc(
      captionedImage('fig-1', 'Growth 50% & more'),
      p(t('see '), crossRef('missing', 'table', 'Table 9')),
    );
    const tex = documentToLatex({ title: '', content, ideas: new Map() });
    expect(tex).toContain('\\caption{Growth 50\\% \\& more}');
    expect(tex).toContain('see Table 9');
  });
});
