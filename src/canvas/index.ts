/**
 * Public barrel for the Canvas Layer.
 *
 * This is the surface the `app/` layer imports to reach canvas-side
 * geometry helpers without touching internal files. `data/` and
 * `nodes/` are forbidden from importing this module by the ESLint
 * boundary rules (Requirements 10.1, 10.3).
 *
 * Current exports:
 *   - `computeChildPosition`, `NODE_WIDTH`, `NODE_HEIGHT`, `SIBLING_GAP`
 *     (from `./placement`) — used by the App shell to compute a
 *     non-overlapping initial position for a newly created child node
 *     (task 9.2, Requirement 3.2).
 *   - `CanvasView` (from `./CanvasView`) — the React Flow adapter for
 *     the Root MVP canvas surface (task 9.1, Requirement 2.1).
 */

export {
  NODE_HEIGHT,
  NODE_WIDTH,
  SIBLING_GAP,
  computeChildPosition,
  computeTreeLayout,
  findFreePosition,
} from './placement';

export { getMeasuredSizes } from './measuredSizes';
export type { NodeSize, NodeSizes } from './measuredSizes';

export { CanvasView } from './CanvasView';
export type { CanvasViewProps, CanvasViewProbeProps, CanvasViewControls, DragState } from './CanvasView';
export { connectionToEnds, nearestSide } from './reconnect';
export { presentationOrder, useWalkthroughStore, walkthroughActions } from './walkthrough';
export {
  PASSAGE_PROMPT_RELATIONS,
  PassagePrompt,
  needsPassagePrompt,
  pickableEvidenceItems,
  sourceCardForEvidenceEdge,
  sourceLibraryEntryId,
} from './PassagePrompt';
export type { PassagePromptProps } from './PassagePrompt';
