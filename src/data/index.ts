/**
 * Public barrel for the Root MVP Data Model Layer.
 *
 * This module is the SOLE surface that `canvas/`, `nodes/`, `persistence/`,
 * and `app/` may import from `data/` (Requirements 10.4 and 10.5). Reaching
 * into individual files under `src/data/` from those layers is a layering
 * violation; the barrel exists so the data layer can be reorganized without
 * breaking consumers.
 *
 * What is exported:
 *   - TypeScript types    (from `./types`)   — Canvas, Node, NodeType,
 *                                              Position, ImageEntry, UUID
 *   - Zod schemas         (from `./schema`)  — canvasSchema, nodeSchema,
 *                                              nodeTypeSchema, positionSchema,
 *                                              imageEntrySchema, migrateCanvas
 *   - Pure mutators       (from `./mutators`) — emptyCanvas, addNode,
 *                                              addChild, connect, updateEdge,
 *                                              removeEdge, updateNode, ...
 *   - Graph utilities     (from `./graph`)   — visibleNodeIds,
 *                                              descendantCount, subtreeIds,
 *                                              computeFacingSides, ...
 *   - Serialization       (from `./serialize`) — serializeCanvas, parseCanvas,
 *                                              ParseCanvasResult
 *   - Typed-graph contract (from `./model`)  — NODE_TYPES, RELATIONS,
 *                                              orient, provenanceSchema, ...
 *   - Rule engine         (from `./rules`)   — runRules, issuesByNode,
 *                                              issuesFor, RULES
 *
 * What is intentionally NOT exported:
 *   - `./ids` (`newId`) and `./time` (`now`) — internal helpers used by the
 *     mutators; feature code should never fabricate ids or timestamps
 *     directly, it should route through a mutator.
 *
 * Also re-exported from this barrel:
 *   - Zustand store         (from `./store`)       — CanvasState,
 *                                                    useCanvasStore,
 *                                                    canvasActions
 *   - Store event bus       (from `./storeEvents`) — emitSaveError,
 *                                                    onSaveError,
 *                                                    SaveErrorDetail
 */

export type {
  Canvas,
  Edge,
  ImageEntry,
  Node,
  NodeType,
  Position,
  RelationType,
  Side,
  Source,
  SourceKind,
  UUID,
} from './types';

export {
  CANVAS_SCHEMA_VERSION,
  canvasSchema,
  canvasSchemaVersion,
  edgeSchema,
  imageEntrySchema,
  migrateCanvas,
  migrateLegacyCanvas,
  nodeSchema,
  nodeTypeSchema,
  relationTypeSchema,
  positionSchema,
  sideSchema,
  sourceKindSchema,
  sourceSchema,
} from './schema';

export {
  addChild,
  addImage,
  addNode,
  autoRouteEdge,
  collapseMany,
  connect,
  deleteNodeOnly,
  deleteSubtree,
  describeImages,
  emptyCanvas,
  expandMany,
  expandSubtree,
  moveNode,
  moveNodes,
  removeEdge,
  removeImage,
  revealChild,
  hideChild,
  setCanvasTitle,
  setCollapsed,
  setEdgeAnchor,
  setEdgeRelation,
  updateEdge,
  updateNode,
} from './mutators';
export type { ConnectorEnds, ImageDescriptionPatch, NodePatch } from './mutators';

export { passageAnchorSchema, resolveAnchor } from './anchor';
export type {
  AnchorBlock,
  AnchorFailure,
  AnchorResolution,
  PassageAnchor,
  ResolvableText,
} from './anchor';

export {
  childReveals,
  computeFacingSides,
  connectionsOf,
  descendantCount,
  downstreamIds,
  edgeKey,
  exclusiveDownstreamIds,
  formatNodeLabel,
  hasHiddenChildren,
  hiddenDescendantCount,
  incomingIndex,
  isDuplicateEdge,
  nodeLabel,
  nodeOrdinal,
  nodeOrdinals,
  outgoingIndex,
  resolveEdgeSides,
  subtreeIds,
  visibleNodeIds,
} from './graph';

export {
  CANVAS_TITLE_MAX,
  IMAGE_DATA_URL_MAX_BYTES,
  NODE_BODY_MAX,
  NODE_TITLE_MAX,
  SOURCE_AUTHORS_MAX,
  SOURCE_QUOTE_MAX,
  SOURCE_TEXT_MAX,
  SOURCE_URL_MAX,
} from './limits';

export { cleanSource, sameSource } from './source';

export {
  affectedDownstream,
  buildNodeSnapshots,
  evaluateRegionSync,
  nodeFingerprint,
  stableFingerprintHash,
} from './propagation';
export type {
  AffectedGraphObject,
  PropagationRegionInput,
  RegionNodeSnapshot,
  RegionSyncIssue,
  RegionSyncIssueKind,
} from './propagation';

export {
  RULES,
  badgeIssuesByEdge,
  badgeIssuesByNode,
  badgeIssuesFor,
  badgeIssuesForEdge,
  graphWithLibrary,
  issuesByEdge,
  issuesByNode,
  issuesFor,
  issuesForEdge,
  runRules,
} from './rules';

export { parseCanvas, serializeCanvas } from './serialize';
export type { ParseCanvasResult } from './serialize';

export { canvasActions, useCanvasStore } from './store';

export {
  cardTypeForEvidenceItem,
  findPlacedEvidenceCard,
  findSourceCard,
  placeEvidenceItem,
  placeSourceEntry,
} from './placement';
export type {
  PlaceEvidenceItemOptions,
  PlaceSourceEntryOptions,
  PlaceableLibraryEntry,
  PlacementOutcome,
  PlacementRefusalReason,
  PurePlacementResult,
  UnacceptedDerivesFromItem,
} from './placement';

export {
  aiProposalActions,
  applyObserveProposal,
  buildObserveProposal,
  ghostId,
  GHOST_ID_PREFIX,
  includedIdeas,
  includedObserveItems,
  isGhostId,
  setAiDecisionListener,
  STALE_OBSERVE_NOTICE,
  useAiProposalStore,
} from './aiProposals';
export type {
  AcceptObserveResult,
  AiPending,
  AiProposal,
  AiProposalKind,
  AiProposalState,
  ApplyObserveProposalOptions,
  BuildObserveProposalOptions,
  GhostConnector,
  GhostIdea,
  GhostTheme,
  ObserveGhostProposal,
  ObserveSkipReason,
  ObserveValidationContext,
  SkippedObserveConnector,
} from './aiProposals';
export { noteFor, scriptText, speakerNotesActions, useSpeakerNotesStore } from './speakerNotes';
export type { SpeakerNotes, SpeakerNotesState } from './speakerNotes';
export type { CanvasState, NodeEdits } from './store';

export { docLinksActions, useDocLinksStore } from './docLinks';
export type { DocLinksState, StoredDocRegion } from './docLinks';

export {
  placeMethodologyCandidate,
  suggestMethodologyPosition,
} from './methodologyProposals';
export type {
  PlaceMethodologyCandidateOptions,
  PlaceMethodologyCandidateResult,
} from './methodologyProposals';
export { promoteAnalysisFinding, promoteThemeFinding } from './findingPromotion';
export type {
  FindingPromotionOptions,
  PromotedAnalysisFinding,
  PromotedThemeFinding,
  PromoteFindingResult,
} from './findingPromotion';
export {
  applyComparisonProposal,
  applyInterpretationProposal,
} from './interpretationProposals';
export type {
  ApplyComparisonOptions,
  ApplyComparisonResult,
  ApplyInterpretationOptions,
  ApplyInterpretationResult,
} from './interpretationProposals';

export * from './model';
export { buildReadinessReport, stageForNodeIds } from './readiness';
export type {
  BuildReadinessInput,
  ProvenanceSummary,
  ReadinessAiItemInput,
  ReadinessAnchor,
  ReadinessDeterministicInput,
  ReadinessDocRef,
  ReadinessItem,
  ReadinessItemKind,
  ReadinessLibraryStats,
  ReadinessOrigin,
  ReadinessReport,
  SeverityCounts,
  StageReadiness,
} from './readiness';
export { stageStates, stageTypes } from './stageStates';
export type { StageProgress, StageState } from './stageStates';
export { emitSaveError, onSaveError } from './storeEvents';
export type { SaveErrorDetail } from './storeEvents';
