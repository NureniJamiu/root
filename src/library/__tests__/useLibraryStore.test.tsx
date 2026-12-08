/**
 * Unit tests for `useLibraryStore`, `buildLibraryGraphView`, `graphWithLibrary`
 * caching, `OBSERVATION_ONLY_RULES` badge filtering, and live recomputation
 * when an inclusion status changes or a Library_Entry is deleted
 * (Requirements 14.9, 14.12, 14.13, 14.17).
 */

import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveReactFlowGraph } from '../../canvas/useReactFlowGraph';
import {
  CANVAS_SCHEMA_VERSION,
  OBSERVATION_ONLY_RULES,
  badgeIssuesByEdge,
  badgeIssuesByNode,
  badgeIssuesFor,
  badgeIssuesForEdge,
  graphWithLibrary,
  issuesByNode,
  researcherProvenance,
  runRules,
  stageStates,
  useCanvasStore,
} from '../../data';
import { extractedProvenance } from '../../data/model/provenance';
import type { Canvas, Edge, Node } from '../../data';
import { NodeCard } from '../../nodes/NodeCard';
import type { IngestionJob, LibraryEntrySummary, ProjectInclusion } from '../api';
import { buildLibraryGraphView, libraryActions, useLibraryStore } from '../useLibraryStore';

vi.mock('reactflow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('reactflow')>();
  return {
    ...actual,
    Handle: () => null,
    Position: actual.Position,
  };
});

function makeEntry(overrides: Partial<LibraryEntrySummary> & { id: string }): LibraryEntrySummary {
  return {
    contentState: 'full-text',
    verificationStatus: 'verified',
    origin: 'researcher',
    sourceQuality: 'not-assessed',
    metadata: { title: `Paper ${overrides.id}` },
    registryRecord: null,
    originalMime: 'application/pdf',
    originalSha256: null,
    pageNotes: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    jobStatus: 'succeeded',
    jobStage: 'indexing',
    suspectedDuplicateIds: [],
    paperTextVersions: [1],
    ...overrides,
  };
}

function makeInclusion(
  projectId: string,
  entryId: string,
  status: ProjectInclusion['status'] = 'accepted',
): ProjectInclusion {
  return {
    projectId,
    entryId,
    status,
    origin: 'researcher',
    reason: null,
    relevance: 'not-assessed',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeNode(overrides: Partial<Node> & Pick<Node, 'id' | 'type' | 'title'>): Node {
  return {
    body: '',
    images: [],
    fields: {},
    collapsed: false,
    position: { x: 0, y: 0 },
    provenance: researcherProvenance(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeEdge(
  overrides: Partial<Edge> & Pick<Edge, 'id' | 'source' | 'target' | 'relationType'>,
): Edge {
  return {
    sourceSide: 'right',
    targetSide: 'left',
    sourcePinned: false,
    targetPinned: false,
    provenance: researcherProvenance(),
    ...overrides,
  };
}

function makeCanvas(nodes: Node[], edges: Edge[] = []): Canvas {
  return {
    schemaVersion: CANVAS_SCHEMA_VERSION,
    id: 'canvas-1',
    title: 'Test canvas',
    nodes,
    edges,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  libraryActions.reset();
});

afterEach(() => {
  libraryActions.reset();
  vi.restoreAllMocks();
});

describe('buildLibraryGraphView and useLibraryStore', () => {
  it('returns undefined before library state is loaded', () => {
    const state = useLibraryStore.getState();
    expect(state.loaded).toBe(false);
    expect(state.libraryGraphView).toBeUndefined();
    expect(buildLibraryGraphView(state)).toBeUndefined();
  });

  it('builds inclusions and entry→versions maps for the active project', () => {
    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries(
      [
        makeEntry({ id: 'e1', paperTextVersions: [1, 2] }),
        makeEntry({ id: 'e2', contentState: 'metadata-only', paperTextVersions: [] }),
      ],
    );
    libraryActions.setProjectInclusions('proj-1', [
      makeInclusion('proj-1', 'e1', 'accepted'),
      makeInclusion('proj-1', 'e2', 'candidate'),
    ]);
    libraryActions.setProjectInclusions('proj-2', [
      makeInclusion('proj-2', 'e2', 'accepted'),
    ]);

    const view1 = useLibraryStore.getState().libraryGraphView;
    expect(view1).toBeDefined();
    expect(view1?.inclusions.get('e1')).toBe('accepted');
    expect(view1?.inclusions.get('e2')).toBe('candidate');
    expect([...(view1?.entries.get('e1') ?? [])]).toEqual([1, 2]);
    expect([...(view1?.entries.get('e2') ?? [])]).toEqual([]);

    const view2 = buildLibraryGraphView(useLibraryStore.getState(), 'proj-2');
    expect(view2?.inclusions.get('e1')).toBeUndefined();
    expect(view2?.inclusions.get('e2')).toBe('accepted');
  });

  it('keeps libraryGraphView defined (empty maps) after deleting the last entry', () => {
    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries([makeEntry({ id: 'e1', paperTextVersions: [1] })]);
    libraryActions.setProjectInclusions('proj-1', [makeInclusion('proj-1', 'e1', 'accepted')]);

    libraryActions.removeEntryLocal('e1');

    const view = useLibraryStore.getState().libraryGraphView;
    expect(view).toBeDefined();
    expect(view?.entries.size).toBe(0);
    expect(view?.inclusions.size).toBe(0);
  });

  it('syncs job status and stage onto entries via setJobs', () => {
    libraryActions.setEntries([
      makeEntry({ id: 'e1', contentState: 'processing', jobStatus: 'queued', jobStage: 'ingesting' }),
    ]);
    const job: IngestionJob = {
      id: 'job-1',
      entryId: 'e1',
      status: 'running',
      stage: 'extracting',
      stageDone: ['ingesting', 'processing', 'metadata', 'verifying'],
      failedStage: null,
      reason: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      stageStartedAt: '2026-01-01T00:00:30.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
    };
    libraryActions.setJobs([job]);

    const state = useLibraryStore.getState();
    expect(state.jobsById['job-1']).toEqual(job);
    expect(state.entries[0]?.jobStatus).toBe('running');
    expect(state.entries[0]?.jobStage).toBe('extracting');
  });
});

describe('graphWithLibrary caching and recomputation (Requirements 14.12, 14.17)', () => {
  it('reuses cached GraphView and rule results for identical (canvas, library) pairs', () => {
    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries([makeEntry({ id: 'e1', paperTextVersions: [1] })]);
    libraryActions.setProjectInclusions('proj-1', [makeInclusion('proj-1', 'e1', 'accepted')]);

    const canvas = makeCanvas([
      makeNode({ id: 's1', type: 'source', title: 'Smith 2024', fields: { libraryEntryId: 'e1' } }),
    ]);
    const lib = useLibraryStore.getState().libraryGraphView!;

    const g1 = graphWithLibrary(canvas, lib);
    const g2 = graphWithLibrary(canvas, lib);
    expect(g1).toBe(g2);
    expect(runRules(g1)).toBe(runRules(g2));
    expect(issuesByNode(g1)).toBe(issuesByNode(g2));
    expect(badgeIssuesByNode(g1)).toBe(badgeIssuesByNode(g2));
  });

  it('recomputes source-unresolved immediately when updateInclusionStatus changes status', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse(makeInclusion('proj-1', 'e1', 'rejected')),
    );

    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries([makeEntry({ id: 'e1', paperTextVersions: [1] })]);
    libraryActions.setProjectInclusions('proj-1', [makeInclusion('proj-1', 'e1', 'accepted')]);

    const canvas = makeCanvas([
      makeNode({ id: 's1', type: 'source', title: 'Smith 2024', fields: { libraryEntryId: 'e1' } }),
    ]);

    const beforeView = useLibraryStore.getState().libraryGraphView!;
    expect(badgeIssuesFor(graphWithLibrary(canvas, beforeView), 's1')).toEqual([]);

    await libraryActions.updateInclusionStatus('proj-1', 'e1', 'rejected');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects/proj-1/inclusions/e1',
      expect.objectContaining({ method: 'PUT' }),
    );

    const afterView = useLibraryStore.getState().libraryGraphView!;
    expect(afterView).not.toBe(beforeView);
    const issuesAfter = badgeIssuesFor(graphWithLibrary(canvas, afterView), 's1');
    expect(issuesAfter.map((i) => i.ruleId)).toEqual(['source-unresolved']);
  });

  it('recomputes source-unresolved and anchor-unresolved immediately when deleteEntry deletes an entry', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      jsonResponse({ deleted: true, id: 'e1' }),
    );

    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries([makeEntry({ id: 'e1', paperTextVersions: [1] })]);
    libraryActions.setProjectInclusions('proj-1', [makeInclusion('proj-1', 'e1', 'accepted')]);

    const anchor = { libraryEntryId: 'e1', version: 1, page: 1, start: 0, end: 10, quote: '0123456789' };
    const canvas = makeCanvas(
      [
        makeNode({ id: 's1', type: 'source', title: 'Smith 2024', fields: { libraryEntryId: 'e1' } }),
        makeNode({
          id: 'f1',
          type: 'finding',
          title: 'Key finding',
          provenance: extractedProvenance(anchor, { by: 'researcher' }),
        }),
        makeNode({ id: 't1', type: 'theme', title: 'Main theme' }),
      ],
      [
        makeEdge({ id: 'edge-1', source: 's1', target: 't1', relationType: 'supports', anchor }),
        makeEdge({ id: 'edge-2', source: 'f1', target: 't1', relationType: 'supports' }),
      ],
    );

    const beforeGraph = graphWithLibrary(canvas, useLibraryStore.getState().libraryGraphView);
    expect(badgeIssuesFor(beforeGraph, 's1')).toEqual([]);
    expect(badgeIssuesFor(beforeGraph, 'f1')).toEqual([]);
    expect(badgeIssuesForEdge(beforeGraph, 'edge-1')).toEqual([]);

    await libraryActions.deleteEntry('e1');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/library/entries/e1',
      expect.objectContaining({ method: 'DELETE' }),
    );

    const afterGraph = graphWithLibrary(canvas, useLibraryStore.getState().libraryGraphView);
    expect(badgeIssuesFor(afterGraph, 's1').map((i) => i.ruleId)).toEqual(['source-unresolved']);
    expect(badgeIssuesFor(afterGraph, 'f1').map((i) => i.ruleId)).toEqual(['anchor-unresolved']);
    expect(badgeIssuesForEdge(afterGraph, 'edge-1').map((i) => i.ruleId)).toEqual(['anchor-unresolved']);
  });
});

describe('OBSERVATION_ONLY_RULES filtering and connector badges (Requirements 14.9, 14.13)', () => {
  it('keeps finding-unsourced and objective-without-evidence in runRules but off card/connector badges and stageStates', () => {
    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries([]);
    libraryActions.setProjectInclusions('proj-1', []);

    // M0-style canvas: a finding with no source, a researcher objective, and a conclusion backed by the finding.
    const canvas = makeCanvas(
      [
        makeNode({ id: 'p1', type: 'problem', title: 'Problem' }),
        makeNode({
          id: 'o1',
          type: 'objective',
          title: 'Objective',
          provenance: researcherProvenance(),
        }),
        makeNode({ id: 'rq1', type: 'research-question', title: 'RQ' }),
        makeNode({ id: 'f1', type: 'finding', title: 'Unsourced finding' }),
        makeNode({ id: 'c1', type: 'conclusion', title: 'Backed conclusion' }),
      ],
      [
        makeEdge({ id: 'e-op', source: 'o1', target: 'p1', relationType: 'addresses' }),
        makeEdge({ id: 'e-rq', source: 'rq1', target: 'o1', relationType: 'addresses' }),
        makeEdge({ id: 'e-fc', source: 'f1', target: 'c1', relationType: 'supports' }),
      ],
    );

    const graph = graphWithLibrary(canvas, useLibraryStore.getState().libraryGraphView);
    const allIssues = runRules(graph);
    expect(allIssues.map((i) => i.ruleId)).toContain('finding-unsourced');
    expect(allIssues.map((i) => i.ruleId)).toContain('objective-without-evidence');

    // Card badges and connector badges must NEVER contain OBSERVATION_ONLY_RULES.
    for (const [, list] of badgeIssuesByNode(graph)) {
      for (const issue of list) {
        expect(OBSERVATION_ONLY_RULES.has(issue.ruleId)).toBe(false);
      }
    }
    for (const [, list] of badgeIssuesByEdge(graph)) {
      for (const issue of list) {
        expect(OBSERVATION_ONLY_RULES.has(issue.ruleId)).toBe(false);
      }
    }
    expect(badgeIssuesFor(graph, 'f1')).toEqual([]);
    expect(badgeIssuesFor(graph, 'o1')).toEqual([]);

    // stageStates also excludes OBSERVATION_ONLY_RULES.
    const states = stageStates(canvas, useLibraryStore.getState().libraryGraphView);
    for (const s of states) {
      for (const issue of s.issues) {
        expect(OBSERVATION_ONLY_RULES.has(issue.ruleId)).toBe(false);
      }
    }
  });

  it('attaches evidence-edge-unanchored and edge anchor-unresolved badges in deriveReactFlowGraph', () => {
    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries([makeEntry({ id: 'e1', paperTextVersions: [1] })]);
    libraryActions.setProjectInclusions('proj-1', [makeInclusion('proj-1', 'e1', 'accepted')]);

    const canvas = makeCanvas(
      [
        makeNode({ id: 's1', type: 'source', title: 'Smith 2024', fields: { libraryEntryId: 'e1' } }),
        makeNode({ id: 't1', type: 'theme', title: 'Theme 1' }),
      ],
      [
        makeEdge({ id: 'edge-unanchored', source: 's1', target: 't1', relationType: 'supports' }),
      ],
    );

    const lib = useLibraryStore.getState().libraryGraphView;
    const { edges } = deriveReactFlowGraph(canvas, { library: lib });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.data?.badgeLabel).toBe('No passage anchor');
    expect(edges[0]?.data?.badgeHint).toContain('passage anchor');

    // And the edge-only issue is not duplicated onto the Source_Card badge.
    expect(badgeIssuesFor(graphWithLibrary(canvas, lib), 's1')).toEqual([]);
  });
});

describe('NodeCard live badge recomputation', () => {
  function renderCard(nodeId: string): ReturnType<typeof render> {
    const props = {
      id: nodeId,
      data: { nodeId },
      selected: false,
      type: 'research',
      zIndex: 0,
      isConnectable: true,
      xPos: 0,
      yPos: 0,
      dragging: false,
    } as Parameters<typeof NodeCard>[0];
    return render((<NodeCard {...props} />) as ReactNode);
  }

  it('hides OBSERVATION_ONLY_RULES on NodeCard and recomputes Source_Card badge on inclusion/entry change', () => {
    const canvas = makeCanvas(
      [
        makeNode({ id: 's1', type: 'source', title: 'Smith 2024', fields: { libraryEntryId: 'e1' } }),
        makeNode({ id: 'f1', type: 'finding', title: 'Unsourced finding' }),
        makeNode({ id: 'c1', type: 'conclusion', title: 'Conclusion' }),
      ],
      [
        makeEdge({ id: 'e-fc', source: 'f1', target: 'c1', relationType: 'supports' }),
      ],
    );
    useCanvasStore.setState({ canvas });

    libraryActions.setActiveProject('proj-1');
    libraryActions.setEntries([makeEntry({ id: 'e1', paperTextVersions: [1] })]);
    libraryActions.setProjectInclusions('proj-1', [makeInclusion('proj-1', 'e1', 'accepted')]);

    // Unsourced finding must NOT render a badge for `finding-unsourced`.
    const { unmount } = renderCard('f1');
    expect(screen.queryByTestId('node-evidence-badge')).toBeNull();
    unmount();

    // Source card has no badge while accepted.
    const sourceRender = renderCard('s1');
    expect(screen.queryByTestId('node-evidence-badge')).toBeNull();

    // Rejecting the inclusion immediately shows `Source unresolved`.
    act(() => {
      libraryActions.setInclusion('proj-1', makeInclusion('proj-1', 'e1', 'rejected'));
    });
    expect(screen.getByTestId('node-evidence-badge')).toHaveTextContent('Source unresolved');

    // Re-accepting clears the badge immediately.
    act(() => {
      libraryActions.setInclusion('proj-1', makeInclusion('proj-1', 'e1', 'accepted'));
    });
    expect(screen.queryByTestId('node-evidence-badge')).toBeNull();

    // Deleting the entry immediately shows `Source unresolved`.
    act(() => {
      libraryActions.removeEntryLocal('e1');
    });
    expect(screen.getByTestId('node-evidence-badge')).toHaveTextContent('Source unresolved');
    sourceRender.unmount();
  });
});
