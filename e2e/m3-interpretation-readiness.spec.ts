/**
 * Milestone 3 exit check (`product-decisions.md` §8c, §10b, §10g):
 *   1. Upload & ingest an accepted Library entry with an accepted Evidence_Item
 *      carrying a real Passage_Anchor, and create an Objective, Hypothesis, and
 *      researcher-authored Finding on the canvas.
 *   2. Open the Checks panel → verify automatic `finding-uncompared` and
 *      `hypothesis-untested` findings appear as `Missing or broken` and zero
 *      AI calls happen.
 *   3. Open `Compare with literature` (`InterpretationDrawer`) from the Finding
 *      inspector → run mocked `ai.interpret` → verify Synthesis, explicit
 *      Limitations & caveats, clickable Passage_Anchor in Source_Reader, accept
 *      a `consistent-with` comparison, and inline-edit + accept an
 *      `Interpretation` card (`origin: 'ai'`, `edited: true`, `derived-from`),
 *      clearing `finding-uncompared`.
 *   4. Place/connect a `Source` card and set a `conflicts-with` connector →
 *      verify `PassagePrompt` triggers, pick an Evidence_Item to anchor it, and
 *      verify the conflict surfaces as `For you to decide` with its quote.
 *   5. Open the Research Review lens → verify 8-stage rollup,
 *      three-way classification counts with NO numeric score/percentage, item
 *      focus navigation, on-demand AI check (`weakness` +
 *      `needs-human-judgment`), and Markdown report export.
 *   6. Reload and verify full persistence of typed edges, anchors, and cards.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';

import { addIdea, expect, openDashboard, test, waitForSaved } from './fixtures';

const SAMPLE_PDF_PATH = path.resolve(process.cwd(), 'e2e/fixtures/sample-paper.pdf');
const cards = (page: Page) => page.locator('[data-testid^="node-card-"]');
const cardTitled = (page: Page, title: string) => cards(page).filter({ hasText: title });

async function idOf(card: Locator): Promise<string> {
  const testId = await card.getAttribute('data-testid');
  return testId!.replace('node-card-', '');
}

const allowance = { used: 1, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' };
const meta = { model: { id: 'google:gemini-3.8-flash', label: 'Gemini 3.8 Flash' }, allowance, ownKey: false };

test('M3 interpretation loop, PassagePrompt anchoring, three-way Research Review, Markdown export, and reload', async ({
  dashboard: page,
}) => {
  test.setTimeout(120_000);

  await page.route('**/api/ai/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        plan: 'pro',
        planLabel: 'Pro',
        features: [
          'ai.map',
          'ai.expand',
          'ai.rewrite',
          'ai.ask',
          'ai.capture',
          'ai.tidy',
          'ai.methodology',
          'ai.interpret',
          'ai.observe',
          'ai.extract',
          'ai.discover',
          'ai.script',
          'ai.describe',
          'ai.draft',
          'ai.review',
          'ai.research',
          'models.premium',
        ],
        allowance: { ...allowance, used: 0 },
        models: [],
        selectedModelId: null,
        activeModels: { fast: 'google:gemini-3.8-flash', smart: 'google:gemini-3.8-flash' },
        keys: [],
        appProviders: ['google'],
        acceptRates: [],
        semanticSearch: true,
        researchSources: ['Wikipedia'],
      },
    }),
  );

  // 1. Upload fixture PDF into the project's Evidence Library and accept one finding item.
  await page.getByTestId('view-mode-library').click();
  await expect(page.getByTestId('library-view')).toBeVisible();

  let uploadStatus = 0;
  let uploadEntryId = '';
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
      uploadEntryId = (JSON.parse(body.toString('utf8')) as { entry: { id: string } }).entry.id;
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
  const entryId = uploadEntryId;

  const paperRow = page.getByTestId(`library-entry-${entryId}`);
  await expect(paperRow).toHaveAttribute('data-content-state', 'full-text', { timeout: 60_000 });
  await expect(page.getByTestId(`library-entry-content-state-${entryId}`)).toHaveText('Full text');

  await page.getByTestId(`library-entry-select-${entryId}`).click();
  await expect(page.getByTestId(`library-entry-detail-${entryId}`)).toBeVisible();

  const detail = (await (await page.request.get(`/api/library/entries/${entryId}`)).json()) as {
    dimensions: Array<{
      dimensionId: string;
      items: Array<{
        id: string;
        anchor: {
          libraryEntryId: string;
          version: number;
          page: number;
          start: number;
          end: number;
          quote: string;
        } | null;
      }>;
    }>;
  };
  const findingsDim = detail.dimensions.find((d) => d.dimensionId === 'findings')!;
  const acceptedItem = findingsDim.items[0]!;
  const realAnchor = acceptedItem.anchor!;
  expect(realAnchor).not.toBeNull();

  await page.getByTestId(`btn-item-accept-${acceptedItem.id}`).click();
  await expect(page.getByTestId(`item-status-${acceptedItem.id}`)).toHaveText('Accepted');

  // Close the detail modal, then return to canvas and build Objective, Hypothesis, and researcher Finding.
  await page.getByTestId('btn-detail-close').click();
  await expect(page.getByTestId('library-detail-slot')).toBeHidden();
  await page.getByTestId('btn-library-back-to-canvas').click();
  await expect(page.getByTestId('canvas-view')).toBeVisible();

  const addStandalone = async () => {
    await page.evaluate(() =>
      (window as unknown as { __ROOT_CANVAS_ACTIONS__: { select(id: null): void } }).__ROOT_CANVAS_ACTIONS__.select(null),
    );
    await addIdea(page);
  };

  await addStandalone();
  await page.getByTestId('node-editor-type-objective').click();
  await page.getByTestId('node-editor-title').fill('Evaluate structured synthesis recall');
  await page.getByTestId('node-editor-save').click();

  await addStandalone();
  await page.getByTestId('node-editor-type-hypothesis').click();
  await page.getByTestId('node-editor-title').fill('Structured notes improve synthesis recall');
  await page.getByTestId('node-editor-save').click();

  await addStandalone();
  await page.getByTestId('node-editor-type-finding').click();
  await page.getByTestId('node-editor-title').fill('Teams using structured notes recalled 19% more evidence');
  await page.getByTestId('node-editor-save').click();

  const findingCard = cardTitled(page, 'Teams using structured notes recalled 19% more evidence');
  const hypCard = cardTitled(page, 'Structured notes improve synthesis recall');
  const findingId = await idOf(findingCard);
  const hypId = await idOf(hypCard);

  // 2. Ambient Checks panel: automatic `finding-uncompared` and `hypothesis-untested` fire with ZERO AI calls.
  const aiCallsBeforeInterpret: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/ai/') && !req.url().endsWith('/api/ai/config')) {
      aiCallsBeforeInterpret.push(req.url());
    }
  });

  await page.getByTestId('observations-toggle').click();
  await expect(page.getByTestId('observations-panel')).toBeVisible();
  await expect(
    page.getByTestId(`observation-item-rule:finding-uncompared:${findingId}:`),
  ).toHaveAttribute('data-severity', 'error');
  await expect(
    page.getByTestId(`observation-item-rule:hypothesis-untested:${hypId}:`),
  ).toHaveAttribute('data-severity', 'error');
  expect(aiCallsBeforeInterpret).toEqual([]);
  await page.getByTestId('observations-close').click();

  // 3. Open InterpretationDrawer from the Finding inspector, run mocked `ai.interpret`,
  //    verify Limitations & Source_Reader anchor, accept comparison + edited Interpretation.
  await page.route('**/api/ai/interpret', (route) =>
    route.fulfill({
      json: {
        ...meta,
        projectId: 'ignored',
        findingIds: [findingId],
        summary: 'Your 19% recall gain aligns closely with the synthesis paper.',
        limitations: ['Sample includes a single graduate seminar cohort.'],
        comparisons: [
          {
            key: 'cmp1',
            findingId,
            relation: 'consistent-with',
            libraryEntryId: entryId,
            citedAnchor: realAnchor,
            explanation: 'Both report measurable gains in evidence recall from structured synthesis.',
          },
        ],
        interpretations: [
          {
            key: 'int1',
            title: 'Structured synthesis scaffolds recall',
            body: 'Convergent gain across our field trial and prior synthesis study.',
            derivedFromFindingIds: [findingId],
            citedAnchors: [realAnchor],
            rationale: {
              justification: 'Consistent positive direction and anchored literature backing.',
              ruledOut: [{ option: 'Novelty effect only', reason: 'Observed across repeated sessions.' }],
            },
          },
        ],
        discardedCount: 0,
      },
    }),
  );

  await findingCard.click();
  await page.getByTestId('inspector-compare-literature').click();
  await expect(page.getByTestId('interpretation-drawer')).toBeVisible();
  await page.getByTestId('interpret-run').click();

  await expect(page.getByTestId('interpret-limitations')).toContainText(
    'Sample includes a single graduate seminar cohort.',
  );

  // Clicking the quoted anchor opens Source_Reader at the exact highlight.
  await page.getByTestId('interpret-anchor-cmp1').click();
  await expect(page.getByTestId('source-reader')).toBeVisible();
  await expect(page.getByTestId('paper-text-anchor-highlight')).toHaveText(realAnchor.quote);
  await page.getByTestId('source-reader-close').click();

  // Accept comparison and inline-edited interpretation.
  await page.getByTestId('interpret-accept-comparison-cmp1').click();
  await expect(page.getByTestId('interpret-comparison-cmp1')).toHaveAttribute('data-status', 'accepted');

  await page.getByTestId('interpret-edit-proposal-int1').click();
  await page.getByTestId('interpret-edit-title-int1').fill('Edited: Structured synthesis scaffolds recall');
  await page.getByTestId('interpret-accept-proposal-int1').click();
  await expect(page.getByTestId('interpret-proposal-int1')).toHaveAttribute('data-status', 'accepted');
  await page.getByTestId('interpret-close').click();

  // `finding-uncompared` is now cleared in the Checks panel!
  await page.getByTestId('observations-toggle').click();
  await expect(page.getByTestId(`observation-item-rule:finding-uncompared:${findingId}:`)).toHaveCount(0);
  await page.getByTestId('observations-close').click();

  // 4. Add a second researcher Finding and connect it with `conflicts-with` to the placed Source card
  //    → triggers PassagePrompt, anchors cleanly, and surfaces as `For you to decide`.
  await addStandalone();
  await page.getByTestId('node-editor-type-finding').click();
  await page.getByTestId('node-editor-title').fill('Unstructured notes matched recall in novices');
  await page.getByTestId('node-editor-save').click();
  const conflictFindingId = await page.evaluate(() => {
    const store = (
      window as unknown as {
        __ROOT_CANVAS_STORE__: { getState(): { canvas: { nodes: Array<{ id: string; title: string }> } } };
      }
    ).__ROOT_CANVAS_STORE__;
    return (
      store
        .getState()
        .canvas.nodes.find((n) => n.title === 'Unstructured notes matched recall in novices')?.id ?? null
    );
  });
  expect(conflictFindingId).toBeTruthy();
  if (!conflictFindingId) throw new Error('Expected conflictFindingId');

  // Locate placed Source_Card id via project API, connect, then set relation to `conflicts-with` via inspector to trigger PassagePrompt.
  const projectId = await page.evaluate(() => localStorage.getItem('root-ui:active-project-id'));
  await waitForSaved(page);
  const projectSnapshot = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as {
    canvas: { nodes: Array<{ id: string; type: string; fields?: { libraryEntryId?: string } }> };
  };
  const srcNode = projectSnapshot.canvas.nodes.find(
    (n) => n.type === 'source' && n.fields?.libraryEntryId === entryId,
  )!;
  expect(srcNode).toBeTruthy();

  await page.evaluate(
    ([fId, sId]) => {
      const actions = (
        window as unknown as {
          __ROOT_CANVAS_ACTIONS__: {
            connect: (ends: unknown) => void;
          };
        }
      ).__ROOT_CANVAS_ACTIONS__;
      actions.connect({ source: fId, target: sId, sourceSide: 'right', targetSide: 'left' });
    },
    [conflictFindingId, srcNode.id] as const,
  );

  // Select the newly added connector and switch its relation to `conflicts-with` -> PassagePrompt opens!
  await waitForSaved(page);
  const snapWithEdge = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as {
    canvas: { edges: Array<{ id: string; source: string; target: string }> };
  };
  const newEdge = snapWithEdge.canvas.edges.find(
    (e) => e.source === conflictFindingId && e.target === srcNode.id,
  )!;
  await page.evaluate((edgeId) => {
    const actions = (
      window as unknown as { __ROOT_CANVAS_ACTIONS__: { selectEdge: (id: string) => void } }
    ).__ROOT_CANVAS_ACTIONS__;
    actions.selectEdge(edgeId);
  }, newEdge.id);

  await page.getByTestId('connector-relation').selectOption('conflicts-with');
  await expect(page.getByTestId('passage-prompt')).toBeVisible();
  await page.getByTestId(`passage-prompt-item-${acceptedItem.id}`).click();
  await expect(page.getByTestId('passage-prompt')).toBeHidden();

  // 5. Open Research Review lens → verify 8 stages, three-way classification, NO score/percentage,
  //    AI review (`weakness` + `needs-human-judgment`), and Markdown export.
  await page.route('**/api/ai/review', (route) =>
    route.fulfill({
      json: {
        ...meta,
        issues: [
          {
            kind: 'claim-mismatch',
            severity: 'weakness',
            message: 'Verify whether recall gain holds beyond novice cohorts.',
            suggestion: 'Qualify subgroup scope in discussion.',
            sources: [{ kind: 'idea', ideaId: findingId }],
          },
          {
            kind: 'judgment',
            severity: 'needs-human-judgment',
            message: 'Weigh whether novice parity weakens the general synthesis claim.',
            suggestion: 'Discuss moderator analysis with supervisor.',
            sources: [],
          },
        ],
      },
    }),
  );

  await page.getByTestId('readiness-toggle').click();
  const drawer = page.getByTestId('readiness-drawer');
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId('readiness-stages').locator('[data-testid^="readiness-stage-"]')).toHaveCount(8);
  await expect(drawer).not.toContainText(/\/100|%/);

  // Conflict item appears under For you to decide.
  await expect(page.getByTestId(`readiness-item-conflict:${newEdge.id}`)).toHaveAttribute(
    'data-severity',
    'needs-human-judgment',
  );

  // Run AI semantic & judgment check.
  await page.getByTestId('readiness-ai-run').click();
  await expect(page.getByTestId('readiness-count-weakness')).toContainText(/^1/);
  await expect(drawer.getByText('Weigh whether novice parity weakens the general synthesis claim.')).toBeVisible();

  // Export Markdown report.
  const mdPending = page.waitForEvent('download');
  await page.getByTestId('readiness-export-md').click();
  const mdFile = await mdPending;
  expect(mdFile.suggestedFilename()).toMatch(/Research Review\.md$/);
  const mdText = (await readFile((await mdFile.path())!)).toString('utf8');
  expect(mdText).toContain('# Research Review');
  expect(mdText).toContain('For you to decide');
  expect(mdText).not.toMatch(/\/100|%/);

  await page.getByTestId('readiness-close').click();

  // 6. Reload and verify persistence of all M3 nodes, typed relations, anchors, and provenance.
  await waitForSaved(page);
  await page.reload();
  await openDashboard(page);

  await expect(cardTitled(page, 'Edited: Structured synthesis scaffolds recall')).toHaveCount(1);

  const afterReload = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as {
    canvas: {
      nodes: Array<{
        type: string;
        title: string;
        provenance: { origin: string; edited: boolean; ai?: { feature: string } };
      }>;
      edges: Array<{
        relationType: string;
        anchor?: { libraryEntryId: string; quote: string };
      }>;
    };
  };

  const savedInterp = afterReload.canvas.nodes.find((n) => n.type === 'interpretation')!;
  expect(savedInterp.provenance).toMatchObject({
    origin: 'ai',
    edited: true,
    ai: { feature: 'ai.interpret' },
  });

  const consistentEdge = afterReload.canvas.edges.find((e) => e.relationType === 'consistent-with');
  const conflictEdge = afterReload.canvas.edges.find((e) => e.relationType === 'conflicts-with');
  expect(consistentEdge?.anchor?.quote).toBe(realAnchor.quote);
  expect(conflictEdge?.anchor?.quote).toBe(realAnchor.quote);
});
