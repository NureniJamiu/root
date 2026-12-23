/**
 * `AppShell` — the signed-in workbench of the Root MVP (canvas, documents,
 * sidebars). Loaded with the dashboard route, so the public pages never
 * download it.
 *
 * Responsibilities (Requirements 2.1, 2.4, 3.3, 13.1–13.5):
 *
 *   - Wire the project list, active project and save pipeline (`useProjects`)
 *     to the canvas store.
 *   - Render `CanvasView` for the node graph surface (R2.1).
 *   - Render `NodeEditor` when `state.editor.openNodeId !== null` (R2.4,
 *     R3.3).
 *   - Render `DeletePrompt` when `state.deletePrompt.nodeId !== null`
 *     (R7.1–7.6).
 *   - A new project is simply an empty canvas: ideas are added from the
 *     header, with N, or by double-clicking the canvas.
 *   - ErrorBoundary and toast surface live in their own modules.
 *
 * Import boundaries (design.md §Layered Dependency Table):
 *   - `app/` sits above all other layers and may import from `canvas/`,
 *     `nodes/`, `data/`, and `persistence/`.
 *   - `nodes/` and `canvas/` must NOT import from each other's internals;
 *     this file is the only legal cross-layer junction.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AiMenu,
  AiPanel,
  AiRequestError,
  StartFromTopic,
  aiActions,
  aiApi,
  aiConfigActions,
  useAiEnabled,
  useAiFeature,
  useResearchAvailable,
} from '../ai';
import type { AiPanelTab } from '../ai';
import { CanvasView, PassagePrompt, computeChildPosition, findFreePosition, getMeasuredSizes } from '../canvas';
import type { CanvasViewControls, DragState } from '../canvas';
import {
  CANVAS_TITLE_MAX,
  aiProposalActions,
  canvasActions,
  incomingIndex,
  stageTypes,
  useAiProposalStore,
  useCanvasStore,
  visibleNodeIds,
} from '../data';
import type { IntakeAnswer, NodeType, PassageAnchor, Position, Source, StageId, UUID } from '../data';
import { IntakeDialog } from './IntakeDialog';
import type { IntakeResult } from './IntakeDialog';
import { EmptyCanvasHint } from './EmptyCanvasHint';
import { InterpretationDrawer } from './InterpretationDrawer';
import { MethodologyDrawer } from './MethodologyDrawer';
import { DataWorkspaceDrawer } from '../workspace/DataWorkspaceDrawer';
import { ReadinessDrawer } from './ReadinessDrawer';
import { StagePanel } from './StagePanel';
import { DocumentEditorContext } from '../editor/context';
import type { DocumentEditorServices } from '../editor/context';
import { insertIdeaIntoDocument, revealBlockInDocument, revealIdeaInDocument } from '../editor/bridge';
import { aiDraftToDocument, aiSelectionDraftToDocument } from '../editor/aiDraft';
import { draftFromBranch } from '../editor/draftFromBranch';
import { draftFromSelection } from '../editor/draftFromSelection';
import { uploadAsset } from '../lib/documents-api';
import {
  AppHeader,
  DashboardLayout,
  DownloadIcon,
  HistoryIcon,
  IntegrityIcon,
  NodeInspectorRail,
  ReaderIcon,
  ShareIcon,
  StructuralIndexRail,
} from '../layout';
import type { ViewMode } from '../layout';
import {
  DeletePrompt,
  NodeEditor,
  ToolbarCallbacksProvider,
} from '../nodes';
import type { DeleteMode, ToolbarCallbacks } from '../nodes';
import {
  UI_PROJECTS_OPEN_KEY,
  UI_INSPECTOR_OPEN_KEY,
} from '../persistence';
import { useOptionalAuth } from '../auth';
import { billingActions, takeBillingReturn } from '../billing';

import { SourceReader } from '../layout/SourceReader';
import type { PaperTextTarget } from '../layout/SourceReader';
import { LibraryView, useLibraryStore } from '../library';
import { useCommentsStore } from '../comments';
import type { LibraryEntryDetail } from '../library/api';
import type { EvidenceItem } from '../lib/evidence-record';
import {
  ObservationsPanel,
  observationsActions,
  useProjectObservations,
} from '../observations';
import { Button } from '../ui/Button';

import { DocumentPane } from './DocumentPane';
import { ShareDialog } from './ShareDialog';
import { HistoryDrawer } from '../history';
import { IntegrityDrawer } from '../integrity';
import { ExportDialog } from './ExportDialog';
import { showError, showInfo, showLoading, showSuccess, showWarning } from './Toasts';
import { useDocuments } from './useDocuments';
import { useProjects } from './useProjects';

// Handles for tests and the e2e suite. Development builds only.
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  const debugWindow = window as unknown as Record<string, unknown>;
  debugWindow.__ROOT_CANVAS_STORE__ = useCanvasStore;
  debugWindow.__ROOT_CANVAS_ACTIONS__ = canvasActions;
}

/* -------------------------------------------------------------------------- */
/* ToolbarCallbacks — module scope so identity is stable across renders      */
/* -------------------------------------------------------------------------- */

/**
 * The concrete callback bundle installed on the toolbar context. Reads
 * the current canvas from the store, delegates to
 * `computeChildPosition` for a non-overlapping position (using the measured
 * card sizes), and hands the result to `canvasActions.addChild`, which also
 * connects the parent to the new idea.
 *
 * Held at module scope so its identity is stable across re-renders,
 * which avoids re-triggering context consumers on every `App` render.
 */
const toolbarCallbacks: ToolbarCallbacks = {
  onAddChild(parentId: UUID) {
    const { canvas } = useCanvasStore.getState();
    const position = computeChildPosition(canvas, parentId, getMeasuredSizes());
    canvasActions.addChild(parentId, position);
  },
};

/* -------------------------------------------------------------------------- */
/* AppShell                                                                   */
/* -------------------------------------------------------------------------- */

/** Rendered size of a new card, used to centre it on a point. */
const NEW_CARD_SIZE = { width: 290, height: 140 } as const;

/** Below this width the sidebar and inspector are not shown together. */
const NARROW_VIEWPORT_QUERY = '(max-width: 1099px)';

function isNarrowViewport(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(NARROW_VIEWPORT_QUERY).matches;
}

function readPanePreference(key: string): boolean {
  try {
    const stored = localStorage.getItem(key);
    return stored !== null ? stored === 'true' : true;
  } catch {
    return true;
  }
}

function writePanePreference(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* preference is best-effort */
  }
}

const VIEW_MODE_KEY = 'root-ui:view-mode';
/** Narrowest the document column may get in split view. */
const DOC_MIN_WIDTH = 520;
/** Narrowest the canvas may get in split view. */
const CANVAS_MIN_WIDTH = 360;
const DOC_WIDTH_KEY = 'root-ui:doc-width';

function readViewMode(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_MODE_KEY);
    return stored === 'split' || stored === 'write' || stored === 'library' ? stored : 'canvas';
  } catch {
    return 'canvas';
  }
}

function readDocWidth(): number {
  try {
    const stored = Number(localStorage.getItem(DOC_WIDTH_KEY));
    return Number.isFinite(stored) && stored >= DOC_MIN_WIDTH ? stored : 640;
  } catch {
    return 640;
  }
}

/** Title and notes for an idea made from selected document text. */
export function ideaFromText(text: string): { title: string; body: string } {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= 140) return { title: clean, body: '' };
  const sentence = /^(.{20,140}?[.!?])\s/.exec(clean);
  if (sentence) return { title: sentence[1]!, body: clean };
  const cut = clean.slice(0, 140);
  const space = cut.lastIndexOf(' ');
  return { title: `${(space > 60 ? cut.slice(0, space) : cut).trim()}…`, body: clean };
}

/** Make a hidden idea visible by revealing it from its parents, one step at a time. */
function revealOnCanvas(id: UUID): void {
  const { canvas } = useCanvasStore.getState();
  if (visibleNodeIds(canvas).has(id)) return;
  const incoming = incomingIndex(canvas);
  const chain: Array<{ parent: UUID; child: UUID }> = [];
  const seen = new Set<UUID>([id]);
  let current = id;
  const visible = visibleNodeIds(canvas);
  while (!visible.has(current)) {
    const edge = (incoming.get(current) ?? []).find((e) => !seen.has(e.source));
    if (!edge) break;
    chain.unshift({ parent: edge.source, child: current });
    seen.add(edge.source);
    current = edge.source;
  }
  for (const { parent, child } of chain) {
    if (!visibleNodeIds(useCanvasStore.getState().canvas).has(child)) canvasActions.revealChild(parent, child);
  }
}

/** The stage the workspace opens on after each intake answer (D10 table). */
const INTAKE_FOCUS: Record<IntakeAnswer, StageId> = {
  'no-topic': 'topic',
  'has-topic': 'problem',
  'objectives-drafted': 'problem',
  'collected-data': 'data',
  'writing-up': 'documentation',
};

export function AppShell(): JSX.Element {
  const canvas = useCanvasStore((s) => s.canvas);
  const openNodeId = useCanvasStore((s) => s.editor.openNodeId);
  const deleteNodeId = useCanvasStore((s) => s.deletePrompt.nodeId);
  const selectedNodeId = useCanvasStore((s) => s.selection.nodeId);
  const auth = useOptionalAuth();

  const canvasControlsRef = useRef<CanvasViewControls | null>(null);
  const handleControlsReady = useCallback((controls: CanvasViewControls) => {
    canvasControlsRef.current = controls;
  }, []);
  const [activeTypeFilter, setActiveTypeFilter] = useState<NodeType | null>(null);

  // Pane open/closed state — initialized from UI preferences in localStorage.
  // On a narrow viewport opening one pane closes the other so the canvas keeps
  // room to work in; that automatic close is not remembered as a preference.
  const [isProjectsOpen, setIsProjectsOpen] = useState<boolean>(
    () => readPanePreference(UI_PROJECTS_OPEN_KEY) && !(isNarrowViewport() && readPanePreference(UI_INSPECTOR_OPEN_KEY)),
  );
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(() =>
    readPanePreference(UI_INSPECTOR_OPEN_KEY),
  );

  const setProjectsOpen = useCallback((next: boolean) => {
    setIsProjectsOpen(next);
    writePanePreference(UI_PROJECTS_OPEN_KEY, next);
    if (next && isNarrowViewport()) setIsInspectorOpen(false);
  }, []);

  const setInspectorOpen = useCallback((next: boolean) => {
    setIsInspectorOpen(next);
    writePanePreference(UI_INSPECTOR_OPEN_KEY, next);
    if (next && isNarrowViewport()) setIsProjectsOpen(false);
  }, []);

  const [viewMode, setViewModeState] = useState<ViewMode>(readViewMode);
  const setViewMode = useCallback((mode: ViewMode) => {
    setViewModeState(mode);
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch {
      /* best-effort */
    }
  }, []);
  const [docWidth, setDocWidth] = useState(readDocWidth);
  const workRef = useRef<HTMLDivElement>(null);

  const [isPanActive, setIsPanActive] = useState(false);
  const [dragInfo, setDragInfo] = useState<DragState | null>(null);

  const {
    projects,
    activeProjectId,
    activeRole,
    activeScopeKind,
    activeGrants,
    isLoading,
    saveStatus,
    createProject,
    selectProject,
    deleteProject,
    trashedProjects,
    restoreProject,
    purgeProject,
  } = useProjects({
      onActivated: () => {
        setTimeout(() => canvasControlsRef.current?.fitView(), 50);
      },
    });

  const isOwner = activeRole === 'owner';
  const canEditProject = isOwner || (activeRole === 'editor' && activeScopeKind === 'project');
  const canCommentRole =
    isOwner || activeRole === 'editor' || activeRole === 'reviewer' || activeRole === 'supervisor';

  /** Whether a collaborator has an object grant that permits `capability`. */
  const hasObjectGrant = (kind: 'node' | 'document' | 'library-entry', id: string, capability: 'view' | 'comment' | 'edit'): boolean =>
    activeGrants.some(
      (grant) =>
        grant.objectKind === kind &&
        grant.objectId === id &&
        (grant.capability === capability ||
          (capability === 'comment' && grant.capability === 'edit') ||
          capability === 'view'),
    );

  /** Project-scoped editors may edit every document; object-scoped editors only granted documents. */
  const canEditDocument = (id: string): boolean => {
    if (canEditProject) return true;
    if (activeRole !== 'editor') return false;
    return hasObjectGrant('document', id, 'edit');
  };

  const canCommentTarget = (kind: 'node' | 'document' | 'library-entry', id: string): boolean => {
    if (!canCommentRole) return false;
    if (isOwner || activeScopeKind === 'project') return true;
    return hasObjectGrant(kind, id, 'comment');
  };

  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isIntegrityOpen, setIsIntegrityOpen] = useState(false);

  useEffect(() => {
    const projectId = activeProjectId || null;
    useCommentsStore.getState().setActive(projectId);
    if (projectId) void useCommentsStore.getState().load(projectId);
  }, [activeProjectId]);

  const docs = useDocuments(activeProjectId);
  const { open: openDocument, create: createDocument, active: activeDocument } = docs;
  const canEditActiveDocument = activeDocument ? canEditDocument(activeDocument.id) : canEditProject;

  /** Make sure the document column is on screen. */
  const showDocuments = useCallback(() => {
    setViewModeState((mode) => {
      const next = mode === 'canvas' || mode === 'library' ? 'split' : mode;
      try {
        localStorage.setItem(VIEW_MODE_KEY, next);
      } catch {
        /* best-effort */
      }
      return next;
    });
  }, []);

  const focusIdea = useCallback(
    (id: UUID) => {
      if (!useCanvasStore.getState().canvas.nodes.some((n) => n.id === id)) return;
      revealOnCanvas(id);
      canvasActions.select(id);
      setViewModeState((mode) => (mode === 'write' ? 'split' : mode === 'library' ? 'canvas' : mode));
      setTimeout(() => canvasControlsRef.current?.focusNode(id), 60);
    },
    [],
  );

  const aiEnabled = useAiEnabled();
  const captureAllowed = useAiFeature('ai.capture');
  const methodologyAllowed = useAiFeature('ai.methodology');
  const interpretAllowed = useAiFeature('ai.interpret');
  const codeAllowed = useAiFeature('ai.code');
  const queryAllowed = useAiFeature('ai.query');
  const transcribeAllowed = useAiFeature('ai.transcribe');
  const [isMethodologyOpen, setMethodologyOpen] = useState(false);
  const [isDataWorkspaceOpen, setDataWorkspaceOpen] = useState(false);
  const [interpretationDrawer, setInterpretationDrawer] = useState<{ open: boolean; findingId: UUID | null }>({
    open: false,
    findingId: null,
  });
  const researchAvailable = useResearchAvailable();
  const activeDocumentTitle = activeDocument?.title ?? '';

  /** Turn document text into suggested ideas, with the canvas in view to show them. */
  const captureIdeas = useCallback(
    (text: string) => {
      setViewModeState((mode) => (mode === 'write' ? 'split' : mode));
      // Let the canvas take its place before asking where its centre is.
      setTimeout(() => {
        const center = canvasControlsRef.current?.getViewportCenter() ?? { x: 400, y: 300 };
        void aiActions.captureFromText(text, center, activeDocumentTitle);
      }, 80);
    },
    [activeDocumentTitle],
  );

  /** Where a new idea goes: below `parentId` when it is on the canvas, else free space mid-view. */
  /* ------------------------ intake and stages (D10) ---------------------- */

  /** The project the intake is open for; it only shows while that project is open. */
  const [intake, setIntake] = useState<{ readonly projectId: string; readonly rerun: boolean } | null>(null);
  const handleNewProject = useCallback(async () => {
    const id = await createProject();
    if (id) setIntake({ projectId: id, rerun: false });
  }, [createProject]);
  const handleSetStartingPoint = useCallback((id: string) => {
    if (id === activeProjectId) setIntake({ projectId: id, rerun: true });
  }, [activeProjectId]);
  const focusStage: StageId | null = canvas.workspace?.focusStage ?? null;
  // A stage with no card types yet (framework, writing) dims nothing.
  const focusTypes = useMemo(() => {
    if (focusStage === null) return null;
    const types = stageTypes(focusStage);
    return types.size > 0 ? (types as ReadonlySet<NodeType>) : null;
  }, [focusStage]);

  const placeNewIdea = useCallback((parentId: UUID | null): { position: Position; parentId: UUID | null } => {
    const { canvas: current } = useCanvasStore.getState();
    if (parentId !== null && current.nodes.some((n) => n.id === parentId)) {
      return { position: computeChildPosition(current, parentId, getMeasuredSizes()), parentId };
    }
    const center = canvasControlsRef.current?.getViewportCenter() ?? { x: 400, y: 300 };
    return {
      position: findFreePosition(
        current,
        { x: center.x - NEW_CARD_SIZE.width / 2, y: center.y - NEW_CARD_SIZE.height / 2 },
        getMeasuredSizes(),
      ),
      parentId: null,
    };
  }, []);

  // A passage lifted from the reader: a card quoting it, hung from the selected idea.
  const handleExtract = useCallback(
    (type: 'finding' | 'question', passage: string, source: Source): boolean => {
      const { title } = ideaFromText(passage);
      if (!title) return false;
      const place = placeNewIdea(useCanvasStore.getState().selection.nodeId);
      return canvasActions.createIdea({ ...place, title, body: '', type, source }) !== null;
    },
    [placeNewIdea],
  );

  // Place an accepted/verified Evidence_Item from a Source_Card inspector onto the canvas (Req 13.3–13.5, 13.9, 13.12, 13.13).
  const handlePlaceEvidenceItem = useCallback(
    (item: EvidenceItem, entry: LibraryEntryDetail) => {
      const libState = useLibraryStore.getState();
      const inclusion =
        entry.inclusions.find((i) => i.projectId === activeProjectId) ??
        (activeProjectId
          ? libState.inclusionsByProject[activeProjectId]?.find((i) => i.entryId === entry.id)
          : undefined);
      const { position } = placeNewIdea(null);
      const result = canvasActions.placeEvidenceItem(item, entry, {
        position,
        inclusionStatus: inclusion?.status ?? null,
      });
      if (!result.ok) {
        showWarning(result.message);
        return;
      }
      setTimeout(() => canvasControlsRef.current?.focusNode(result.nodeId), 60);
    },
    [activeProjectId, placeNewIdea],
  );

  // Place a finding created from a Paper_Text selection in SourceReader onto the canvas in one undo step (Req 13.11, 13.14).
  const handleExtractFinding = useCallback(
    (item: EvidenceItem) => {
      const libState = useLibraryStore.getState();
      const entrySummary = libState.entries.find((e) => e.id === item.entryId);
      const inclusion = activeProjectId
        ? libState.inclusionsByProject[activeProjectId]?.find((i) => i.entryId === item.entryId)
        : undefined;
      const { position } = placeNewIdea(null);
      const result = canvasActions.placeEvidenceItem(
        item,
        { id: item.entryId, metadata: entrySummary?.metadata ?? {} },
        {
          position,
          // SourceReader only calls onExtractFinding when the entry has an accepted inclusion;
          // still honor store inclusion status when loaded.
          ...(inclusion ? { inclusionStatus: inclusion.status } : {}),
        },
      );
      if (!result.ok) {
        showWarning(result.message);
        return;
      }
      setTimeout(() => canvasControlsRef.current?.focusNode(result.nodeId), 60);
    },
    [activeProjectId, placeNewIdea],
  );

  const handleOpenDocument = useCallback(
    (id: string) => {
      showDocuments();
      void openDocument(id);
    },
    [openDocument, showDocuments],
  );

  const handleNewDocument = useCallback(() => {
    showDocuments();
    void createDocument();
  }, [createDocument, showDocuments]);

  const handleOpenDocumentAt = useCallback(
    (documentId: string, nodeId: UUID) => {
      showDocuments();
      revealIdeaInDocument(nodeId, documentId);
      void openDocument(documentId);
    },
    [openDocument, showDocuments],
  );

  const handleDraftFromBranch = useCallback(
    (nodeId: UUID) => {
      const draft = draftFromBranch(useCanvasStore.getState().canvas, nodeId);
      if (!draft) return;
      showDocuments();
      void createDocument({ title: draft.title, content: draft.content });
    },
    [createDocument, showDocuments],
  );

  const multiSelectedIds = useCanvasStore((s) => s.multiSelectedIds);
  const handleDraftFromSelection = useCallback(() => {
    const { canvas: current, multiSelectedIds: ids } = useCanvasStore.getState();
    const draft = draftFromSelection(current, ids, { expandBranchIfSingle: false });
    if (!draft) return;
    showDocuments();
    void createDocument({ title: draft.title, content: draft.content, structure: draft.structure });
  }, [createDocument, showDocuments]);

  /* ------------------------------- AI ---------------------------------- */

  const aiBusy = useAiProposalStore((s) => s.pending !== null || s.proposal !== null);
  const [aiPanel, setAiPanel] = useState<{ open: boolean; tab: AiPanelTab }>({ open: false, tab: 'ask' });
  const [isObservationsOpen, setIsObservationsOpen] = useState(false);
  const [isReadinessOpen, setIsReadinessOpen] = useState(false);
  const [selectedLibraryEntryId, setSelectedLibraryEntryId] = useState<string | null>(null);
  const [reader, setReader] = useState<{
    open: boolean;
    url: string | null;
    paperTextTarget: PaperTextTarget | null;
    passageEdgeId: UUID | null;
  }>({ open: false, url: null, paperTextTarget: null, passageEdgeId: null });
  const [passagePromptEdgeId, setPassagePromptEdgeId] = useState<UUID | null>(null);

  const {
    currentCount: observationCount,
    deterministic: deterministicObservations,
  } = useProjectObservations(activeProjectId || null);
  const readinessErrorCount = useMemo(
    () => deterministicObservations.filter((o) => o.severity === 'error').length,
    [deterministicObservations],
  );

  // Load persisted observation dismissals for the active project without opening the panel (Reqs 17.1, 17.10).
  useEffect(() => {
    if (!activeProjectId) return;
    const controller = new AbortController();
    void observationsActions.loadDismissed(activeProjectId, controller.signal);
    return () => controller.abort();
  }, [activeProjectId]);

  const handleToggleObservations = useCallback(() => {
    setIsObservationsOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsReadinessOpen(false);
        setMethodologyOpen(false);
        setDataWorkspaceOpen(false);
        setInterpretationDrawer({ open: false, findingId: null });
        setAiPanel((p) => ({ ...p, open: false }));
        setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }));
      }
      return next;
    });
  }, []);

  const handleToggleReadiness = useCallback(() => {
    setIsReadinessOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsObservationsOpen(false);
        setMethodologyOpen(false);
        setDataWorkspaceOpen(false);
        setInterpretationDrawer({ open: false, findingId: null });
        setAiPanel((p) => ({ ...p, open: false }));
        setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }));
      }
      return next;
    });
  }, []);

  const openReadiness = useCallback(() => {
    setIsObservationsOpen(false);
    setMethodologyOpen(false);
    setDataWorkspaceOpen(false);
    setInterpretationDrawer({ open: false, findingId: null });
    setAiPanel((p) => ({ ...p, open: false }));
    setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }));
    setIsReadinessOpen(true);
  }, []);

  const openInterpretation = useCallback((findingId?: UUID) => {
    setIsObservationsOpen(false);
    setIsReadinessOpen(false);
    setMethodologyOpen(false);
    setDataWorkspaceOpen(false);
    setAiPanel((p) => ({ ...p, open: false }));
    setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }));
    setInterpretationDrawer({ open: true, findingId: findingId ?? null });
  }, []);

  const handleOpenLibraryEntry = useCallback(
    (entryId: string) => {
      setSelectedLibraryEntryId(entryId);
      setViewMode('library');
    },
    [setViewMode],
  );

  const openAiPanel = useCallback((tab: AiPanelTab) => {
    setIsObservationsOpen(false);
    setIsReadinessOpen(false);
    setMethodologyOpen(false);
    setDataWorkspaceOpen(false);
    setInterpretationDrawer({ open: false, findingId: null });
    setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }));
    setAiPanel({ open: true, tab });
  }, []);
  const openReader = useCallback((url: string | null = null) => {
    setIsObservationsOpen(false);
    setIsReadinessOpen(false);
    setMethodologyOpen(false);
    setDataWorkspaceOpen(false);
    setInterpretationDrawer({ open: false, findingId: null });
    setAiPanel((p) => ({ ...p, open: false }));
    setReader((r) => ({ open: true, url: url ?? r.url, paperTextTarget: null, passageEdgeId: null }));
  }, []);
  const handleRequestPassagePrompt = useCallback((edgeId: UUID) => {
    setPassagePromptEdgeId(edgeId);
  }, []);
  const handleSelectPassageInReader = useCallback((edgeId: UUID, entryId: string, title?: string) => {
    setPassagePromptEdgeId(null);
    setAiPanel((p) => ({ ...p, open: false }));
    setReader({
      open: true,
      url: null,
      paperTextTarget: {
        entryId,
        ...(title ? { title } : {}),
        pickPassage: true,
      },
      passageEdgeId: edgeId,
    });
  }, []);
  const handlePassageSelected = useCallback(
    (anchor: PassageAnchor) => {
      if (!reader.passageEdgeId) return;
      canvasActions.setEdgeAnchor(reader.passageEdgeId, anchor);
      setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }));
    },
    [reader.passageEdgeId],
  );
  const handleOpenPassageAnchor = useCallback((anchor: PassageAnchor) => {
    setAiPanel((p) => ({ ...p, open: false }));
    setReader({
      open: true,
      url: null,
      paperTextTarget: {
        entryId: anchor.libraryEntryId,
        version: anchor.version,
        anchor,
      },
      passageEdgeId: null,
    });
  }, []);

  const editorServices = useMemo<DocumentEditorServices>(
    () => ({
      focusIdea,
      createIdea: (text, parentId) => {
        const { title, body } = ideaFromText(text);
        if (!title) return null;
        const place = placeNewIdea(parentId);
        const id = canvasActions.createIdea({ ...place, title, body, type: 'finding' });
        return id ? { id, title } : null;
      },
      uploadImage: async (file) => {
        if (!activeProjectId) return null;
        const result = await uploadAsset(activeProjectId, file);
        if (result.ok) return result.url;
        showError(`Image not added: ${result.message}`);
        return null;
      },
      rewrite: aiEnabled
        ? async (req, onText, signal) => {
            try {
              return await aiApi.rewrite(req, onText, signal);
            } finally {
              void aiConfigActions.load(true);
            }
          }
        : undefined,
      captureIdeas: aiEnabled && captureAllowed ? captureIdeas : undefined,
      rewriteDecided: (kept) => aiApi.feedback({ feature: 'ai.rewrite', offered: 1, accepted: kept ? 1 : 0 }),
      focusLibraryEntry: handleOpenLibraryEntry,
      focusPassageAnchor: handleOpenPassageAnchor,
    }),
    [
      activeProjectId,
      focusIdea,
      aiEnabled,
      captureAllowed,
      captureIdeas,
      placeNewIdea,
      handleOpenLibraryEntry,
      handleOpenPassageAnchor,
    ],
  );

  /** Where an AI citation leads: an idea on the canvas, or a passage in a document. */
  const sourceNav = useMemo(
    () => ({
      onIdea: (id: string) => focusIdea(id),
      onPassage: (documentId: string, blockId: string | null) => {
        showDocuments();
        if (blockId) revealBlockInDocument(blockId, documentId);
        void openDocument(documentId);
      },
      documentTitle: (id: string) => docs.documents.find((d) => d.id === id)?.title ?? null,
    }),
    [focusIdea, showDocuments, openDocument, docs.documents],
  );
  const navigateTo = useCallback((path: string) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, []);

  const [draftingWithAi, setDraftingWithAi] = useState(false);

  useEffect(() => {
    void aiConfigActions.load();
  }, []);

  // Back from Stripe: apply the payment now (the webhook may still be on its way) and show the plan.
  useEffect(() => {
    const back = takeBillingReturn();
    if (!back) return;
    if (back.kind === 'cancelled') {
      // Let the first StrictMode mount/cleanup pass settle before raising the
      // toast, so it is not dropped with the container that pass mounts.
      window.setTimeout(() => showInfo('Checkout cancelled. You have not been charged.'), 0);
      return;
    }
    void (async () => {
      const status = back.sessionId ? await billingActions.confirm(back.sessionId) : null;
      if (!status) await billingActions.load(true);
      await aiConfigActions.load(true);
      if (back.kind === 'success') {
        showSuccess(status?.plan === 'pro' ? 'Welcome to Pro.' : 'Payment received. Pro turns on in a moment.');
        navigateTo('/settings?tab=billing');
      }
    })();
  }, [navigateTo]);

  // Suggestions belong to the project they were made for.
  useEffect(() => {
    aiActions.cancel();
    aiProposalActions.clear();
    setPassagePromptEdgeId(null);
    setReader((r) => (r.paperTextTarget ? { ...r, open: false, paperTextTarget: null, passageEdgeId: null } : r));
  }, [activeProjectId]);

  const callbacks = useMemo<ToolbarCallbacks>(
    () =>
      aiEnabled
        ? {
            ...toolbarCallbacks,
            onExpandWithAi: (id: UUID) => void aiActions.expandIdea(id),
            ...(researchAvailable ? { onResearchWithAi: (id: UUID) => void aiActions.researchQuestion(id) } : {}),
          }
        : toolbarCallbacks,
    [aiEnabled, researchAvailable],
  );
  const researching = useAiProposalStore((s) => s.pending?.kind === 'research');

  const [describingImages, setDescribingImages] = useState(false);
  const handleDescribeImages = useCallback(
    async (nodeId: UUID, all: boolean) => {
      if (describingImages) return;
      setDescribingImages(true);
      showLoading('Describing images…', { key: 'describe-images' });
      try {
        const count = await aiActions.describeImages(nodeId, all);
        showSuccess(
          `Described ${count} ${count === 1 ? 'image' : 'images'}. Search and Ask can now find them.`,
          { key: 'describe-images' },
        );
      } catch (error) {
        showError(error instanceof AiRequestError ? error.message : 'Describing the images failed.', {
          key: 'describe-images',
        });
      } finally {
        setDescribingImages(false);
      }
    },
    [describingImages],
  );

  /** Record the answer, open its stage, and seed what it asks for (never more). */
  const handleIntakeComplete = useCallback(
    (result: IntakeResult) => {
      setIntake(null);
      canvasActions.setWorkspace({
        intake: { answer: result.answer, answeredAt: new Date().toISOString() },
        focusStage: INTAKE_FOCUS[result.answer],
      });
      if (result.answer === 'has-topic' && result.text) {
        const place = placeNewIdea(null);
        canvasActions.createIdea({ position: place.position, title: result.text, type: 'topic' });
      } else if (result.answer === 'objectives-drafted' && result.text && aiEnabled && captureAllowed) {
        // Suggested cards only: nothing is added until the person keeps them.
        const center = canvasControlsRef.current?.getViewportCenter() ?? { x: 400, y: 300 };
        void aiActions.captureFromText(result.text, center);
      }
    },
    [placeNewIdea, aiEnabled, captureAllowed],
  );
  const handleAddOfType = useCallback(
    (type: NodeType) => canvasActions.addNode(placeNewIdea(null).position, type),
    [placeNewIdea],
  );

  const handleMapTopic = useCallback((topic: string) => {
    const center = canvasControlsRef.current?.getViewportCenter() ?? { x: 400, y: 300 };
    void aiActions.mapTopic(topic, center);
  }, []);

  const handleDraftWithAi = useCallback(
    async (nodeId: UUID) => {
      if (draftingWithAi) return;
      setDraftingWithAi(true);
      showLoading('Drafting with AI…', { key: 'ai-draft' });
      try {
        const res = await aiActions.draft(nodeId);
        const doc = aiDraftToDocument(useCanvasStore.getState().canvas, nodeId, res.draft);
        if (!doc) {
          showError('The AI draft could not be created.', { key: 'ai-draft' });
          return;
        }
        showDocuments();
        const id = await createDocument({ title: doc.title, content: doc.content, structure: doc.structure });
        if (id) showSuccess('AI draft added to Documents.', { key: 'ai-draft' });
        else showError('The AI draft could not be saved.', { key: 'ai-draft' });
      } catch (error) {
        showError(error instanceof AiRequestError ? error.message : 'The AI draft failed.', { key: 'ai-draft' });
      } finally {
        setDraftingWithAi(false);
      }
    },
    [createDocument, draftingWithAi, showDocuments],
  );

  const handleDraftSelectionWithAi = useCallback(async () => {
    if (draftingWithAi) return;
    const ids = useCanvasStore.getState().multiSelectedIds;
    if (ids.length === 0) return;
    setDraftingWithAi(true);
    showLoading('Drafting with AI…', { key: 'ai-draft' });
    try {
      const res = await aiActions.draftSelection(ids);
      const doc = aiSelectionDraftToDocument(useCanvasStore.getState().canvas, ids, res.draft);
      if (!doc) {
        showError('The AI draft could not be created.', { key: 'ai-draft' });
        return;
      }
      showDocuments();
      const id = await createDocument({ title: doc.title, content: doc.content, structure: doc.structure });
      if (id) showSuccess('AI draft added to Documents.', { key: 'ai-draft' });
      else showError('The AI draft could not be saved.', { key: 'ai-draft' });
    } catch (error) {
      showError(error instanceof AiRequestError ? error.message : 'The AI draft failed.', { key: 'ai-draft' });
    } finally {
      setDraftingWithAi(false);
    }
  }, [createDocument, draftingWithAi, showDocuments]);

  const handleInsertInDocument = useCallback((nodeId: UUID) => {
    const idea = useCanvasStore.getState().canvas.nodes.find((n) => n.id === nodeId);
    if (idea) insertIdeaIntoDocument({ id: idea.id, title: idea.title }, 'card');
  }, []);

  /** Drag the divider between canvas and document. */
  const startResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = workRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      const max = Math.max(DOC_MIN_WIDTH, rect.width - CANVAS_MIN_WIDTH);
      const next = Math.round(Math.min(max, Math.max(DOC_MIN_WIDTH, rect.right - ev.clientX)));
      setDocWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = '';
      setDocWidth((w) => {
        try {
          localStorage.setItem(DOC_WIDTH_KEY, String(w));
        } catch {
          /* best-effort */
        }
        return w;
      });
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  const handleDeleteConfirm = useCallback(
    (mode: DeleteMode) => {
      if (deleteNodeId === null) return;
      if (mode === 'nodeOnly') {
        canvasActions.deleteNodeOnly(deleteNodeId);
      } else {
        canvasActions.deleteSubtree(deleteNodeId);
      }
    },
    [deleteNodeId],
  );

  const handleDeleteCancel = useCallback(() => {
    canvasActions.closeDeletePrompt();
  }, []);

  const handleEditorClose = useCallback(() => {
    canvasActions.closeEditor();
  }, []);

  /** Add an unconnected idea in the middle of what is on screen. */
  const handleAddFreeIdea = useCallback(() => {
    const { canvas: current } = useCanvasStore.getState();
    const center = canvasControlsRef.current?.getViewportCenter() ?? { x: 400, y: 300 };
    const position = findFreePosition(
      current,
      { x: center.x - NEW_CARD_SIZE.width / 2, y: center.y - NEW_CARD_SIZE.height / 2 },
      getMeasuredSizes(),
    );
    canvasActions.addNode(position);
  }, []);

  // Selecting an idea or a connector reveals the inspector (a connector's
  // relation is changed there). Closing it is left to the header toggle so
  // the pane never disappears out from under the user.
  const revealInspector = useCallback(() => {
    setInspectorOpen(true);
  }, [setInspectorOpen]);

  // Ideas selected from outside the canvas (picking one in a card's list of
  // connected ideas) open the inspector the same way.
  const lastSelectedRef = useRef(selectedNodeId);
  useEffect(() => {
    if (selectedNodeId !== null && selectedNodeId !== lastSelectedRef.current) setInspectorOpen(true);
    lastSelectedRef.current = selectedNodeId;
  }, [selectedNodeId, setInspectorOpen]);

  const handleCanvasPaneClick = useCallback(() => {
    canvasActions.select(null);
  }, []);

  // With an idea selected, Add Idea connects the new card to it; otherwise the
  // new card stands alone in the middle of the view.
  const addIdeaParent = useMemo(
    () => canvas.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [canvas, selectedNodeId],
  );

  const handleAddIdea = useCallback(() => {
    if (addIdeaParent) toolbarCallbacks.onAddChild(addIdeaParent.id);
    else handleAddFreeIdea();
  }, [addIdeaParent, handleAddFreeIdea]);

  const handleSignOut = useCallback(async () => {
    try {
      await auth?.signOut();
    } catch (_err) {
      /* ignore */
    }
    navigateTo('/auth/login');
  }, [auth, navigateTo]);

  const handleToggleMethodology = useCallback(() => {
    setMethodologyOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsObservationsOpen(false);
        setIsReadinessOpen(false);
        setDataWorkspaceOpen(false);
        setInterpretationDrawer({ open: false, findingId: null });
        setAiPanel((p) => ({ ...p, open: false }));
      }
      return next;
    });
  }, []);

  const handleToggleDataWorkspace = useCallback(() => {
    setDataWorkspaceOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsObservationsOpen(false);
        setIsReadinessOpen(false);
        setMethodologyOpen(false);
        setInterpretationDrawer({ open: false, findingId: null });
        setAiPanel((p) => ({ ...p, open: false }));
        setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }));
      }
      return next;
    });
  }, []);

  const isReady = activeProjectId !== '';

  // Alt+1/2/3/4 switch between canvas, split, write and library, from anywhere but a form field.
  useEffect(() => {
    function handleViewKey(e: KeyboardEvent) {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const mode = ({
        Digit1: 'canvas',
        Digit2: 'split',
        Digit3: 'write',
        Digit4: 'library',
      } as const)[e.code as 'Digit1'];
      if (!mode) return;
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      e.preventDefault();
      setViewMode(mode);
    }
    window.addEventListener('keydown', handleViewKey);
    return () => window.removeEventListener('keydown', handleViewKey);
  }, [setViewMode]);

  // Global shortcuts: N adds an idea; Ctrl/Cmd+Z undoes, Shift+Z / Y redoes.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (viewMode === 'library') return;
      const target = e.target as HTMLElement | null;
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) {
        return;
      }
      if ((e.key === 'n' || e.key === 'N') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (isReady && canEditProject) {
          e.preventDefault();
          handleAddIdea();
        }
        return;
      }
      if (canEditProject && (e.metaKey || e.ctrlKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'z') {
          e.preventDefault();
          if (e.shiftKey) canvasActions.redo();
          else canvasActions.undo();
        } else if (key === 'y') {
          e.preventDefault();
          canvasActions.redo();
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleAddIdea, isReady, viewMode, canEditProject]);

  // The canvas changes width with the view: keep the selected idea (or everything) in sight.
  const firstViewRef = useRef(true);
  useEffect(() => {
    if (firstViewRef.current) {
      firstViewRef.current = false;
      return undefined;
    }
    if (viewMode === 'write' || viewMode === 'library') return undefined;
    const timer = setTimeout(() => {
      const id = useCanvasStore.getState().selection.nodeId;
      if (id) canvasControlsRef.current?.focusNode(id);
      else canvasControlsRef.current?.fitView();
    }, 80);
    return () => clearTimeout(timer);
  }, [viewMode]);

  const showLibrary = viewMode === 'library' && isOwner;
  const showCanvas = viewMode === 'canvas' || viewMode === 'split';
  const showDocs = viewMode === 'split' || viewMode === 'write';
  const selectedIdea = selectedNodeId ? canvas.nodes.find((n) => n.id === selectedNodeId) ?? null : null;

  return (
    <DocumentEditorContext.Provider value={editorServices}>
    <ToolbarCallbacksProvider value={callbacks}>
      <DashboardLayout
        isSidebarOpen={isProjectsOpen}
        rail={
          <StructuralIndexRail
            nodeCount={canvas.nodes.length}
            onClose={() => setProjectsOpen(false)}
            projects={projects}
            activeProjectId={activeProjectId}
            onSelectProject={selectProject}
            onNewProject={() => void handleNewProject()}
            onDeleteProject={isOwner ? deleteProject : undefined}
            trashedProjects={isOwner ? trashedProjects : []}
            onRestoreProject={isOwner ? restoreProject : undefined}
            onPurgeProject={isOwner ? purgeProject : undefined}
            onSetStartingPoint={isReady ? handleSetStartingPoint : undefined}
            onNavigateHome={() => navigateTo('/')}
            user={auth?.user ?? null}
            onSignOut={handleSignOut}
            documents={docs.documents}
            activeDocumentId={showDocs ? activeDocument?.id ?? null : null}
            onOpenDocument={handleOpenDocument}
            onNewDocument={isReady && canEditProject ? handleNewDocument : undefined}
            onDeleteDocument={
              isOwner || canEditProject || (activeRole === 'editor' && activeScopeKind === 'objects')
                ? (id) => void docs.remove(id)
                : undefined
            }
            canDeleteDocument={canEditDocument}
            viewMode={viewMode}
            onSelectView={setViewMode}
            canUseLibrary={isOwner}
            onOpenMethodology={isOwner ? handleToggleMethodology : undefined}
            isMethodologyOpen={isMethodologyOpen}
            methodologyDisabled={!isReady}
            onOpenDataWorkspace={isReady ? handleToggleDataWorkspace : undefined}
            isDataWorkspaceOpen={isDataWorkspaceOpen}
            dataWorkspaceDisabled={!isReady}
            onOpenChecks={handleToggleObservations}
            isChecksOpen={isObservationsOpen}
            checksCount={observationCount}
            checksDisabled={!isReady}
            onOpenReadiness={handleToggleReadiness}
            isReadinessOpen={isReadinessOpen}
            readinessCount={readinessErrorCount}
            readinessDisabled={!isReady}
            onOpenSettings={() => navigateTo('/settings')}
            onOpenProfile={() => navigateTo('/profile')}
            onOpenAcademy={() => navigateTo('/learn')}
          />
        }
        header={
          <>
            <AppHeader
            title={canvas.title || 'Untitled Project'}
            titleMaxLength={CANVAS_TITLE_MAX}
            onTitleChange={canEditProject ? (title) => canvasActions.setTitle(title) : () => undefined}
            onAddNode={handleAddIdea}
            addNodeDisabled={!isReady}
            addNodeHint={
              addIdeaParent
                ? `Add an idea connected to “${addIdeaParent.title || 'Untitled idea'}”`
                : 'Add an idea (or double-click the canvas)'
            }
            isSidebarOpen={isProjectsOpen}
            onToggleSidebar={() => setProjectsOpen(!isProjectsOpen)}
            isInspectorOpen={isInspectorOpen}
            onToggleInspector={() => setInspectorOpen(!isInspectorOpen)}
            activeTypeFilter={activeTypeFilter}
            onSelectTypeFilter={setActiveTypeFilter}
            onNavigateHome={() => navigateTo('/')}
            saveStatus={saveStatus}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            readOnly={!canEditProject}
            shareSlot={
              isOwner ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setIsShareOpen(true)}
                  className="h-8 text-[12px]"
                  title="Invite editors, reviewers or viewers"
                  icon={<ShareIcon className="w-3.5 h-3.5" />}
                  data-testid="btn-share"
                >
                  Share
                </Button>
              ) : undefined
            }
            historySlot={
              isOwner ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setIsHistoryOpen(true)}
                  className="text-[12px]"
                  title="See what changed and restore an earlier version"
                  aria-label="History"
                  icon={<HistoryIcon className="w-3.5 h-3.5" />}
                  data-testid="btn-history"
                >
                  Version history
                </Button>
              ) : undefined
            }
            exportSlot={
              isOwner ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setIsExportOpen(true)}
                  className="text-[12px]"
                  title="Download the whole project"
                  aria-label="Export project"
                  icon={<DownloadIcon className="w-3.5 h-3.5" />}
                  data-testid="btn-export"
                >
                  Export project…
                </Button>
              ) : undefined
            }
            integritySlot={
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setIsIntegrityOpen(true)}
                className="text-[12px]"
                title="See where the work came from and what checks found"
                aria-label="Integrity & sources"
                icon={<IntegrityIcon className="w-3.5 h-3.5" />}
                data-testid="btn-integrity"
              >
                Integrity &amp; sources
              </Button>
            }
            readerSlot={
              isOwner ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => (reader.open ? setReader((r) => ({ ...r, open: false })) : openReader())}
                aria-pressed={reader.open}
                disabled={!isReady}
                className={`text-[12px] ${reader.open ? 'bg-sunken-2 text-ink-strong' : ''}`}
                title="Read a web page and turn passages into cited cards"
                aria-label="Read"
                icon={<ReaderIcon className="w-3.5 h-3.5" />}
                data-testid="btn-reader"
              >
                Read web page
              </Button>
              ) : undefined
            }
            aiSlot={
              isOwner ? (
                <AiMenu
                  onMapTopic={handleMapTopic}
                  onOpenSettings={() => navigateTo('/settings?tab=ai')}
                  onOpenPanel={openAiPanel}
                  disabled={!isReady}
                />
              ) : undefined
            }
          />

          {!isOwner && (
            <div
              className="h-8 px-4 flex items-center gap-2 border-b border-rule bg-sunken text-ink-read shrink-0"
              role="status"
              data-testid="shared-role-banner"
            >
              <span className="font-sans text-[11.5px] font-medium text-muted">Shared</span>
              <span className="font-sans text-[13px]" data-testid="shared-role-message">
                {activeRole === 'editor'
                  ? activeScopeKind === 'objects'
                    ? 'Editing as editor — you can change shared documents and leave feedback.'
                    : 'Editing as editor — you can change the canvas, documents and leave feedback.'
                  : activeRole === 'viewer'
                    ? 'Viewing as viewer — this project is read-only.'
                    : `Reviewing as ${activeRole} — you can leave feedback but cannot edit.`}
              </span>
            </div>
          )}
          </>
        }
      >
          <div ref={workRef} className="flex-1 min-h-0 w-full flex overflow-hidden relative">
            {/* Evidence Library screen (never unmounts canvas so work is preserved) */}
            {showLibrary && (
              <LibraryView
                projects={projects}
                activeProjectId={activeProjectId || null}
                selectedEntryId={selectedLibraryEntryId}
                onSelectEntry={setSelectedLibraryEntryId}
                onOpenAnchor={handleOpenPassageAnchor}
                onClose={() => setViewMode('canvas')}
              />
            )}

            {/* Center: Canvas Viewport (kept mounted in write/library views so it keeps its state) */}
            <div
              className={`flex-1 min-w-0 h-full relative overflow-hidden ${showCanvas ? '' : 'hidden'}`}
              aria-hidden={!showCanvas}
            >
              <CanvasView
                onControlsReady={handleControlsReady}
                onNodeSelect={revealInspector}
                onEdgeSelect={revealInspector}
                onPaneClick={handleCanvasPaneClick}
                onDragChange={setDragInfo}
                isPanActive={isPanActive}
                onTogglePan={() => setIsPanActive((prev) => !prev)}
                highlightType={activeTypeFilter}
                focusTypes={focusTypes}
                onAiCancel={aiActions.cancel}
                onRequestPassagePrompt={handleRequestPassagePrompt}
                readOnly={!canEditProject}
              />

              {isReady && isOwner && canvas.workspace?.intake && (
                <StagePanel
                  focus={focusStage}
                  onFocus={(stage) => canvasActions.setWorkspace({ focusStage: stage ?? undefined })}
                  onAdd={handleAddOfType}
                  onShow={focusIdea}
                  onWrite={() => setViewMode('split')}
                  onRerunIntake={() => handleSetStartingPoint(activeProjectId)}
                  onMethodologyIntake={() => setMethodologyOpen(true)}
                  onOpenInterpretation={() => openInterpretation()}
                />
              )}

              {isReady && canEditProject && canvas.nodes.length === 0 && !aiBusy && (
                aiEnabled ? (
                  <StartFromTopic key={activeProjectId ?? 'empty'} onMapTopic={handleMapTopic} />
                ) : (
                  <EmptyCanvasHint />
                )
              )}

              {/* The projects could not be loaded: nothing can be saved, so say so. */}
              {!isLoading && !isReady && (
                <div
                  className="absolute inset-0 flex items-center justify-center z-20 p-4"
                  data-testid="projects-load-failed"
                >
                  <div className="max-w-[420px] bg-panel border border-rule-strong rounded-[6px] p-6 text-center">
                    <h2 className="font-sans text-[20px] font-normal text-ink-strong m-0 mb-2">
                      Your projects couldn&apos;t be loaded
                    </h2>
                    <p className="font-sans text-[13px] leading-[20px] text-ink-read m-0 mb-4">
                      Check your connection, then reload. Nothing you add here would be saved.
                    </p>
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="h-8 px-4 bg-accent hover:bg-accent-strong text-white font-sans text-[11px] rounded-[6px] cursor-pointer"
                    >
                      Reload
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Document column: beside the canvas in split view, alone in write view */}
            {showDocs && (
              <>
                {showCanvas && (
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Resize document"
                    onPointerDown={startResize}
                    className="w-1.5 -mx-[3px] h-full cursor-col-resize z-10 shrink-0 group flex justify-center"
                    data-testid="split-resizer"
                  >
                    <span className="w-px h-full bg-rule group-hover:bg-accent transition-colors" />
                  </div>
                )}
                <div
                  className={`h-full min-w-0 border-l border-rule ${showCanvas ? 'shrink-0' : 'flex-1'}`}
                  style={showCanvas ? { width: docWidth, maxWidth: `calc(100% - ${CANVAS_MIN_WIDTH}px)` } : undefined}
                >
                  <DocumentPane
                    projectId={activeProjectId}
                    docs={docs}
                    selectedIdeaTitle={selectedIdea ? selectedIdea.title : null}
                    onDraftFromSelected={() => selectedIdea && handleDraftFromBranch(selectedIdea.id)}
                    selectedCount={multiSelectedIds.length}
                    onDraftFromSelection={handleDraftFromSelection}
                    onDraftWithAiFromSelection={
                      isOwner && aiEnabled && multiSelectedIds.length > 1
                        ? () => void handleDraftSelectionWithAi()
                        : undefined
                    }
                    onDraftWithAiFromSelected={
                      isOwner && aiEnabled && selectedIdea ? () => void handleDraftWithAi(selectedIdea.id) : undefined
                    }
                    isDraftingWithAi={draftingWithAi}
                    onClosePane={() => setViewMode('canvas')}
                    readOnly={!canEditActiveDocument}
                    canComment={
                      activeDocument ? canCommentTarget('document', activeDocument.id) : canCommentRole
                    }
                    isOwner={isOwner}
                  />
                </div>
              </>
            )}

            {/* Right: Node Inspector Rail (360px) */}
            <div
              className={`h-full transition-[width,opacity] duration-200 ease-out shrink-0 overflow-hidden ${
                isInspectorOpen && showCanvas ? 'w-[360px] opacity-100' : 'w-0 opacity-0 pointer-events-none'
              }`}
              aria-hidden={!isInspectorOpen || !showCanvas}
            >
              <NodeInspectorRail
                onOpenEditor={canEditProject ? (id) => canvasActions.openEditor(id) : undefined}
                onAddChild={(id) => toolbarCallbacks.onAddChild(id)}
                dragInfo={dragInfo}
                onOpenDocumentAt={handleOpenDocumentAt}
                onInsertInDocument={canEditActiveDocument && showDocs && activeDocument ? handleInsertInDocument : undefined}
                onDraftFromBranch={canEditProject && isReady ? handleDraftFromBranch : undefined}
                onDraftWithAi={isOwner && isReady && aiEnabled ? (id) => void handleDraftWithAi(id) : undefined}
                isDraftingWithAi={draftingWithAi}
                onResearchWithAi={
                  isOwner && isReady && researchAvailable ? (id) => void aiActions.researchQuestion(id) : undefined
                }
                isResearching={researching}
                onDescribeImages={isOwner && isReady && aiEnabled ? (id, all) => void handleDescribeImages(id, all) : undefined}
                isDescribingImages={describingImages}
                onReadSource={isOwner && isReady ? (url) => openReader(url) : undefined}
                onPlaceEvidenceItem={isOwner && isReady ? handlePlaceEvidenceItem : undefined}
                onRequestPassagePrompt={isOwner && isReady ? handleRequestPassagePrompt : undefined}
                onOpenPassageAnchor={isReady ? handleOpenPassageAnchor : undefined}
                onCompareWithLiterature={isOwner && isReady ? (id) => openInterpretation(id) : undefined}
                readOnly={!canEditProject}
                projectId={activeProjectId}
                canComment={
                  selectedNodeId ? canCommentTarget('node', selectedNodeId) : canCommentRole
                }
                isOwner={isOwner}
              />
            </div>

            {isReady && (
              <SourceReader
                open={reader.open}
                initialUrl={reader.url}
                onClose={() => setReader((r) => ({ ...r, open: false, paperTextTarget: null, passageEdgeId: null }))}
                onExtract={handleExtract}
                paperTextTarget={reader.paperTextTarget}
                projectId={activeProjectId}
                onExtractFinding={handleExtractFinding}
                {...(reader.passageEdgeId ? { onSelectPassage: handlePassageSelected } : {})}
              />
            )}

            {isReady && (
              <ObservationsPanel
                key={`obs:${activeProjectId}`}
                projectId={activeProjectId}
                open={isObservationsOpen}
                onClose={() => setIsObservationsOpen(false)}
                onFocusNode={focusIdea}
                onOpenEntry={handleOpenLibraryEntry}
                onOpenAnchor={handleOpenPassageAnchor}
                onOpenReadiness={openReadiness}
              />
            )}

            {isReady && (
              <ReadinessDrawer
                key={`readiness:${activeProjectId}`}
                projectId={activeProjectId}
                projectTitle={canvas.title}
                open={isReadinessOpen}
                onClose={() => setIsReadinessOpen(false)}
                onFocusNode={(id) => {
                  if (viewMode === 'write' || viewMode === 'library') setViewMode('canvas');
                  focusIdea(id);
                }}
                onSelectEdge={(edgeId) => {
                  if (viewMode === 'write' || viewMode === 'library') setViewMode('canvas');
                  canvasActions.selectEdge(edgeId);
                }}
                onFocusStage={(stage) => {
                  if (viewMode === 'write' || viewMode === 'library') setViewMode('canvas');
                  canvasActions.setWorkspace({ focusStage: stage ?? undefined });
                }}
                onOpenEntry={handleOpenLibraryEntry}
                onOpenAnchor={handleOpenPassageAnchor}
                onOpenDocument={sourceNav.onPassage}
                onOpenInterpretation={(findingId) => openInterpretation(findingId)}
                onOpenMethodology={() => {
                  setIsReadinessOpen(false);
                  setMethodologyOpen(true);
                }}
              />
            )}

            {isReady && aiEnabled && (
              <AiPanel
                key={activeProjectId}
                projectId={activeProjectId}
                open={aiPanel.open}
                tab={aiPanel.tab}
                onTabChange={(tab) => setAiPanel({ open: true, tab })}
                onClose={() => setAiPanel((p) => ({ ...p, open: false }))}
                nav={sourceNav}
                onOpenReadiness={openReadiness}
              />
            )}
          </div>

        {/* Node editor — rendered as a fixed overlay when a node is open. */}
        {openNodeId !== null && (
          <NodeEditor key={openNodeId} nodeId={openNodeId} onClose={handleEditorClose} />
        )}

        {/* Delete prompt — rendered as a fixed overlay when a delete is
            pending. */}
        {deleteNodeId !== null && (
          <DeletePrompt
            nodeId={deleteNodeId}
            onCancel={handleDeleteCancel}
            onConfirm={handleDeleteConfirm}
          />
        )}

        {/* Passage prompt — rendered as a fixed overlay when anchoring an
            evidence connector from a Source_Card (Req 10.10–10.13). */}
        {passagePromptEdgeId !== null && (
          <PassagePrompt
            edgeId={passagePromptEdgeId}
            onSelectPassageInReader={handleSelectPassageInReader}
            onClose={() => setPassagePromptEdgeId(null)}
          />
        )}

        <MethodologyDrawer
          open={isMethodologyOpen}
          aiAvailable={aiEnabled && methodologyAllowed}
          onClose={() => setMethodologyOpen(false)}
          onShowNode={(id) => {
            if (viewMode === 'write' || viewMode === 'library') setViewMode('canvas');
            focusIdea(id);
          }}
        />

        {isReady && (
          <DataWorkspaceDrawer
            key={`data:${activeProjectId}`}
            open={isDataWorkspaceOpen}
            projectId={activeProjectId}
            canEdit={canEditProject}
            aiAvailable={aiEnabled && codeAllowed}
            transcribeAiAvailable={aiEnabled && transcribeAllowed}
            queryAiAvailable={aiEnabled && queryAllowed}
            onClose={() => setDataWorkspaceOpen(false)}
            onShowNode={(id) => {
              if (viewMode === 'write' || viewMode === 'library') setViewMode('canvas');
              focusIdea(id);
            }}
            onCompareFinding={(id) => {
              setDataWorkspaceOpen(false);
              if (viewMode === 'write' || viewMode === 'library') setViewMode('canvas');
              setInterpretationDrawer({ open: true, findingId: id });
            }}
          />
        )}

        {isReady && (
          <InterpretationDrawer
            key={`interp:${activeProjectId}`}
            projectId={activeProjectId}
            open={interpretationDrawer.open}
            initialFindingId={interpretationDrawer.findingId}
            aiAvailable={aiEnabled && interpretAllowed}
            onClose={() => setInterpretationDrawer({ open: false, findingId: null })}
            onShowNode={(id) => {
              if (viewMode === 'write' || viewMode === 'library') setViewMode('canvas');
              focusIdea(id);
            }}
            onOpenAnchor={handleOpenPassageAnchor}
          />
        )}

        {intake !== null && intake.projectId === activeProjectId && isReady && (
          <IntakeDialog
            key={`${intake.projectId}:${intake.rerun}`}
            rerun={intake.rerun}
            aiAvailable={aiEnabled && captureAllowed}
            onComplete={handleIntakeComplete}
            onSkip={() => setIntake(null)}
          />
        )}

        {isShareOpen && (
          <ShareDialog projectId={activeProjectId} onClose={() => setIsShareOpen(false)} />
        )}
        {isHistoryOpen && (
          <HistoryDrawer projectId={activeProjectId} onClose={() => setIsHistoryOpen(false)} />
        )}
        <IntegrityDrawer
          projectId={activeProjectId}
          open={isIntegrityOpen}
          onClose={() => setIsIntegrityOpen(false)}
          onFocusNode={(id) => focusIdea(id)}
        />
        {isExportOpen && (
          <ExportDialog
            projectId={activeProjectId}
            projectTitle={projects.find((project) => project.id === activeProjectId)?.title ?? canvas.title}
            onClose={() => setIsExportOpen(false)}
          />
        )}
      </DashboardLayout>
    </ToolbarCallbacksProvider>
    </DocumentEditorContext.Provider>
  );
}
