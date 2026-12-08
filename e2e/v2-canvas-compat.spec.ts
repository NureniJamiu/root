/**
 * Schema v2 compatibility e2e check (Requirements 19.8, 20.11):
 * Opens the pre-M1 version 2 canvas fixture (`e2e/fixtures/v2-canvas.json`)
 * on the M1 build and asserts that every node id, connector id, and card
 * badge rule id matches the baseline recorded on the M0 engine before M1
 * (`e2e/fixtures/v2-canvas.baseline.json`), and that neither
 * `finding-unsourced` nor `objective-without-evidence` appears as a card badge.
 */
import fs from 'node:fs';
import path from 'node:path';

import { expect, openDashboard, test } from './fixtures';

interface V2CanvasFixture {
  id: string;
  schemaVersion: number;
  title: string;
  workspace?: {
    intake?: { answer: string; answeredAt: string };
    focusStage?: string;
  };
  updatedAt: string;
  nodes: unknown[];
  edges: unknown[];
}

interface V2Baseline {
  schemaVersion: number;
  commit: string;
  nodeIds: string[];
  edgeIds: string[];
  cardBadges: Record<string, string[]>;
}

const FIXTURES_DIR = path.resolve(process.cwd(), 'e2e/fixtures');

function loadFixture(): V2CanvasFixture {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'v2-canvas.json'), 'utf8')) as V2CanvasFixture;
}

function loadBaseline(): V2Baseline {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'v2-canvas.baseline.json'), 'utf8')) as V2Baseline;
}

const OBSERVATION_ONLY_RULE_IDS = ['finding-unsourced', 'objective-without-evidence'] as const;

test('version 2 canvas fixture opens with baseline nodes, connectors and card badge rule ids', async ({
  dashboard: page,
}) => {
  const fixture = loadFixture();
  const baseline = loadBaseline();

  // Seed a fresh project with the exact v2 fixture (using a fresh project UUID
  // to avoid collisions across parallel workers or retries).
  const projectId = crypto.randomUUID();
  const v2Canvas: V2CanvasFixture = { ...fixture, id: projectId };
  const created = await page.request.post('/api/projects', {
    data: { id: projectId, title: v2Canvas.title, canvas: v2Canvas },
  });
  expect(created.ok(), `project creation failed: ${created.status()} ${await created.text()}`).toBeTruthy();

  // Open the seeded project in the M1 browser build.
  await page.evaluate((id) => localStorage.setItem('root-ui:active-project-id', id), projectId);
  await openDashboard(page);

  // Fit all 14 cards into the viewport so React Flow renders every node and edge
  // (`onlyRenderVisibleElements` is enabled on the canvas).
  await page.getByTestId('btn-fit').click();

  // 1. Assert exact node IDs (all baseline nodes present, no extra nodes added).
  const nodeCards = page.locator('[data-testid^="node-card-"]');
  await expect(nodeCards).toHaveCount(baseline.nodeIds.length, { timeout: 15_000 });
  const renderedNodeIds = (
    await nodeCards.evaluateAll((els) =>
      els.map((el) => (el.getAttribute('data-testid') ?? '').replace(/^node-card-/, '')),
    )
  ).sort();
  expect(renderedNodeIds).toEqual([...baseline.nodeIds].sort());

  // 2. Assert exact connector (edge) IDs (all baseline edges present, no extra edges added).
  const connectorGroups = page.locator('g[data-testid^="connector-"]');
  await expect(connectorGroups).toHaveCount(baseline.edgeIds.length, { timeout: 15_000 });
  const renderedEdgeIds = (
    await connectorGroups.evaluateAll((els) =>
      els.map((el) => (el.getAttribute('data-testid') ?? '').replace(/^connector-/, '')),
    )
  ).sort();
  expect(renderedEdgeIds).toEqual([...baseline.edgeIds].sort());

  // 3. Assert every node's displayed card badge rule IDs match the pre-M1 baseline,
  //    unbadged nodes have no badge, and no card displays an observation-only rule badge.
  for (const nodeId of baseline.nodeIds) {
    const expectedRuleIds = [...(baseline.cardBadges[nodeId] ?? [])].sort();
    const badge = page.getByTestId(`node-card-${nodeId}`).getByTestId('node-evidence-badge');
    if (expectedRuleIds.length === 0) {
      await expect(badge).toHaveCount(0);
    } else {
      await expect(badge).toHaveCount(1);
      const attr = await badge.getAttribute('data-rule-ids');
      const actualRuleIds = (attr ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .sort();
      expect(actualRuleIds).toEqual(expectedRuleIds);
      for (const forbidden of OBSERVATION_ONLY_RULE_IDS) {
        expect(actualRuleIds).not.toContain(forbidden);
      }
    }
  }

  // Global check: no rendered card badge anywhere carries finding-unsourced or objective-without-evidence.
  const allBadgeRuleIds = await page
    .getByTestId('node-evidence-badge')
    .evaluateAll((els) =>
      els.flatMap((el) =>
        (el.getAttribute('data-rule-ids') ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    );
  for (const forbidden of OBSERVATION_ONLY_RULE_IDS) {
    expect(allBadgeRuleIds).not.toContain(forbidden);
  }

  // Confirm the migrated canvas returned by the API preserved the graph and workspace state.
  const stored = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as {
    canvas: {
      schemaVersion: number;
      nodes: Array<{ id: string }>;
      edges: Array<{ id: string }>;
      workspace?: { intake?: { answer: string }; focusStage?: string };
    };
  };
  expect(stored.canvas.schemaVersion).toBe(3);
  expect(stored.canvas.nodes.map((n) => n.id).sort()).toEqual([...baseline.nodeIds].sort());
  expect(stored.canvas.edges.map((e) => e.id).sort()).toEqual([...baseline.edgeIds].sort());
  expect(stored.canvas.workspace).toMatchObject({
    intake: { answer: 'objectives-drafted' },
    focusStage: 'problem',
  });
});
