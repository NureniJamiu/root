import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ENABLED_NODE_TYPE_IDS, nodeTypeLabel } from '../data';
import type { NodeType } from '../data';
import type { SaveStatus } from '../lib/save-queue';
import { ChevronDownIcon, PencilIcon, PlusIcon, typeColor } from '../nodes';
import { Button } from '../ui/Button';
import { RootLogo } from './Logo';
import { MoreIcon, PanelLeftIcon, PanelRightIcon } from './panelIcons';
import { SaveIndicator } from './SaveIndicator';

export interface AppHeaderProps {
  readonly title: string;
  /** Longest title the rename field accepts. */
  readonly titleMaxLength?: number;
  readonly onTitleChange?: (newTitle: string) => void;
  readonly onAddNode: () => void;
  /** Disable Add Idea while there is no project to add to (still loading, or failed to load). */
  readonly addNodeDisabled?: boolean;
  /** Tooltip for the Add Idea button, e.g. which idea the new card will connect to. */
  readonly addNodeHint?: string;
  readonly isSidebarOpen?: boolean;
  readonly onToggleSidebar?: () => void;
  readonly isInspectorOpen?: boolean;
  readonly onToggleInspector?: () => void;
  readonly activeTypeFilter?: NodeType | null;
  readonly onSelectTypeFilter?: (type: NodeType | null) => void;
  readonly onNavigateHome?: () => void;
  /** State of the project's save pipeline; shown quietly beside the title. */
  readonly saveStatus?: SaveStatus;
  /** Canvas only, canvas beside a document, or the document alone. */
  readonly viewMode?: ViewMode;
  readonly onViewModeChange?: (mode: ViewMode) => void;
  /** The AI menu, when the app provides one. */
  readonly aiSlot?: ReactNode;
  /** Version history wording, tucked into the Project section of the menu. */
  readonly historySlot?: ReactNode;
  /** Project export wording, tucked into the Project section of the menu. */
  readonly exportSlot?: ReactNode;
  /** Project integrity wording, tucked into the Project section of the menu. */
  readonly integritySlot?: ReactNode;
  /** The source reader's toggle, tucked into the Reading & view section of the menu. */
  readonly readerSlot?: ReactNode;
  /** Shared project: the title is fixed and there is no Add Idea button. */
  readonly readOnly?: boolean;
  /** Sharing control, shown as a labelled button beside Add Idea. */
  readonly shareSlot?: ReactNode;
}

export type ViewMode = 'canvas' | 'split' | 'write' | 'library';

const VIEW_MODES: ReadonlyArray<{ mode: ViewMode; label: string; hint: string }> = [
  { mode: 'canvas', label: 'Canvas', hint: 'Canvas only (Alt+1)' },
  { mode: 'split', label: 'Split', hint: 'Canvas and document side by side (Alt+2)' },
  { mode: 'write', label: 'Write', hint: 'Document only (Alt+3)' },
];

export function AppHeader({
  title,
  titleMaxLength,
  onTitleChange,
  onAddNode,
  addNodeDisabled = false,
  addNodeHint,
  isSidebarOpen = true,
  onToggleSidebar,
  isInspectorOpen = true,
  onToggleInspector,
  activeTypeFilter,
  onSelectTypeFilter,
  onNavigateHome,
  saveStatus,
  viewMode,
  onViewModeChange,
  aiSlot,
  historySlot,
  exportSlot,
  integritySlot,
  readerSlot,
  shareSlot,
  readOnly = false,
}: AppHeaderProps): JSX.Element {
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(title);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Keep the draft in step with the active project (e.g. after switching projects).
  useEffect(() => {
    if (!isEditingTitle) setTitleDraft(title);
  }, [title, isEditingTitle]);

  // Close the overflow menu on an outside click or Escape.
  useEffect(() => {
    if (!isMenuOpen) return undefined;
    function handlePointerDown(e: PointerEvent) {
      if (!menuRef.current?.contains(e.target as globalThis.Node)) setIsMenuOpen(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        // Consume the Escape so the canvas beneath does not also clear its
        // selection (which would close the inspector the menu sat above).
        e.preventDefault();
        e.stopPropagation();
        setIsMenuOpen(false);
      }
    }
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isMenuOpen]);

  const showTypeFilter = Boolean(onSelectTypeFilter) && viewMode !== 'write' && viewMode !== 'library';
  const hasProjectActions = Boolean(historySlot || exportSlot || integritySlot);
  const hasReadingActions = Boolean(readerSlot || showTypeFilter);
  const hasMenuItems = hasProjectActions || hasReadingActions;

  const handleTitleSubmit = () => {
    setIsEditingTitle(false);
    if (titleDraft.trim() && titleDraft !== title) {
      onTitleChange?.(titleDraft.trim());
    } else {
      setTitleDraft(title);
    }
  };

  return (
    <header className="min-h-12 w-full bg-panel border-b border-rule flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-2 py-1.5 shrink-0 select-none z-30">
      {/* Left: sidebar affordance (only while collapsed) + project title */}
      <div className="flex min-w-0 max-w-full items-center gap-2">
        {!isSidebarOpen && onToggleSidebar && (
          <>
            <button
              type="button"
              onClick={onToggleSidebar}
              className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-muted hover:text-ink-strong hover:bg-sunken-2 transition-colors cursor-pointer shrink-0"
              title="Expand sidebar"
              aria-label="Expand sidebar"
              aria-expanded={false}
              data-testid="btn-toggle-sidebar"
            >
              <PanelLeftIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onNavigateHome}
              disabled={!onNavigateHome}
              className="flex items-center hover:opacity-80 transition-opacity cursor-pointer disabled:cursor-default shrink-0"
              title={onNavigateHome ? 'Back to home' : undefined}
            >
              <RootLogo className="h-7 w-auto" />
            </button>
            <div className="h-4 w-px bg-rule mx-1 shrink-0" />
          </>
        )}

        <div className={`flex min-w-0 flex-1 items-center ${isSidebarOpen ? 'pl-2' : ''}`}>
          {isEditingTitle ? (
            <input
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleTitleSubmit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleTitleSubmit();
                if (e.key === 'Escape') {
                  setTitleDraft(title);
                  setIsEditingTitle(false);
                }
              }}
              autoFocus
              maxLength={titleMaxLength}
              aria-label="Project title"
              className="font-sans text-[17px] font-medium text-ink-strong border-b border-ink-strong bg-transparent outline-none px-1 py-0.5 w-[220px] min-w-0 max-w-full"
            />
          ) : (
            <button
              type="button"
              onClick={() => !readOnly && setIsEditingTitle(true)}
              className={`group flex max-w-[320px] items-center gap-1.5 min-w-0 py-1 px-1.5 rounded-[6px] transition-colors ${
                readOnly ? 'cursor-default' : 'cursor-text hover:bg-sunken'
              }`}
              title={readOnly ? undefined : 'Rename project'}
            >
              <span className="font-sans text-[17px] font-medium text-ink-strong tracking-tight truncate">
                {title || 'Untitled Project'}
              </span>
              {!readOnly && (
                <PencilIcon className="w-3.5 h-3.5 shrink-0 text-muted opacity-0 group-hover:opacity-100 transition-opacity" />
              )}
            </button>
          )}
          {saveStatus && (
            <span className="ml-2 hidden md:inline-flex shrink-0">
              <SaveIndicator status={saveStatus} />
            </span>
          )}
        </div>
      </div>

      {/* Right: view switcher, AI, share, primary action, inspector toggle, overflow menu */}
      <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-1 min-[1600px]:w-auto min-[1600px]:flex-1 min-[1760px]:gap-1.5">
        {viewMode && onViewModeChange && (
          <div
            className="flex items-center h-8 border border-rule-2 rounded-[6px] p-0.5 bg-panel"
            role="radiogroup"
            aria-label="View"
            data-testid="view-mode"
          >
            {VIEW_MODES.map(({ mode, label, hint }) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={viewMode === mode}
                title={hint}
                onClick={() => onViewModeChange(mode)}
                className={`h-full px-2 2xl:px-2.5 rounded-[6px] font-sans text-[12px] font-medium transition-colors cursor-pointer ${
                  viewMode === mode ? 'bg-inverse text-on-inverse' : 'text-muted hover:text-ink-strong hover:bg-sunken'
                }`}
                data-testid={`view-mode-${mode}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {aiSlot}

        {shareSlot}

        {!readOnly && (
          <Button
            size="sm"
            variant="primary"
            onClick={onAddNode}
            disabled={addNodeDisabled}
            title={addNodeHint}
            className="h-8 px-3.5 text-[12px]"
            icon={<PlusIcon className="w-3.5 h-3.5" />}
            data-testid="btn-add-idea"
          >
            Add Idea
          </Button>
        )}

        {onToggleInspector && (
          <>
            <div className="h-4 w-px bg-rule" />
            <button
              type="button"
              onClick={onToggleInspector}
              className={`w-7 h-7 inline-flex items-center justify-center rounded-[6px] transition-colors cursor-pointer ${isInspectorOpen
                ? 'text-ink-strong bg-sunken-2'
                : 'text-muted hover:text-ink-strong hover:bg-sunken'
                }`}
              title={isInspectorOpen ? 'Hide inspector' : 'Show inspector'}
              aria-label={isInspectorOpen ? 'Hide inspector' : 'Show inspector'}
              aria-expanded={isInspectorOpen}
              data-testid="btn-toggle-inspector"
            >
              <PanelRightIcon className="w-4 h-4" />
            </button>
          </>
        )}

        {hasMenuItems && (
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setIsMenuOpen((open) => !open)}
              className={`w-7 h-7 inline-flex items-center justify-center rounded-[6px] transition-colors cursor-pointer ${isMenuOpen
                ? 'text-ink-strong bg-sunken-2'
                : 'text-muted hover:text-ink-strong hover:bg-sunken'
                }`}
              title="More tools"
              aria-label="More tools"
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              data-testid="btn-header-menu"
            >
              <MoreIcon className="w-4 h-4" />
            </button>

            {isMenuOpen && (
              <div
                role="menu"
                aria-label="More tools"
                data-testid="header-menu"
                className="absolute right-0 top-full z-50 mt-1.5 w-[264px] rounded-[8px] border border-rule bg-panel p-1.5 shadow-[0_10px_30px_rgba(0,0,0,0.10)]"
              >
                {hasProjectActions && (
                  <div className="flex flex-col gap-0.5">
                    <span className="px-2.5 pt-1.5 pb-1 font-sans text-[11px] font-medium tracking-[0.08em] uppercase text-muted">
                      Project
                    </span>
                    {historySlot && (
                      <div
                        className="[&_button]:w-full [&_button]:justify-start [&_button]:!px-2.5"
                        onClick={() => setIsMenuOpen(false)}
                      >
                        {historySlot}
                      </div>
                    )}
                    {exportSlot && (
                      <div
                        className="[&_button]:w-full [&_button]:justify-start [&_button]:!px-2.5"
                        onClick={() => setIsMenuOpen(false)}
                      >
                        {exportSlot}
                      </div>
                    )}
                    {integritySlot && (
                      <div
                        className="[&_button]:w-full [&_button]:justify-start [&_button]:!px-2.5"
                        onClick={() => setIsMenuOpen(false)}
                      >
                        {integritySlot}
                      </div>
                    )}
                  </div>
                )}

                {hasReadingActions && (
                  <div
                    className={`flex flex-col gap-0.5 ${
                      hasProjectActions ? 'mt-1.5 pt-1.5 border-t border-rule' : ''
                    }`}
                  >
                    <span className="px-2.5 pt-1.5 pb-1 font-sans text-[11px] font-medium tracking-[0.08em] uppercase text-muted">
                      Reading &amp; view
                    </span>
                    {readerSlot && (
                      <div
                        className="[&_button]:w-full [&_button]:justify-start [&_button]:!px-2.5"
                        onClick={() => setIsMenuOpen(false)}
                      >
                        {readerSlot}
                      </div>
                    )}

                    {showTypeFilter && onSelectTypeFilter && (
                      <label
                        className="flex items-center justify-between gap-3 rounded-[6px] px-2.5 py-1.5"
                        data-testid="type-filter"
                      >
                        <span className="font-sans text-[12px] text-ink-3">Highlight by type</span>
                        <span className="relative inline-flex items-center">
                          <span
                            className="pointer-events-none absolute left-2 w-2 h-2 rounded-full"
                            style={{
                              background: activeTypeFilter ? typeColor(activeTypeFilter) : 'transparent',
                              border: activeTypeFilter ? 'none' : '1px solid rgb(var(--rule-strong))',
                            }}
                            aria-hidden="true"
                          />
                          <select
                            value={activeTypeFilter ?? ''}
                            onChange={(e) => onSelectTypeFilter(e.target.value === '' ? null : (e.target.value as NodeType))}
                            aria-label="Highlight ideas by type"
                            className="h-7 appearance-none rounded-[6px] border border-rule-2 bg-panel pl-5 pr-7 font-sans text-[12px] font-medium text-ink hover:border-ink focus:outline-none focus-visible:border-topic focus-visible:ring-1 focus-visible:ring-topic transition-colors cursor-pointer"
                            data-testid="type-filter-select"
                          >
                            <option value="">All</option>
                            {ENABLED_NODE_TYPE_IDS.map((type) => (
                              <option key={type} value={type}>
                                {nodeTypeLabel(type)}
                              </option>
                            ))}
                          </select>
                          <ChevronDownIcon className="pointer-events-none absolute right-2 w-3.5 h-3.5 text-muted" />
                        </span>
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
