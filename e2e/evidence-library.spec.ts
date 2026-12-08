/**
 * Milestone 1 exit check (Requirements 20.1–20.9):
 *
 * End-to-end walkthrough of the Evidence Library against the local Node server
 * with SQLite and deterministic server-side mocks (`E2E_MOCKS=1`):
 *   1. Upload a 2-page fixture PDF from inside Project 1 → observe `processing`
 *      and a Pipeline_Stage, then `full-text`, job `succeeded`, and `verified`.
 *   2. Open the entry detail, inspect every `findings` Evidence_Item (state
 *      `found`, `candidate` / "AI proposal", valid confidence label), open each
 *      Passage_Anchor in Source_Reader and verify the page & exact highlight.
 *   3. Accept one candidate finding and place the Library_Entry (`Source_Card`)
 *      and that finding (`finding` `Evidence_Card` + `extracted-from` edge) on
 *      Project 1's canvas.
 *   4. Create a `Theme_Card`, draw a `supports` connector from `Source_Card` to
 *      `Theme_Card` without anchoring (`"Keep unanchored"`) → observe the
 *      `evidence-edge-unanchored` badge on the connector; then select a passage
 *      in `Source_Reader` to anchor it → verify the anchor and that the badge
 *      clears from the connector and both cards.
 *   5. Import a 1-entry BibTeX fixture whose full text is unavailable → observe
 *      1 `metadata-only` entry ("Reference only, no text") with no `failed` job.
 *   6. Reload the page → verify entries, Evidence_Items & Review_Statuses,
 *      cards, connectors, Passage_Anchor, and Provenance origins all persist.
 *   7. Create Project 2 and include the uploaded entry from Library_View →
 *      verify 1 `accepted` Project_Inclusion with `origin: 'researcher'`, the
 *      same Evidence_Items/Review_Statuses, and still exactly 1 Ingestion_Job.
 */
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';

import { addIdea, expect, test, waitForSaved } from './fixtures';

const SAMPLE_PDF_PATH = path.resolve(process.cwd(), 'e2e/fixtures/sample-paper.pdf');
const SAMPLE_BIB_PATH = path.resolve(process.cwd(), 'e2e/fixtures/sample-reference.bib');

const PAPER_TITLE = 'Structured Synthesis Improves Evidence Recall in Literature Reviews';
const BIB_TITLE = 'Archival Evidence Practices in Longitudinal Studies';
const VALID_STAGES = new Set([
  'ingesting',
  'processing',
  'metadata',
  'verifying',
  'extracting',
  'indexing',
]);
const VALID_CONFIDENCES = new Set(['supported', 'partially-supported', 'uncertain']);

interface PassageAnchorPayload {
  readonly libraryEntryId: string;
  readonly version: number;
  readonly page: number;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
}

interface EvidenceItemPayload {
  readonly id: string;
  readonly entryId: string;
  readonly dimensionId: string;
  readonly text: string;
  readonly itemKind: string;
  readonly reviewStatus: string;
  readonly confidence: string;
  readonly anchor: PassageAnchorPayload | null;
}

interface DimensionPayload {
  readonly dimensionId: string;
  readonly state: string;
  readonly items: readonly EvidenceItemPayload[];
}

interface EntryDetailPayload {
  readonly id: string;
  readonly origin: string;
  readonly contentState: string;
  readonly verificationStatus: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly dimensions: readonly DimensionPayload[];
  readonly inclusions: ReadonlyArray<{
    readonly projectId: string;
    readonly entryId: string;
    readonly status: string;
    readonly origin: string;
  }>;
  readonly job: { readonly id: string; readonly status: string; readonly stage: string } | null;
}

interface IngestionJobPayload {
  readonly id: string;
  readonly entryId: string;
  readonly status: string;
  readonly stage: string;
}

interface ProjectInclusionPayload {
  readonly projectId: string;
  readonly entryId: string;
  readonly status: string;
  readonly origin: string;
}

interface StoredCanvasNode {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly provenance: {
    readonly origin: string;
    readonly edited?: boolean;
    readonly anchor?: PassageAnchorPayload;
    readonly by?: string;
  };
}

interface StoredCanvasEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly relationType: string;
  readonly anchor?: PassageAnchorPayload;
  readonly provenance: { readonly origin: string };
}

interface StoredProjectPayload {
  readonly id: string;
  readonly canvas: {
    readonly schemaVersion: number;
    readonly nodes: readonly StoredCanvasNode[];
    readonly edges: readonly StoredCanvasEdge[];
  };
}

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

/** Drag a connector out of `from`'s right handle and drop it on `to`. */
async function connectCards(page: Page, from: Locator, to: Locator): Promise<void> {
  await from.hover();
  const start = await centerOf(from.locator('[data-testid="handle-source-right"]'));
  const end = await centerOf(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
}

async function waitForWorkspaceReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => (window as unknown as { __ROOT_INITIALIZED__?: boolean }).__ROOT_INITIALIZED__ === true,
    undefined,
    { timeout: 15_000 },
  );
  if (await page.getByTestId('library-view').isVisible().catch(() => false)) {
    await page.getByTestId('btn-library-back-to-canvas').click();
  }
  await expect(page.getByTestId('canvas-view')).toBeVisible({ timeout: 15_000 });
}

test('evidence library milestone 1 exit check', async ({ dashboard: page }) => {
  test.setTimeout(120_000);

  // Capture Project 1 id created by the dashboard fixture.
  const project1Id = await page.evaluate(() => localStorage.getItem('root-ui:active-project-id'));
  expect(project1Id).toBeTruthy();

  // ---------------------------------------------------------------------------
  // 1. Upload fixture PDF from inside Project 1 → processing → full-text & verified
  //    (Requirements 20.1, 20.2)
  // ---------------------------------------------------------------------------
  await page.getByTestId('view-mode-library').click();
  await expect(page.getByTestId('library-view')).toBeVisible();

  let uploadStatus = 0;
  let uploadPayload: {
    entry: { id: string; contentState: string };
    job: { id: string; status: string; stage: string };
  } | null = null;
  let resolveUpload!: () => void;
  let rejectUpload!: (err: unknown) => void;
  const uploadDone = new Promise<void>((resolve, reject) => {
    resolveUpload = resolve;
    rejectUpload = reject;
  });
  const uploadRoute = '**/api/library/entries*';
  const uploadHandler = async (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    try {
      const res = await route.fetch();
      uploadStatus = res.status();
      const body = await res.body();
      uploadPayload = JSON.parse(body.toString('utf8')) as {
        entry: { id: string; contentState: string };
        job: { id: string; status: string; stage: string };
      };
      await route.fulfill({ response: res, body });
      resolveUpload();
    } catch (err) {
      rejectUpload(err);
      await route.abort();
    }
  };
  await page.route(uploadRoute, uploadHandler);
  await page.getByTestId('input-upload-pdf').setInputFiles(SAMPLE_PDF_PATH);
  await uploadDone;
  await page.unroute(uploadRoute, uploadHandler);

  expect(uploadStatus).toBe(201);
  expect(uploadPayload).not.toBeNull();
  const paperEntryId = uploadPayload!.entry.id;
  expect(paperEntryId).toBeTruthy();
  expect(uploadPayload!.entry.contentState).toBe('processing');
  expect(['queued', 'running']).toContain(uploadPayload!.job.status);
  expect(VALID_STAGES.has(uploadPayload!.job.stage)).toBe(true);

  const paperRow = page.getByTestId(`library-entry-${paperEntryId}`);
  await expect(paperRow).toBeVisible({ timeout: 15_000 });

  // If the entry is still in processing when the row first renders, confirm the
  // displayed Pipeline_Stage label is visible before it finishes.
  if ((await paperRow.getAttribute('data-content-state')) === 'processing') {
    await expect(page.getByTestId(`library-entry-job-stage-${paperEntryId}`)).toContainText(/Stage:/i);
  }

  // Wait within 60 seconds for full-text + succeeded job.
  await expect(paperRow).toHaveAttribute('data-content-state', 'full-text', { timeout: 60_000 });
  await expect(page.getByTestId(`library-entry-content-state-${paperEntryId}`)).toHaveText('Full text');
  await expect(page.getByTestId(`library-entry-job-status-${paperEntryId}`)).toHaveText(/Succeeded/i, {
    timeout: 60_000,
  });
  await expect(page.getByTestId(`library-entry-select-${paperEntryId}`)).toHaveText(PAPER_TITLE);

  // ---------------------------------------------------------------------------
  // 2. Open entry detail → inspect findings, verify Source_Reader highlights,
  //    and accept one candidate finding (Requirements 20.3, 20.4)
  // ---------------------------------------------------------------------------
  await page.getByTestId(`library-entry-select-${paperEntryId}`).click();
  await expect(page.getByTestId(`library-entry-detail-${paperEntryId}`)).toBeVisible();
  await expect(page.getByTestId('detail-verification-status')).toHaveText('Verified');
  await expect(page.getByTestId('dimension-state-badge-findings')).toHaveText('Found');

  const detailBeforeAccept = (await (
    await page.request.get(`/api/library/entries/${paperEntryId}`)
  ).json()) as EntryDetailPayload;
  expect(detailBeforeAccept.contentState).toBe('full-text');
  expect(detailBeforeAccept.verificationStatus).toBe('verified');
  expect(detailBeforeAccept.job?.status).toBe('succeeded');

  const findingsDim = detailBeforeAccept.dimensions.find((d) => d.dimensionId === 'findings');
  expect(findingsDim).toBeDefined();
  expect(findingsDim!.state).toBe('found');
  expect(findingsDim!.items.length).toBeGreaterThanOrEqual(1);

  for (const item of findingsDim!.items) {
    expect(item.reviewStatus).toBe('candidate');
    expect(VALID_CONFIDENCES.has(item.confidence)).toBe(true);
    expect(item.anchor).not.toBeNull();

    await expect(page.getByTestId(`item-ai-proposal-${item.id}`)).toHaveText('AI proposal');
    await expect(page.getByTestId(`item-confidence-${item.id}`)).toHaveText(item.confidence);

    // Activate the Passage_Anchor and verify Source_Reader opens at the exact page and highlight.
    await page.getByTestId(`btn-open-anchor-${item.id}`).click();
    await expect(page.getByTestId('source-reader')).toBeVisible();
    await expect(page.getByTestId('paper-text-article')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId(`paper-text-page-${item.anchor!.page}`)).toBeVisible();
    await expect(page.getByTestId('paper-text-anchor-highlight')).toHaveText(item.anchor!.quote);
    await page.getByTestId('source-reader-close').click();
    await expect(page.getByTestId('source-reader')).toBeHidden();
  }

  // Accept the first candidate finding.
  const acceptedFinding = findingsDim!.items[0]!;
  await page.getByTestId(`btn-item-accept-${acceptedFinding.id}`).click();
  await expect(page.getByTestId(`item-status-${acceptedFinding.id}`)).toHaveText('Accepted');

  // Snapshot all Evidence_Items & Review_Statuses after accepting 1 finding (for reload & Project 2 checks).
  const detailAfterAccept = (await (
    await page.request.get(`/api/library/entries/${paperEntryId}`)
  ).json()) as EntryDetailPayload;
  const expectedItemStatuses = detailAfterAccept.dimensions
    .flatMap((d) => d.items)
    .map((it) => ({ id: it.id, reviewStatus: it.reviewStatus }))
    .sort((a, b) => a.id.localeCompare(b.id));
  expect(expectedItemStatuses.find((x) => x.id === acceptedFinding.id)?.reviewStatus).toBe('accepted');

  // ---------------------------------------------------------------------------
  // 3. Place the Library_Entry (Source_Card) and accepted finding on Project 1's
  //    canvas (Requirement 20.4)
  // ---------------------------------------------------------------------------
  await page.getByTestId('btn-library-back-to-canvas').click();
  await expect(page.getByTestId('canvas-view')).toBeVisible();

  const placedSource = await page.evaluate(
    ({ entryId, metadata }) => {
      const actions = (window as unknown as {
        __ROOT_CANVAS_ACTIONS__: {
          placeSourceEntry(
            entry: { id: string; metadata: Readonly<Record<string, unknown>> },
            opts?: { position?: { x: number; y: number }; inclusionStatus?: string },
          ): { ok: boolean; nodeId?: string };
        };
      }).__ROOT_CANVAS_ACTIONS__;
      return actions.placeSourceEntry(
        { id: entryId, metadata },
        { position: { x: 140, y: 200 }, inclusionStatus: 'accepted' },
      );
    },
    { entryId: paperEntryId, metadata: detailAfterAccept.metadata },
  );
  expect(placedSource.ok).toBe(true);
  const sourceCardId = placedSource.nodeId!;
  expect(sourceCardId).toBeTruthy();

  const sourceCard = page.getByTestId(`node-card-${sourceCardId}`);
  await expect(sourceCard).toBeVisible();

  // Select the Source_Card and place the accepted finding from SourceCardInspector.
  await sourceCard.click();
  await expect(page.getByTestId('source-card-inspector')).toBeVisible();
  const placeFindingBtn = page.getByTestId(`source-inspector-place-${acceptedFinding.id}`);
  await expect(placeFindingBtn).toBeVisible({ timeout: 10_000 });
  await placeFindingBtn.click();

  // Verify 1 Source_Card, 1 finding Evidence_Card with Extracted_Provenance, and 1 extracted-from edge.
  const canvasAfterPlacement = await page.evaluate(() => {
    const store = (window as unknown as {
      __ROOT_CANVAS_STORE__: {
        getState(): { canvas: { nodes: StoredCanvasNode[]; edges: StoredCanvasEdge[] } };
      };
    }).__ROOT_CANVAS_STORE__;
    return store.getState().canvas;
  });

  const sourceNodes = canvasAfterPlacement.nodes.filter(
    (n) => n.type === 'source' && n.fields?.libraryEntryId === paperEntryId,
  );
  expect(sourceNodes).toHaveLength(1);

  const findingNodes = canvasAfterPlacement.nodes.filter((n) => n.type === 'finding');
  expect(findingNodes).toHaveLength(1);
  const findingCardId = findingNodes[0]!.id;
  expect(findingNodes[0]!.provenance.origin).toBe('extracted');
  expect(findingNodes[0]!.provenance.anchor).toEqual(acceptedFinding.anchor);

  const extractedEdges = canvasAfterPlacement.edges.filter((e) => e.relationType === 'extracted-from');
  expect(extractedEdges).toHaveLength(1);
  await expect(page.getByTestId(`connector-label-${extractedEdges[0]!.id}`)).toBeVisible();

  // ---------------------------------------------------------------------------
  // 4. Create Theme_Card, draw unanchored `supports` connector → observe
  //    `evidence-edge-unanchored`, then anchor via Source_Reader passage
  //    selection → badge clears (Requirements 20.5, 20.6)
  // ---------------------------------------------------------------------------
  await page.evaluate(() => {
    const actions = (window as unknown as {
      __ROOT_CANVAS_ACTIONS__: { select(id: string | null): void };
    }).__ROOT_CANVAS_ACTIONS__;
    actions.select(null);
  });

  await addIdea(page);
  await page.getByTestId('node-editor-type-theme').click();
  await page.getByTestId('node-editor-title').fill('Structured evidence synthesis');
  await page.getByTestId('node-editor-save').click();

  const themeCard = page
    .locator('[data-testid^="node-card-"]')
    .filter({ hasText: 'Structured evidence synthesis' });
  await expect(themeCard).toHaveCount(1);
  const themeCardId = (await themeCard.getAttribute('data-testid'))!.replace('node-card-', '');

  // Position Source_Card, Finding_Card, and Theme_Card cleanly so handle drag has a clear path.
  await page.evaluate(
    ({ srcId, fndId, thmId }) => {
      const actions = (window as unknown as {
        __ROOT_CANVAS_ACTIONS__: {
          moveNode(id: string, pos: { x: number; y: number }): void;
          select(id: string | null): void;
        };
      }).__ROOT_CANVAS_ACTIONS__;
      actions.moveNode(srcId, { x: 120, y: 180 });
      actions.moveNode(fndId, { x: 120, y: 440 });
      actions.moveNode(thmId, { x: 560, y: 180 });
      actions.select(null);
    },
    { srcId: sourceCardId, fndId: findingCardId, thmId: themeCardId },
  );

  await connectCards(page, sourceCard, themeCard);

  // Locate the newly created edge between Source_Card and Theme_Card and select it.
  const supportsEdgeId = await page.evaluate(
    ({ srcId, thmId }) => {
      const store = (window as unknown as {
        __ROOT_CANVAS_STORE__: {
          getState(): { canvas: { edges: StoredCanvasEdge[] } };
        };
      }).__ROOT_CANVAS_STORE__;
      const actions = (window as unknown as {
        __ROOT_CANVAS_ACTIONS__: { selectEdge(id: string): void };
      }).__ROOT_CANVAS_ACTIONS__;
      const edge = store
        .getState()
        .canvas.edges.find(
          (e) =>
            (e.source === srcId && e.target === thmId) ||
            (e.source === thmId && e.target === srcId),
        );
      if (edge) actions.selectEdge(edge.id);
      return edge?.id ?? null;
    },
    { srcId: sourceCardId, thmId: themeCardId },
  );
  expect(supportsEdgeId).toBeTruthy();

  // Change relation to `supports` → Passage_Prompt opens → close via "Keep unanchored".
  await expect(page.getByTestId('connector-panel')).toBeVisible();
  await page.getByTestId('connector-relation').selectOption('supports');
  await expect(page.getByTestId('passage-prompt')).toBeVisible();
  await page.getByTestId('passage-prompt-close').click();
  await expect(page.getByTestId('passage-prompt')).toBeHidden();

  // While unanchored, the `evidence-edge-unanchored` badge appears on the connector.
  await expect(page.getByTestId(`connector-issue-badge-${supportsEdgeId!}`)).toBeVisible();
  await expect(page.getByTestId(`connector-issue-badge-${supportsEdgeId!}`)).toHaveText('No passage anchor');

  // Anchor the connector by selecting a passage in Source_Reader (Page 2).
  await page.getByTestId('btn-anchor-connector').click();
  await expect(page.getByTestId('passage-prompt')).toBeVisible();
  await page.getByTestId('passage-prompt-select-passage').click();

  await expect(page.getByTestId('source-reader')).toBeVisible();
  await expect(page.getByTestId('paper-text-pick-banner')).toBeVisible();
  await expect(page.getByTestId('paper-text-page-2')).toBeVisible({ timeout: 15_000 });

  const selectedPassageQuote = await page.evaluate(() => {
    const blocks = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="paper-text-page-2"] [data-paper-block-index]'),
    );
    const target =
      blocks.find((el) => /reduced citation verification errors/i.test(el.textContent ?? '')) ??
      blocks[blocks.length - 1];
    if (!target) return null;

    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const textNode = walker.nextNode();
    if (!textNode || !textNode.textContent) return null;

    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, textNode.textContent.length);
    const sel = window.getSelection();
    if (!sel) return null;
    sel.removeAllRanges();
    sel.addRange(range);
    return textNode.textContent;
  });
  expect(selectedPassageQuote).toBeTruthy();

  await expect(page.getByTestId('paper-text-select-passage')).toBeVisible();
  await page.getByTestId('paper-text-select-passage').click();
  await expect(page.getByTestId('source-reader')).toBeHidden();

  // Badge clears from the connector, Source_Card, and Theme_Card; anchor is persisted.
  await expect(page.getByTestId(`connector-issue-badge-${supportsEdgeId!}`)).toHaveCount(0);
  await expect(sourceCard.getByTestId('node-evidence-badge')).toHaveCount(0);
  await expect(themeCard.getByTestId('node-evidence-badge')).toHaveCount(0);
  await expect(page.getByTestId('connector-anchor')).toContainText('p. 2');
  await expect(page.getByTestId('connector-anchor')).toContainText(selectedPassageQuote!);

  const anchoredEdgeBeforeReload = await page.evaluate(
    (edgeId) => {
      const store = (window as unknown as {
        __ROOT_CANVAS_STORE__: {
          getState(): { canvas: { edges: StoredCanvasEdge[] } };
        };
      }).__ROOT_CANVAS_STORE__;
      return store.getState().canvas.edges.find((e) => e.id === edgeId) ?? null;
    },
    supportsEdgeId!,
  );
  expect(anchoredEdgeBeforeReload?.anchor?.page).toBe(2);
  expect(anchoredEdgeBeforeReload?.anchor?.quote).toBe(selectedPassageQuote);

  // Snapshot card & edge provenance origins before reload.
  const preReloadSnapshot = await page.evaluate(() => {
    const store = (window as unknown as {
      __ROOT_CANVAS_STORE__: {
        getState(): { canvas: { nodes: StoredCanvasNode[]; edges: StoredCanvasEdge[] } };
      };
    }).__ROOT_CANVAS_STORE__;
    const { nodes, edges } = store.getState().canvas;
    return {
      nodes: nodes.map((n) => ({ id: n.id, type: n.type, origin: n.provenance.origin })).sort((a, b) => a.id.localeCompare(b.id)),
      edges: edges.map((e) => ({ id: e.id, relationType: e.relationType, origin: e.provenance.origin })).sort((a, b) => a.id.localeCompare(b.id)),
    };
  });

  await waitForSaved(page);

  // ---------------------------------------------------------------------------
  // 5. Import 1-entry BibTeX fixture → 1 metadata-only entry, no failed job
  //    (Requirement 20.7)
  // ---------------------------------------------------------------------------
  await page.getByTestId('view-mode-library').click();
  await expect(page.getByTestId('library-view')).toBeVisible();

  await page.getByTestId('input-import-references').setInputFiles(SAMPLE_BIB_PATH);
  await expect(page.getByTestId('reference-import-report')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('import-report-added')).toHaveText('Added: 1');
  await expect(page.getByTestId('import-report-skipped')).toHaveText('Skipped: 0');

  const bibRow = page.locator('article[data-testid^="library-entry-"]').filter({ hasText: BIB_TITLE });
  await expect(bibRow).toHaveCount(1);
  const bibEntryId = (await bibRow.getAttribute('data-testid'))!.replace('library-entry-', '');
  await expect(bibRow).toHaveAttribute('data-content-state', 'metadata-only');
  await expect(page.getByTestId(`library-entry-content-state-${bibEntryId}`)).toHaveText('Reference only, no text');

  // Wait for any background verification/resolution job for the BibTeX entry to finish,
  // and assert none of its jobs ended in `failed` status.
  await expect
    .poll(
      async () => {
        const jobs = (await (await page.request.get('/api/library/jobs')).json()) as IngestionJobPayload[];
        const bibJobs = jobs.filter((j) => j.entryId === bibEntryId);
        if (bibJobs.some((j) => j.status === 'failed')) return 'failed';
        if (bibJobs.some((j) => j.status === 'queued' || j.status === 'running')) return 'active';
        return 'settled';
      },
      { timeout: 30_000 },
    )
    .toBe('settled');

  await expect(bibRow).toHaveAttribute('data-content-state', 'metadata-only');

  // ---------------------------------------------------------------------------
  // 6. Reload the page → verify everything persists unchanged (Requirement 20.8)
  // ---------------------------------------------------------------------------
  await page.reload();
  await waitForWorkspaceReady(page);

  // Verify Project 1's canvas cards, connectors, Passage_Anchor, and Provenance origins.
  await expect(page.getByTestId(`node-card-${sourceCardId}`)).toBeVisible();
  await expect(page.getByTestId(`node-card-${findingCardId}`)).toBeVisible();
  await expect(page.getByTestId(`node-card-${themeCardId}`)).toBeVisible();
  await expect(page.getByTestId(`connector-issue-badge-${supportsEdgeId!}`)).toHaveCount(0);

  const storedProject1 = (await (
    await page.request.get(`/api/projects/${project1Id!}`)
  ).json()) as StoredProjectPayload;
  const postReloadNodes = storedProject1.canvas.nodes
    .map((n) => ({ id: n.id, type: n.type, origin: n.provenance.origin }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const postReloadEdges = storedProject1.canvas.edges
    .map((e) => ({ id: e.id, relationType: e.relationType, origin: e.provenance.origin }))
    .sort((a, b) => a.id.localeCompare(b.id));
  expect(postReloadNodes).toEqual(preReloadSnapshot.nodes);
  expect(postReloadEdges).toEqual(preReloadSnapshot.edges);

  const reloadedSupportsEdge = storedProject1.canvas.edges.find((e) => e.id === supportsEdgeId);
  expect(reloadedSupportsEdge?.relationType).toBe('supports');
  expect(reloadedSupportsEdge?.anchor?.page).toBe(2);
  expect(reloadedSupportsEdge?.anchor?.quote).toBe(selectedPassageQuote);

  // Verify both Library_Entries & Content_States, plus Evidence_Items & Review_Statuses.
  await page.getByTestId('view-mode-library').click();
  await expect(page.getByTestId('library-view')).toBeVisible();
  await expect(page.getByTestId(`library-entry-${paperEntryId}`)).toHaveAttribute('data-content-state', 'full-text');
  await expect(page.getByTestId(`library-entry-${bibEntryId}`)).toHaveAttribute('data-content-state', 'metadata-only');
  await expect(page.getByTestId(`library-entry-content-state-${bibEntryId}`)).toHaveText('Reference only, no text');

  const detailAfterReload = (await (
    await page.request.get(`/api/library/entries/${paperEntryId}`)
  ).json()) as EntryDetailPayload;
  const reloadedItemStatuses = detailAfterReload.dimensions
    .flatMap((d) => d.items)
    .map((it) => ({ id: it.id, reviewStatus: it.reviewStatus }))
    .sort((a, b) => a.id.localeCompare(b.id));
  expect(reloadedItemStatuses).toEqual(expectedItemStatuses);

  // ---------------------------------------------------------------------------
  // 7. Create Project 2 and include the uploaded entry from Library_View
  //    (Requirement 20.9)
  // ---------------------------------------------------------------------------
  await page.getByTestId('btn-library-back-to-canvas').click();
  await expect(page.getByTestId('canvas-view')).toBeVisible();

  await page.getByTestId('btn-new-project').click();
  const intakeDialog = page.getByTestId('intake');
  if (await intakeDialog.isVisible({ timeout: 3_000 }).catch(() => false)) {
    await page.getByTestId('intake-skip').click();
  }

  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('root-ui:active-project-id')))
    .not.toBe(project1Id);
  const project2Id = (await page.evaluate(() => localStorage.getItem('root-ui:active-project-id')))!;
  expect(project2Id).toBeTruthy();

  await page.getByTestId('view-mode-library').click();
  await expect(page.getByTestId('library-view')).toBeVisible();
  await expect(page.locator('article[data-testid^="library-entry-"]')).toHaveCount(2);

  await page.getByTestId(`library-entry-select-${paperEntryId}`).click();
  await expect(page.getByTestId(`library-entry-detail-${paperEntryId}`)).toBeVisible();
  await page.getByTestId('btn-include-in-active-project').click();

  await expect(page.getByTestId(`detail-inclusion-${project2Id}`)).toBeVisible();
  await expect(page.getByTestId(`detail-inclusion-status-${project2Id}`)).toHaveText('Accepted');

  // Verify Project 2 has 1 accepted inclusion (origin: researcher), same Evidence_Items,
  // and still exactly 1 Ingestion_Job for the uploaded entry.
  const project2Inclusions = (await (
    await page.request.get(`/api/projects/${project2Id}/inclusions`)
  ).json()) as ProjectInclusionPayload[];
  const matchingInclusions = project2Inclusions.filter((inc) => inc.entryId === paperEntryId);
  expect(matchingInclusions).toHaveLength(1);
  expect(matchingInclusions[0]!.status).toBe('accepted');
  expect(matchingInclusions[0]!.origin).toBe('researcher');

  const detailInProject2 = (await (
    await page.request.get(`/api/library/entries/${paperEntryId}`)
  ).json()) as EntryDetailPayload;
  const project2ItemStatuses = detailInProject2.dimensions
    .flatMap((d) => d.items)
    .map((it) => ({ id: it.id, reviewStatus: it.reviewStatus }))
    .sort((a, b) => a.id.localeCompare(b.id));
  expect(project2ItemStatuses).toEqual(expectedItemStatuses);

  const allJobs = (await (await page.request.get('/api/library/jobs')).json()) as IngestionJobPayload[];
  const paperJobs = allJobs.filter((j) => j.entryId === paperEntryId);
  expect(paperJobs).toHaveLength(1);
});
