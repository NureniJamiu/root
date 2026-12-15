/**
 * Markdown export for the Research Readiness Assessment (`product-decisions.md`
 * §10g, §0.1, §0.2).
 *
 * Emits factual counts grouped by three-way severity, 8-stage breakdown,
 * provenance ledger, and object-anchored items with passage quotes — never a
 * numeric score out of 100 or readiness percentage.
 */

import { STAGES } from '../../data';
import type { AssessmentSeverity, ReadinessItem, ReadinessReport } from '../../data';

export interface ReadinessExportOptions {
  readonly generatedAt?: string;
  readonly modelLabel?: string | null;
}

const SEVERITY_SECTION_TITLES: ReadonlyArray<{
  readonly severity: AssessmentSeverity;
  readonly heading: string;
}> = [
  { severity: 'error', heading: 'Actual errors (deterministic)' },
  { severity: 'needs-human-judgment', heading: 'Needs human judgment' },
  { severity: 'weakness', heading: 'Potential weaknesses (AI semantic review)' },
];

export function readinessExportFileName(projectTitle: string): string {
  const base =
    projectTitle
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/\s+/g, ' ')
      .slice(0, 80)
      .trim() || 'Untitled Project';
  return `${base} - Readiness Assessment.md`;
}

function formatItemBlock(item: ReadinessItem): string {
  const lines: string[] = [];
  const provenanceTag =
    item.origin === 'deterministic'
      ? item.ruleId
        ? `rule \`${item.ruleId}\`${item.ruleVersion !== undefined ? ` v${item.ruleVersion}` : ''}`
        : `deterministic \`${item.kind}\``
      : `AI \`${item.aiKind ?? 'review'}\``;
  lines.push(`### ${item.title}`);
  lines.push('');
  lines.push(
    `- **Stage:** ${STAGES[item.stage].order}. ${STAGES[item.stage].label} | **Source:** ${provenanceTag}${item.dismissed ? ' | **Status:** Dismissed' : ''}`,
  );
  lines.push(`- **Finding:** ${item.description}`);
  if (item.suggestion) {
    lines.push(`- **Next step:** ${item.suggestion}`);
  }
  if (item.missingFields && item.missingFields.length > 0) {
    lines.push(`- **Missing citation fields:** ${item.missingFields.join(', ')}`);
  }
  for (const a of item.anchors) {
    lines.push(`- **Passage (${a.label}, p. ${a.anchor.page}):** “${a.anchor.quote}”`);
  }
  lines.push('');
  return lines.join('\n');
}

/** Render a `ReadinessReport` as a supervisor-ready Markdown document. */
export function formatReadinessMarkdown(
  projectTitle: string,
  report: ReadinessReport,
  opts: ReadinessExportOptions = {},
): string {
  const cleanTitle = projectTitle.trim() || 'Untitled Project';
  const generatedAt = opts.generatedAt ?? new Date().toISOString();
  const lines: string[] = [];

  lines.push(`# Research Readiness Assessment — ${cleanTitle}`);
  lines.push('');
  lines.push(`- **Generated:** ${generatedAt}`);
  if (opts.modelLabel) {
    lines.push(`- **AI semantic check model:** ${opts.modelLabel}`);
  }
  lines.push('');

  lines.push('## Summary Counts');
  lines.push('');
  lines.push('| Classification | Active count |');
  lines.push('| --- | ---: |');
  lines.push(`| Actual errors (deterministic) | ${report.counts.error} |`);
  lines.push(`| Potential weaknesses (AI judgment) | ${report.counts.weakness} |`);
  lines.push(`| Needs human judgment | ${report.counts.needsHumanJudgment} |`);
  lines.push(`| Dismissed items | ${report.counts.dismissed} |`);
  lines.push('');

  lines.push('## Stage Coverage');
  lines.push('');
  lines.push('| # | Stage | Status | Cards | Errors | Weaknesses | Judgment |');
  lines.push('| ---: | --- | --- | ---: | ---: | ---: | ---: |');
  for (const s of report.stages) {
    const meta = STAGES[s.stage];
    lines.push(
      `| ${meta.order} | ${meta.label} | ${s.state} | ${s.cards} | ${s.counts.error} | ${s.counts.weakness} | ${s.counts.needsHumanJudgment} |`,
    );
  }
  lines.push('');

  lines.push('## Provenance & Integrity Ledger');
  lines.push('');
  const p = report.provenance;
  lines.push(`- **Canvas cards:** ${p.totalNodes} total (researcher: ${p.byOrigin.researcher}, AI: ${p.byOrigin.ai}, AI-edited: ${p.aiEdited}, extracted: ${p.byOrigin.extracted}, imported: ${p.byOrigin.import}, unrecorded: ${p.byOrigin.unrecorded})`);
  lines.push(`- **Evidence library:** ${p.acceptedSources} accepted sources (${p.metadataOnlySources} metadata-only, ${p.incompleteCitations} incomplete citations)`);
  lines.push(`- **Literature links:** ${p.consistentLinks} consistent-with, ${p.conflictLinks} conflicts-with, ${p.contradictionLinks} contradicts`);
  lines.push('');

  for (const section of SEVERITY_SECTION_TITLES) {
    const group = report.activeItems.filter((i) => i.severity === section.severity);
    lines.push(`## ${section.heading}`);
    lines.push('');
    if (group.length === 0) {
      lines.push('_None active._');
      lines.push('');
    } else {
      for (const item of group) {
        lines.push(formatItemBlock(item));
      }
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

/** Trigger a browser download of the Markdown Readiness Assessment report. */
export function downloadReadinessReport(
  projectTitle: string,
  report: ReadinessReport,
  opts: ReadinessExportOptions = {},
): void {
  const md = formatReadinessMarkdown(projectTitle, report, opts);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = readinessExportFileName(projectTitle);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
