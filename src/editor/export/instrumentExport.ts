/**
 * Instrument export renderer (Milestone 2, `product-decisions.md` §7c):
 * models an `Instrument` and its `contains-item` `InstrumentItem`s as rich
 * typed data with full traceability to `Objective`, `ResearchQuestion`, and
 * `Variable` cards, and renders them to Markdown, Word (.docx), and structured
 * JSON (ready for external administration and later Data Workspace result import).
 */

import { orient } from '../../data';
import type { Canvas, Node, UUID } from '../../data';
import type { InstrumentScoringKey } from '../../lib/instrument-scoring';
import { generateInstrumentCodebookMarkdown } from '../../lib/instrument-scoring';

export type InstrumentExportFormat =
  | 'markdown'
  | 'docx'
  | 'json'
  | 'questionnaire'
  | 'interview-guide'
  | 'observation-protocol'
  | 'codebook';

export interface TracedTarget {
  readonly id: UUID;
  readonly title: string;
}

export interface TracedVariable extends TracedTarget {
  readonly role?: string;
  readonly measurementLevel?: string;
}

export interface ExportedInstrumentItem {
  readonly number: number;
  readonly id: UUID;
  readonly prompt: string;
  readonly notes: string;
  readonly responseFormat?: string;
  readonly scalePoints?: string;
  readonly options: readonly string[];
  readonly required: boolean;
  readonly validationMin?: number;
  readonly validationMax?: number;
  readonly maxLength?: number;
  readonly measuresVariables: readonly TracedVariable[];
  readonly addressesObjectives: readonly TracedTarget[];
  readonly addressesQuestions: readonly TracedTarget[];
}

export interface ExportedInstrumentModel {
  readonly schemaVersion: 1;
  readonly projectTitle: string;
  readonly exportedAt: string;
  readonly instrument: {
    readonly id: UUID;
    readonly title: string;
    readonly kind?: string;
    readonly notes: string;
  };
  readonly items: readonly ExportedInstrumentItem[];
  readonly scoringKey?: InstrumentScoringKey;
}

const EXTENSIONS: Record<InstrumentExportFormat, string> = {
  markdown: 'md',
  docx: 'docx',
  json: 'json',
  questionnaire: 'md',
  'interview-guide': 'md',
  'observation-protocol': 'md',
  codebook: 'md',
};

export function instrumentExportFileName(title: string, format: InstrumentExportFormat): string {
  const base =
    title
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/\s+/g, ' ')
      .slice(0, 80)
      .trim() || 'Untitled instrument';
  return `${base}.${EXTENSIONS[format]}`;
}

/** Extract the structured instrument model and item traceability links from `canvas`. */
export function buildInstrumentModel(
  canvas: Canvas,
  instrumentId: UUID,
  exportedAt: string = new Date().toISOString(),
): ExportedInstrumentModel | null {
  const inst = canvas.nodes.find((n) => n.id === instrumentId && n.type === 'instrument');
  if (!inst) return null;

  const byId = new Map<UUID, Node>(canvas.nodes.map((n) => [n.id, n]));
  const typeOf = (id: UUID) => byId.get(id)?.type;

  const itemIdSet = new Set<UUID>();
  const itemMeasures = new Map<UUID, Set<UUID>>();
  const itemAddressesObj = new Map<UUID, Set<UUID>>();
  const itemAddressesRq = new Map<UUID, Set<UUID>>();

  const addSet = (map: Map<UUID, Set<UUID>>, k: UUID, v: UUID) => {
    let s = map.get(k);
    if (!s) {
      s = new Set<UUID>();
      map.set(k, s);
    }
    s.add(v);
  };

  for (const e of canvas.edges) {
    const o = orient({ source: e.source, target: e.target, relationType: e.relationType }, typeOf);
    if (!o) continue;
    if (e.relationType === 'contains-item' && o.subject === instrumentId && typeOf(o.object) === 'instrument-item') {
      itemIdSet.add(o.object);
    } else if (e.relationType === 'measures' && typeOf(o.subject) === 'instrument-item' && typeOf(o.object) === 'variable') {
      addSet(itemMeasures, o.subject, o.object);
    } else if (e.relationType === 'addresses' && typeOf(o.subject) === 'instrument-item') {
      const targetType = typeOf(o.object);
      if (targetType === 'objective') addSet(itemAddressesObj, o.subject, o.object);
      else if (targetType === 'research-question') addSet(itemAddressesRq, o.subject, o.object);
    }
  }

  // Preserve canvas node order for items belonging to this instrument.
  const orderedItemNodes = canvas.nodes.filter((n) => itemIdSet.has(n.id));

  const items: ExportedInstrumentItem[] = orderedItemNodes.map((itemNode, idx) => {
    const responseFormat =
      typeof itemNode.fields.responseFormat === 'string' ? itemNode.fields.responseFormat : undefined;
    const scalePoints =
      typeof itemNode.fields.scalePoints === 'string' ? itemNode.fields.scalePoints : undefined;
    const options = Array.isArray(itemNode.fields.options)
      ? itemNode.fields.options.filter((s): s is string => typeof s === 'string')
      : [];
    const required = itemNode.fields.required === true;
    const validationMin =
      typeof itemNode.fields.validationMin === 'number' && Number.isFinite(itemNode.fields.validationMin)
        ? itemNode.fields.validationMin
        : undefined;
    const validationMax =
      typeof itemNode.fields.validationMax === 'number' && Number.isFinite(itemNode.fields.validationMax)
        ? itemNode.fields.validationMax
        : undefined;
    const maxLength =
      typeof itemNode.fields.maxLength === 'number' && Number.isFinite(itemNode.fields.maxLength)
        ? itemNode.fields.maxLength
        : undefined;

    const measuresVariables: TracedVariable[] = [...(itemMeasures.get(itemNode.id) ?? [])]
      .map((id) => byId.get(id))
      .filter((n): n is Node => n !== undefined)
      .map((v) => ({
        id: v.id,
        title: v.title.trim() || 'Untitled variable',
        ...(typeof v.fields.role === 'string' ? { role: v.fields.role } : {}),
        ...(typeof v.fields.measurementLevel === 'string'
          ? { measurementLevel: v.fields.measurementLevel }
          : {}),
      }));

    const addressesObjectives: TracedTarget[] = [...(itemAddressesObj.get(itemNode.id) ?? [])]
      .map((id) => byId.get(id))
      .filter((n): n is Node => n !== undefined)
      .map((o) => ({ id: o.id, title: o.title.trim() || 'Untitled objective' }));

    const addressesQuestions: TracedTarget[] = [...(itemAddressesRq.get(itemNode.id) ?? [])]
      .map((id) => byId.get(id))
      .filter((n): n is Node => n !== undefined)
      .map((q) => ({ id: q.id, title: q.title.trim() || 'Untitled research question' }));

    return {
      number: idx + 1,
      id: itemNode.id,
      prompt: itemNode.title.trim() || `Item ${idx + 1}`,
      notes: itemNode.body.trim(),
      ...(responseFormat ? { responseFormat } : {}),
      ...(scalePoints ? { scalePoints } : {}),
      options,
      required,
      ...(validationMin !== undefined ? { validationMin } : {}),
      ...(validationMax !== undefined ? { validationMax } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      measuresVariables,
      addressesObjectives,
      addressesQuestions,
    };
  });

  const kind = typeof inst.fields.kind === 'string' ? inst.fields.kind : undefined;

  return {
    schemaVersion: 1,
    projectTitle: canvas.title.trim() || 'Untitled Project',
    exportedAt,
    instrument: {
      id: inst.id,
      title: inst.title.trim() || 'Untitled Instrument',
      ...(kind ? { kind } : {}),
      notes: inst.body.trim(),
    },
    items,
  };
}

function formatResponseGuide(item: ExportedInstrumentItem): string {
  if (item.options.length > 0) {
    return item.options.map((opt) => `- [ ] ${opt}`).join('\n');
  }
  switch (item.responseFormat) {
    case 'likert': {
      const pts = Number(item.scalePoints) || 5;
      const boxes = Array.from({ length: pts }, (_, i) => `[ ${i + 1} ]`).join('  ');
      return `_Scale (1–${pts}):_ ${boxes}`;
    }
    case 'binary':
      return '- [ ] Yes\n- [ ] No';
    case 'numeric':
      return '_Numeric value:_ `__________`';
    case 'observation-rating':
      return '_Observation rating:_ `[ 1 ]  [ 2 ]  [ 3 ]  [ 4 ]  [ 5 ]`';
    case 'multiple-choice':
      return '- [ ] Option A\n- [ ] Option B\n- [ ] Option C';
    case 'open-ended':
    default:
      return '_Open response:_\n\n> ________________________________________________';
  }
}

function escapeTableCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

/** Render the instrument and its traceability matrix as Markdown. */
export function instrumentToMarkdown(model: ExportedInstrumentModel): string {
  const lines: string[] = [];
  lines.push(`# ${model.instrument.title}`);
  const metaParts: string[] = [`Project: ${model.projectTitle}`];
  if (model.instrument.kind) metaParts.push(`Instrument kind: ${model.instrument.kind}`);
  lines.push(`*${metaParts.join(' · ')}*`);
  if (model.instrument.notes) {
    lines.push('', model.instrument.notes);
  }

  lines.push('', '---', '', '## Items');

  if (model.items.length === 0) {
    lines.push('', '_No items have been added to this instrument yet._');
  } else {
    for (const item of model.items) {
      lines.push('', `### ${item.number}. ${item.prompt}${item.required ? ' *(Required)*' : ''}`);
      if (item.notes) lines.push('', item.notes);
      lines.push('', formatResponseGuide(item));
    }
  }

  lines.push('', '---', '', '## Research Traceability Matrix');
  lines.push('', '| # | Item | Format | Measures (Variables) | Addresses (Objectives / RQs) |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const item of model.items) {
    const vars =
      item.measuresVariables
        .map((v) => `${v.title}${v.measurementLevel ? ` (${v.measurementLevel})` : ''}`)
        .join('; ') || '—';
    const targets =
      [...item.addressesObjectives, ...item.addressesQuestions].map((t) => t.title).join('; ') || '—';
    const fmt = item.responseFormat
      ? `${item.responseFormat}${item.scalePoints ? ` (${item.scalePoints}-pt)` : ''}`
      : 'unspecified';
    lines.push(
      `| ${item.number} | ${escapeTableCell(item.prompt)} | ${escapeTableCell(fmt)} | ${escapeTableCell(vars)} | ${escapeTableCell(targets)} |`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

function validationSummary(item: ExportedInstrumentItem): string {
  const parts: string[] = [];
  if (item.required) parts.push('required');
  const min = item.validationMin;
  const max = item.validationMax;
  if (min !== undefined || max !== undefined) {
    parts.push(`${min !== undefined ? min : '−∞'} to ${max !== undefined ? max : '∞'}`);
  }
  if (item.maxLength !== undefined) parts.push(`max ${item.maxLength} characters`);
  if (item.responseFormat === 'likert' || item.responseFormat === 'observation-rating') {
    const pts = Number(item.scalePoints);
    if (Number.isFinite(pts) && pts > 0 && min === undefined && max === undefined) {
      parts.push(`1 to ${pts}`);
    }
  }
  return parts.length > 0 ? `Validation: ${parts.join('; ')}.` : '';
}

function formatQuestionnaireResponse(item: ExportedInstrumentItem): string {
  const pts = Number(item.scalePoints);
  if (
    (item.responseFormat === 'likert' || item.responseFormat === 'observation-rating') &&
    Number.isFinite(pts) &&
    pts > 0
  ) {
    const labels =
      item.options.length === pts
        ? item.options
        : Array.from({ length: pts }, (_, i) => item.options[i] ?? '');
    const rows = Array.from({ length: pts }, (_, i) => {
      const label = labels[i];
      return label ? `- [ ] ${i + 1} — ${label}` : `- [ ] ${i + 1}`;
    });
    return `_Scale (1–${pts}):_\n${rows.join('\n')}`;
  }
  if (item.options.length > 0) {
    return item.options.map((opt) => `- [ ] ${opt}`).join('\n');
  }
  switch (item.responseFormat) {
    case 'binary':
      return '- [ ] Yes\n- [ ] No';
    case 'numeric': {
      const range = validationSummary(item);
      return `_Numeric response:_ \`__________\`${range ? `\n\n_${range}_` : ''}`;
    }
    case 'observation-rating':
      return '_Rating (1–5):_ `[ 1 ]  [ 2 ]  [ 3 ]  [ 4 ]  [ 5 ]`';
    case 'open-ended':
    default:
      return '_Open response:_\n\n> ________________________________________________';
  }
}

function objectiveSections(model: ExportedInstrumentModel): Array<{ title: string; items: ExportedInstrumentItem[] }> {
  const sections: Array<{ title: string; items: ExportedInstrumentItem[] }> = [];
  for (const item of model.items) {
    const title = item.addressesObjectives[0]?.title ?? 'General prompts';
    let section = sections.find((s) => s.title === title);
    if (!section) {
      section = { title, items: [] };
      sections.push(section);
    }
    section.items.push(item);
  }
  return sections;
}

/** Render a structured questionnaire ready to administer externally. */
export function instrumentToQuestionnaire(model: ExportedInstrumentModel): string {
  const lines: string[] = [];
  lines.push(`# ${model.instrument.title} — Questionnaire`);
  lines.push(
    `*Project: ${model.projectTitle}${model.instrument.kind ? ` · Instrument kind: ${model.instrument.kind}` : ''}*`,
  );
  if (model.instrument.notes) lines.push('', model.instrument.notes);
  lines.push('', '## Instructions', '', 'Please answer each question below. Items marked *(Required)* must be completed.');
  lines.push('', '## Questions');
  if (model.items.length === 0) {
    lines.push('', '_No items have been added to this instrument yet._');
  } else {
    for (const item of model.items) {
      lines.push('', `### Q${item.number}. ${item.prompt}${item.required ? ' *(Required)*' : ''}`);
      if (item.notes) lines.push('', item.notes);
      lines.push('', formatQuestionnaireResponse(item));
      const validation = validationSummary(item);
      if (validation) lines.push('', `_${validation}_`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

/** Render an interview or observation guide grouped by the objective each prompt addresses. */
export function instrumentToInterviewGuide(model: ExportedInstrumentModel): string {
  const lines: string[] = [];
  lines.push(`# ${model.instrument.title} — Interview Guide`);
  lines.push(`*Project: ${model.projectTitle}*`);
  if (model.instrument.notes) lines.push('', model.instrument.notes);
  lines.push('', '## Notes for the interviewer', '', '- Ask each prompt in a neutral tone and record responses verbatim where consented.', '- Follow up on relevant points without leading the participant.');
  if (model.items.length === 0) {
    lines.push('', '_No prompts have been added to this instrument yet._');
  } else {
    for (const section of objectiveSections(model)) {
      lines.push('', `## ${section.title}`);
      for (const item of section.items) {
        lines.push('', `### Prompt ${item.number}. ${item.prompt}`);
        if (item.notes) lines.push('', item.notes);
        const validation = validationSummary(item);
        if (validation) lines.push('', `_${validation}_`);
        const traces = [
          ...item.measuresVariables.map((v) => `${v.title}${v.measurementLevel ? ` (${v.measurementLevel})` : ''}`),
          ...item.addressesQuestions.map((q) => q.title),
        ];
        if (traces.length > 0) lines.push('', `_Traceability: ${traces.join('; ')}_`);
        lines.push('', '- [ ] Prompt asked', '- [ ] Follow-up / probes: ________________________________');
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

/** Render an observation checklist / protocol with response scales and validation rules. */
export function instrumentToObservationProtocol(model: ExportedInstrumentModel): string {
  const lines: string[] = [];
  lines.push(`# ${model.instrument.title} — Observation Protocol`);
  lines.push(
    `*Project: ${model.projectTitle}${model.instrument.kind ? ` · Instrument kind: ${model.instrument.kind}` : ''}*`,
  );
  if (model.instrument.notes) lines.push('', model.instrument.notes);
  lines.push('', '## Observation checklist');
  if (model.items.length === 0) {
    lines.push('', '_No observation items have been added to this instrument yet._');
  } else {
    for (const item of model.items) {
      lines.push('', `### ${item.number}. ${item.prompt}${item.required ? ' *(Required)*' : ''}`);
      if (item.notes) lines.push('', item.notes);
      const traces = [
        ...item.measuresVariables.map((v) => `${v.title}${v.measurementLevel ? ` (${v.measurementLevel})` : ''}`),
        ...item.addressesObjectives.map((o) => o.title),
        ...item.addressesQuestions.map((q) => q.title),
      ];
      if (traces.length > 0) lines.push('', `_Traceability: ${traces.join('; ')}_`);
      lines.push('', formatQuestionnaireResponse(item));
      const validation = validationSummary(item);
      if (validation) lines.push('', `_${validation}_`);
    }
  }
  lines.push('', '---', '', '## Traceability matrix');
  for (const item of model.items) {
    const targets = [
      ...item.measuresVariables.map((v) => v.title),
      ...item.addressesObjectives.map((o) => o.title),
      ...item.addressesQuestions.map((q) => q.title),
    ];
    lines.push(
      `- **${item.number}. ${item.prompt}** → ${targets.length > 0 ? targets.join('; ') : '—'}`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

/** Render the structured instrument model as pretty JSON (preserves ids for future result import). */
export function instrumentToJson(model: ExportedInstrumentModel): string {
  return `${JSON.stringify(model, null, 2)}\n`;
}

/** Render the instrument and its traceability matrix as a Word (.docx) Blob. */
export async function instrumentToDocx(model: ExportedInstrumentModel): Promise<Blob> {
  const {
    Document,
    HeadingLevel,
    Packer,
    Paragraph,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
  } = await import('docx');

  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: model.instrument.title, bold: true })],
    }),
  );

  children.push(
    new Paragraph({
      children: [
        new TextRun({
          text: `Project: ${model.projectTitle}${model.instrument.kind ? ` · Kind: ${model.instrument.kind}` : ''}`,
          italics: true,
        }),
      ],
    }),
  );

  if (model.instrument.notes) {
    children.push(new Paragraph({ children: [new TextRun({ text: model.instrument.notes })] }));
  }

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      children: [new TextRun({ text: 'Items' })],
    }),
  );

  for (const item of model.items) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_3,
        children: [
          new TextRun({
            text: `${item.number}. ${item.prompt}${item.required ? ' (Required)' : ''}`,
            bold: true,
          }),
        ],
      }),
    );
    if (item.notes) {
      children.push(new Paragraph({ children: [new TextRun({ text: item.notes, italics: true })] }));
    }
    if (item.options.length > 0) {
      for (const opt of item.options) {
        children.push(new Paragraph({ children: [new TextRun({ text: `[ ] ${opt}` })] }));
      }
    } else {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: item.responseFormat
                ? `Response (${item.responseFormat}${item.scalePoints ? `, ${item.scalePoints}-point` : ''}): ________________________`
                : 'Response: ________________________',
            }),
          ],
        }),
      );
    }
  }

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      children: [new TextRun({ text: 'Research Traceability Matrix' })],
    }),
  );

  const cell = (text: string, bold = false) =>
    new TableCell({
      children: [new Paragraph({ children: [new TextRun({ text, bold })] })],
    });

  const rows = [
    new TableRow({
      children: [
        cell('#', true),
        cell('Item', true),
        cell('Format', true),
        cell('Measures (Variables)', true),
        cell('Addresses (Objectives / RQs)', true),
      ],
    }),
    ...model.items.map((item) => {
      const vars =
        item.measuresVariables
          .map((v) => `${v.title}${v.measurementLevel ? ` (${v.measurementLevel})` : ''}`)
          .join('; ') || '—';
      const targets =
        [...item.addressesObjectives, ...item.addressesQuestions].map((t) => t.title).join('; ') || '—';
      return new TableRow({
        children: [
          cell(String(item.number)),
          cell(item.prompt),
          cell(item.responseFormat ?? 'unspecified'),
          cell(vars),
          cell(targets),
        ],
      });
    }),
  ];

  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows,
    }),
  );

  const doc = new Document({ sections: [{ children }] });
  return Packer.toBlob(doc);
}

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Render a formal Codebook and scoring guide for the instrument. */
export function instrumentToCodebook(
  model: ExportedInstrumentModel,
  scoringKey?: InstrumentScoringKey,
): string {
  return generateInstrumentCodebookMarkdown(model, scoringKey ?? model.scoringKey);
}

/** Build and trigger a browser download of `instrumentId` in `format`. */
export async function downloadInstrument(
  canvas: Canvas,
  instrumentId: UUID,
  format: InstrumentExportFormat,
): Promise<void> {
  const model = buildInstrumentModel(canvas, instrumentId);
  if (!model) return;
  const fileName = instrumentExportFileName(model.instrument.title, format);
  if (format === 'json') {
    const blob = new Blob([instrumentToJson(model)], { type: 'application/json;charset=utf-8' });
    triggerDownload(blob, fileName);
  } else if (format === 'docx') {
    const blob = await instrumentToDocx(model);
    triggerDownload(blob, fileName);
  } else {
    const text =
      format === 'codebook'
        ? instrumentToCodebook(model)
        : format === 'questionnaire'
          ? instrumentToQuestionnaire(model)
          : format === 'interview-guide'
            ? instrumentToInterviewGuide(model)
            : format === 'observation-protocol'
              ? instrumentToObservationProtocol(model)
              : instrumentToMarkdown(model);
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    triggerDownload(blob, fileName);
  }
}

