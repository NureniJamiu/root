import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDownIcon, PlusIcon } from '../nodes';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Kbd } from '../ui/Kbd';
import { ThemeToggle } from '../ui/ThemeToggle';
import { initialsFor } from '../lib/user';
import { RootLogo } from './Logo';
import {
  CanvasIcon,
  CompassIcon,
  DataAnalysisIcon,
  DocumentIcon,
  GuideIcon,
  LibraryIcon,
  MethodologyIcon,
  ObservationsIcon,
  PanelLeftIcon,
  ReadinessIcon,
  SettingsIcon,
  SignOutIcon,
  TrashIcon,
} from './panelIcons';
import type { ViewMode } from './AppHeader';

export type ProjectRole = 'owner' | 'editor' | 'reviewer' | 'supervisor' | 'viewer';

export interface ProjectItem {
  readonly id: string;
  readonly title: string;
  readonly nodeCount: number;
  readonly updatedAt?: string;
  /** The signed-in person's role in this project; owners have no badge. */
  readonly role?: ProjectRole;
}

/** A project in the trash: enough to restore it or purge it. */
export interface TrashedProjectItem {
  readonly id: string;
  readonly title: string;
  readonly nodeCount: number;
  readonly updatedAt: string;
  readonly deletedAt: string;
  readonly purgeAfter: string;
}

export interface DocumentItem {
  readonly id: string;
  readonly title: string;
  readonly wordCount: number;
}

export interface RailUser {
  readonly name?: string | undefined;
  readonly email: string;
}

export interface StructuralIndexRailProps {
  readonly nodeCount: number;
  readonly onClose?: () => void;
  readonly projects?: readonly ProjectItem[];
  readonly activeProjectId?: string;
  readonly onSelectProject?: (id: string) => void;
  readonly onNewProject?: () => void;
  readonly onDeleteProject?: ((id: string) => void) | undefined;
  /** Projects in the trash, with the date the sweep may purge them. */
  readonly trashedProjects?: readonly TrashedProjectItem[];
  readonly onRestoreProject?: ((id: string) => void) | undefined;
  readonly onPurgeProject?: ((id: string) => void) | undefined;
  /** Run the intake for the open project again ("where are you with this research?"). */
  readonly onSetStartingPoint?: ((id: string) => void) | undefined;
  readonly onNavigateHome?: () => void;
  readonly user?: RailUser | null;
  readonly onSignOut?: () => void;
  /** Research documents of the open project. */
  readonly documents?: readonly DocumentItem[];
  readonly activeDocumentId?: string | null;
  readonly onOpenDocument?: (id: string) => void;
  readonly onNewDocument?: (() => void) | undefined;
  readonly onDeleteDocument?: ((id: string) => void) | undefined;
  /** Per-document check for shared members whose delete access is limited to granted documents. */
  readonly canDeleteDocument?: ((id: string) => boolean) | undefined;
  /** Current workspace view, used to mark the active extension. */
  readonly viewMode?: ViewMode;
  readonly onSelectView?: (mode: ViewMode) => void;
  /** Shared projects cannot open the Evidence Library. */
  readonly canUseLibrary?: boolean;
  /** Open the Methodology workspace. Omitted for read-only projects. */
  readonly onOpenMethodology?: (() => void) | undefined;
  readonly isMethodologyOpen?: boolean;
  readonly methodologyDisabled?: boolean;
  /** Open the Data & Analysis workspace. Omitted when unavailable. */
  readonly onOpenDataWorkspace?: (() => void) | undefined;
  readonly isDataWorkspaceOpen?: boolean;
  readonly dataWorkspaceDisabled?: boolean;
  /** Extension slot for Data & Analysis tools. */
  readonly dataAnalysisSlot?: ReactNode;
  /** Open Settings. */
  readonly onOpenSettings?: (() => void) | undefined;
  /** Open the profile page. */
  readonly onOpenProfile?: (() => void) | undefined;
  /** Highlight the account page currently being shown. */
  readonly activePage?: 'profile' | 'settings' | undefined;
  /** Open Root Academy (the guide popover's learning link). */
  readonly onOpenAcademy?: (() => void) | undefined;
  /** Open the Checks panel. */
  readonly onOpenChecks?: (() => void) | undefined;
  readonly isChecksOpen?: boolean;
  readonly checksCount?: number;
  readonly checksDisabled?: boolean;
  /** Open the Research Review panel. */
  readonly onOpenReadiness?: (() => void) | undefined;
  readonly isReadinessOpen?: boolean;
  readonly readinessCount?: number;
  readonly readinessDisabled?: boolean;
}

type RailPopover = 'projects' | 'guide' | 'profile' | null;

const GUIDE_TIPS: ReadonlyArray<string> = [
  'Hover an idea to add a connected idea, edit it, or collapse it.',
  'Drag from a dot on any side of a card to another card to connect them. A card can have as many connectors as you like.',
  'Click a connector to select it, then press Delete or use its ✕ button to remove it.',
  'Drag either end of a connector to re-attach it. Double-click to let it follow the facing sides again.',
  'A connector’s label says what it means, read from the card it leaves. Select it to change that in the inspector.',
  'A connector to a Question is dashed. A relation that does not fit its cards is dotted, with a warning mark on its label.',
];

const GUIDE_SHORTCUTS: ReadonlyArray<{ keys: readonly string[]; label: string }> = [
  { keys: ['Space', 'Drag'], label: 'Pan the canvas' },
  { keys: ['Scroll'], label: 'Zoom in and out' },
  { keys: ['Double-click'], label: 'Add an idea on empty canvas' },
  { keys: ['Shift', 'Drag'], label: 'Snap a dragged idea to the grid' },
  { keys: ['Del'], label: 'Delete the selected idea or connector' },
  { keys: ['Esc'], label: 'Clear the selection' },
  { keys: ['N'], label: 'Add an idea in the middle of the view' },
  { keys: ['Ctrl/⌘', 'Z'], label: 'Undo the last change' },
  { keys: ['Ctrl/⌘', 'Shift', 'Z'], label: 'Redo' },
  { keys: ['Alt', '1 2 3 4'], label: 'Canvas, split, write or library view' },
];

export function StructuralIndexRail({
  nodeCount,
  onClose,
  projects,
  activeProjectId,
  onSelectProject,
  onNewProject,
  onDeleteProject,
  trashedProjects = [],
  onRestoreProject,
  onPurgeProject,
  onSetStartingPoint,
  onNavigateHome,
  user,
  onSignOut,
  documents,
  activeDocumentId = null,
  onOpenDocument,
  onNewDocument,
  onDeleteDocument,
  canDeleteDocument,
  viewMode,
  onSelectView,
  canUseLibrary = true,
  onOpenMethodology,
  isMethodologyOpen = false,
  methodologyDisabled = false,
  onOpenDataWorkspace,
  isDataWorkspaceOpen = false,
  dataWorkspaceDisabled = false,
  dataAnalysisSlot,
  onOpenSettings,
  onOpenProfile,
  activePage,
  onOpenAcademy,
  onOpenChecks,
  isChecksOpen = false,
  checksCount = 0,
  checksDisabled = false,
  onOpenReadiness,
  isReadinessOpen = false,
  readinessCount = 0,
  readinessDisabled = false,
}: StructuralIndexRailProps): JSX.Element {
  const [pendingProjectDelete, setPendingProjectDelete] = useState<ProjectItem | null>(null);
  const [pendingPurgeProject, setPendingPurgeProject] = useState<TrashedProjectItem | null>(null);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [pendingDocumentDelete, setPendingDocumentDelete] = useState<DocumentItem | null>(null);
  const [openPopover, setOpenPopover] = useState<RailPopover>(null);
  const projectsRef = useRef<HTMLDivElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openPopover) return undefined;
    const container =
      openPopover === 'projects' ? projectsRef : openPopover === 'guide' ? guideRef : profileRef;
    function handlePointerDown(e: PointerEvent) {
      if (!container.current?.contains(e.target as globalThis.Node)) setOpenPopover(null);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpenPopover(null);
    }
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPopover]);

  const projectList: readonly ProjectItem[] =
    projects && projects.length > 0
      ? projects
      : [
        {
          id: 'default',
          title: 'Idea Canvas',
          nodeCount,
        },
      ];

  const currentActiveId = activeProjectId ?? projectList[0]?.id ?? 'default';
  const activeProject = projectList.find((project) => project.id === currentActiveId) ?? projectList[0];
  const activeTitle = activeProject?.title || 'Untitled project';
  const activeRoleLabel =
    activeProject?.role && activeProject.role !== 'owner' ? activeProject.role : null;

  const ownedProjects = projectList.filter((project) => (project.role ?? 'owner') === 'owner');
  const sharedProjects = projectList.filter((project) => (project.role ?? 'owner') !== 'owner');

  const togglePopover = (popover: Exclude<RailPopover, null>) => {
    setOpenPopover((current) => (current === popover ? null : popover));
  };

  const renderProjectRow = (project: ProjectItem, idx: number): JSX.Element => {
    const isActive = project.id === currentActiveId;
    const title = project.title || `Project ${idx + 1}`;
    const isOwner = (project.role ?? 'owner') === 'owner';
    return (
      <div
        key={project.id}
        onClick={() => {
          onSelectProject?.(project.id);
          setOpenPopover(null);
        }}
        className={`group relative flex items-center gap-2 pl-3 pr-1.5 py-2 rounded-[6px] text-left transition-colors cursor-pointer ${
          isActive ? 'bg-sunken-2 text-ink-strong' : 'text-ink-3 hover:bg-subtle hover:text-ink-strong'
        }`}
        data-testid={`project-item-${project.id}`}
      >
        {isActive && (
          <span className="absolute left-0 top-2.5 bottom-2.5 w-[2px] rounded-full bg-accent" aria-hidden="true" />
        )}
        <button
          type="button"
          aria-current={isActive ? 'page' : undefined}
          className="flex flex-col min-w-0 flex-1 text-left bg-transparent border-0 p-0 cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-topic"
        >
          <span className={`font-sans text-[13.5px] leading-[19px] truncate ${isActive ? 'font-medium' : ''}`}>{title}</span>
        </button>

        {!isOwner && (
          <span className="shrink-0 font-sans text-[11px] font-medium capitalize text-muted">
            {project.role}
          </span>
        )}

        {isOwner && isActive && onSetStartingPoint && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenPopover(null);
              onSetStartingPoint(project.id);
            }}
            className="shrink-0 w-6 h-6 inline-flex items-center justify-center text-muted hover:text-ink-strong hover:bg-sunken-2 rounded-[6px] transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
            title="Research stage"
            aria-label={`Choose the research stage for ${title}`}
            data-testid={`btn-starting-point-${project.id}`}
          >
            <CompassIcon className="w-3.5 h-3.5" />
          </button>
        )}
        {isOwner && onDeleteProject && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenPopover(null);
              setPendingProjectDelete(project);
            }}
            className="shrink-0 w-6 h-6 inline-flex items-center justify-center text-muted hover:text-danger hover:bg-sunken-2 rounded-[6px] transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
            title={`Move ${title} to the trash`}
            aria-label={`Move ${title} to the trash`}
            data-testid={`btn-delete-project-${project.id}`}
          >
            <TrashIcon className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  };

  const navButtonClass = (isActive: boolean, isDisabled: boolean): string =>
    `group relative w-full flex items-center gap-2.5 pl-3 pr-2 py-2 rounded-[6px] text-left transition-colors ${
      isActive ? 'bg-sunken-2 text-ink-strong' : 'text-ink-3 hover:bg-subtle hover:text-ink-strong'
    } ${isDisabled ? 'opacity-50 cursor-not-allowed hover:bg-transparent' : 'cursor-pointer'}`;

  const renderNavButton = ({
    icon,
    label,
    description,
    testId,
    isActive = false,
    isDisabled = false,
    onClick,
    title,
    ariaLabel,
    ariaPressed,
    badge,
  }: {
    readonly icon: ReactNode;
    readonly label: string;
    readonly description?: string;
    readonly testId: string;
    readonly isActive?: boolean;
    readonly isDisabled?: boolean;
    readonly onClick?: () => void;
    readonly title?: string;
    readonly ariaLabel?: string;
    readonly ariaPressed?: boolean;
    readonly badge?: {
      readonly count: number;
      readonly testId: string;
      readonly ariaLabel: string;
      readonly tone?: 'accent' | 'danger';
    } | undefined;
  }): JSX.Element => (
    <button
      type="button"
      onClick={onClick}
      disabled={isDisabled}
      title={title ?? label}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      aria-current={isActive ? 'page' : undefined}
      className={navButtonClass(isActive, isDisabled)}
      data-testid={testId}
    >
      {isActive && (
        <span className="absolute left-0 top-2.5 bottom-2.5 w-[2px] rounded-full bg-accent" aria-hidden="true" />
      )}
      <span className="flex w-4 h-4 shrink-0 items-center justify-center text-muted">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`font-sans text-[13.5px] leading-[18px] truncate ${isActive ? 'font-medium' : ''}`}>
          {label}
        </span>
        {description && (
          <span className="font-sans text-[11px] leading-[15px] text-muted truncate">{description}</span>
        )}
      </span>
      {badge && badge.count > 0 && (
        <span
          className={`shrink-0 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-white font-sans text-[11px] font-medium leading-none ${
            badge.tone === 'danger' ? 'bg-danger-fill' : 'bg-accent'
          }`}
          data-testid={badge.testId}
          aria-label={badge.ariaLabel}
        >
          {badge.count}
        </span>
      )}
    </button>
  );

  return (
    <>
      <aside
        className="w-[264px] min-w-[264px] h-full bg-paper border-r border-rule flex flex-col shrink-0 select-none z-20"
        data-testid="structural-index-rail"
      >
        {/* Brand row — same height as the workbench header so the hairlines line up */}
        <div className="h-12 pl-3 pr-2 border-b border-rule flex items-center justify-between bg-panel shrink-0">
          <button
            type="button"
            onClick={onNavigateHome}
            disabled={!onNavigateHome}
            className="flex items-center rounded-[6px] hover:opacity-80 transition-opacity cursor-pointer disabled:cursor-default"
            title={onNavigateHome ? 'Back to home' : undefined}
          >
            <RootLogo className="h-8 w-auto" />
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-muted hover:text-ink-strong hover:bg-sunken-2 transition-colors cursor-pointer"
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              data-testid="btn-close-projects"
            >
              <PanelLeftIcon className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Compact project switcher + primary action */}
        <div className="px-3 pt-3 pb-2 flex flex-col gap-2 shrink-0">
          <div ref={projectsRef} className="relative">
            <button
              type="button"
              onClick={() => togglePopover('projects')}
              aria-haspopup="menu"
              aria-expanded={openPopover === 'projects'}
              aria-controls="project-switcher-menu"
              title="Switch project"
              className={`w-full min-w-0 px-2.5 py-2 rounded-[6px] border flex items-center gap-2 text-left transition-colors cursor-pointer ${
                openPopover === 'projects'
                  ? 'border-rule-strong bg-panel'
                  : 'border-rule bg-panel hover:border-rule-strong hover:bg-subtle'
              }`}
              data-testid="project-switcher"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-sans text-[11px] leading-[14px] text-muted">Project</span>
                <span className="font-sans text-[13.5px] leading-[18px] font-medium text-ink-strong truncate">
                  {activeTitle}
                </span>
              </span>
              {activeRoleLabel && (
                <span
                  className="shrink-0 font-sans text-[11px] font-medium capitalize text-muted"
                  data-testid={`project-role-${currentActiveId}`}
                >
                  {activeRoleLabel}
                </span>
              )}
              <ChevronDownIcon
                className={`w-3.5 h-3.5 shrink-0 text-muted transition-transform ${openPopover === 'projects' ? 'rotate-180' : ''}`}
              />
            </button>

            {openPopover === 'projects' && (
              <div
                id="project-switcher-menu"
                role="menu"
                aria-label="Projects"
                className="absolute left-0 right-0 top-[calc(100%+4px)] z-40 bg-panel border border-rule-strong rounded-[8px] p-1.5 flex flex-col gap-0.5 max-h-[320px] overflow-y-auto"
                data-testid="project-switcher-menu"
              >
                {ownedProjects.map((project, idx) => renderProjectRow(project, idx))}

                {sharedProjects.length > 0 && (
                  <>
                    <span className="px-3 pt-2.5 pb-1 font-sans text-[11px] font-medium text-muted">
                      Shared with you
                    </span>
                    {sharedProjects.map((project, idx) => renderProjectRow(project, idx))}
                  </>
                )}
              </div>
            )}
          </div>

          <Button
            size="sm"
            variant="cobalt"
            onClick={onNewProject}
            className="w-full h-8 bg-accent text-[12px]"
            icon={<PlusIcon className="w-3.5 h-3.5" />}
            data-testid="btn-new-project"
          >
            New Project
          </Button>
        </div>

        {/* Workspace extensions */}
        <nav className="flex-1 min-h-0 overflow-y-auto px-2 pb-3 flex flex-col gap-0.5" aria-label="Workspace">
          <span className="px-3 pt-1 pb-1.5 font-sans text-[11px] font-medium tracking-[0.08em] uppercase text-muted">
            Workspace
          </span>

          {renderNavButton({
            icon: <CanvasIcon className="w-4 h-4" />,
            label: 'Canvas',
            description: 'Research Map',
            testId: 'rail-nav-canvas',
            isActive: viewMode === 'canvas',
            isDisabled: !onSelectView,
            onClick: () => onSelectView?.('canvas'),
            ariaLabel: 'Canvas — Research Map',
          })}

          {canUseLibrary &&
            renderNavButton({
              icon: <LibraryIcon className="w-4 h-4" />,
              label: 'Evidence Library',
              description: 'Sources & evidence',
              testId: 'view-mode-library',
              isActive: viewMode === 'library',
              isDisabled: !onSelectView,
              onClick: () => onSelectView?.('library'),
              ariaLabel: 'Evidence Library',
            })}

          <div>
            {renderNavButton({
              icon: <DocumentIcon className="w-4 h-4" />,
              label: 'Writing',
              description: 'Drafts & notes',
              testId: 'rail-writing',
              isActive: viewMode === 'write' || viewMode === 'split',
              isDisabled: !onSelectView,
              onClick: () => onSelectView?.('write'),
              ariaLabel: 'Writing',
            })}

            {/* Documents of the open project, nested under Writing */}
            {documents && onOpenDocument && (
              <section
                className="mt-0.5 mb-2 ml-4 pl-2 border-l border-rule flex flex-col min-h-0"
                aria-label="Documents"
                data-testid="rail-documents"
              >
                <div className="pl-2 pr-1 py-1.5 flex items-center justify-between shrink-0">
                  <span className="font-sans text-[11px] font-medium text-muted">
                    Documents
                  </span>
                  {onNewDocument && (
                    <button
                      type="button"
                      onClick={onNewDocument}
                      className="h-6 px-1.5 inline-flex items-center gap-1 rounded-[6px] font-sans text-[11.5px] font-medium text-accent hover:bg-sunken-2 transition-colors cursor-pointer"
                      title="New document in this project"
                      data-testid="btn-new-document"
                    >
                      + New
                    </button>
                  )}
                </div>
                <div className="flex-1 min-h-0 max-h-[240px] overflow-y-auto flex flex-col gap-0.5">
                  {documents.length === 0 ? (
                    <p className="px-2 py-1 m-0 font-sans text-[12px] leading-[17px] text-muted">
                      Write up your research next to the canvas. Type @ to link an idea or source.
                    </p>
                  ) : (
                    documents.map((doc) => {
                      const isActive = doc.id === activeDocumentId;
                      const title = doc.title || 'Untitled document';
                      return (
                        <div
                          key={doc.id}
                          onClick={() => onOpenDocument(doc.id)}
                          className={`group relative flex items-center gap-1.5 pl-2 pr-1 py-1.5 rounded-[6px] cursor-pointer transition-colors ${
                            isActive ? 'bg-sunken-2 text-ink-strong' : 'text-ink-3 hover:bg-subtle hover:text-ink-strong'
                          }`}
                          data-testid={`document-item-${doc.id}`}
                        >
                          <DocumentIcon className="w-3 h-3 shrink-0 text-muted" />
                          <button
                            type="button"
                            aria-current={isActive ? 'page' : undefined}
                            className="flex-1 min-w-0 text-left bg-transparent border-0 p-0 cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-topic"
                          >
                            <span className={`block font-sans text-[13px] leading-[18px] truncate ${isActive ? 'font-medium' : ''}`}>
                              {title}
                            </span>
                          </button>
                          <span className="font-sans text-[11px] text-muted shrink-0 group-hover:hidden">
                            {doc.wordCount} {doc.wordCount === 1 ? 'word' : 'words'}
                          </span>
                          {onDeleteDocument && (!canDeleteDocument || canDeleteDocument(doc.id)) && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPendingDocumentDelete(doc);
                              }}
                              className="shrink-0 w-6 h-6 hidden group-hover:inline-flex items-center justify-center text-muted hover:text-danger hover:bg-sunken-2 rounded-[6px] transition-colors cursor-pointer"
                              title={`Delete ${title}`}
                              aria-label={`Delete ${title}`}
                              data-testid={`btn-delete-document-${doc.id}`}
                            >
                              <TrashIcon className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            )}
          </div>

          {dataAnalysisSlot ? (
            <div data-testid="rail-data-analysis-slot">{dataAnalysisSlot}</div>
          ) : onOpenDataWorkspace ? (
            renderNavButton({
              icon: <DataAnalysisIcon className="w-4 h-4" />,
              label: 'Data & Analysis',
              description: 'Datasets & quality',
              testId: 'rail-data-analysis',
              isActive: isDataWorkspaceOpen,
              isDisabled: dataWorkspaceDisabled,
              onClick: onOpenDataWorkspace,
              title: 'Datasets, column mapping, working copies and data quality',
              ariaLabel: 'Data & Analysis',
              ariaPressed: isDataWorkspaceOpen,
            })
          ) : (
            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Data & Analysis is coming soon"
              className={navButtonClass(false, true)}
              data-testid="rail-data-analysis"
            >
              <span className="flex w-4 h-4 shrink-0 items-center justify-center text-muted">
                <DataAnalysisIcon className="w-4 h-4" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-sans text-[13.5px] leading-[18px] truncate">Data &amp; Analysis</span>
                <span className="font-sans text-[11px] leading-[15px] text-muted truncate">Tables &amp; analysis</span>
              </span>
              <span className="shrink-0 rounded-[4px] bg-sunken px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-muted">
                Soon
              </span>
            </button>
          )}

          {onOpenMethodology &&
            renderNavButton({
              icon: <MethodologyIcon className="w-4 h-4" />,
              label: 'Methodology',
              description: 'Design & instruments',
              testId: 'btn-methodology',
              isActive: isMethodologyOpen,
              isDisabled: methodologyDisabled,
              onClick: onOpenMethodology,
              title: 'Methodology diagnostic, consistency checks and instruments',
              ariaLabel: 'Methodology',
              ariaPressed: isMethodologyOpen,
            })}

          {(onOpenChecks || onOpenReadiness) && (
            <>
              <span className="px-3 pt-4 pb-1.5 font-sans text-[11px] font-medium tracking-[0.08em] uppercase text-muted">
                Extensions
              </span>

              {onOpenChecks &&
                renderNavButton({
                  icon: <ObservationsIcon className="w-4 h-4" />,
                  label: 'Checks',
                  description: 'Issues & consistency',
                  testId: 'observations-toggle',
                  isActive: isChecksOpen,
                  isDisabled: checksDisabled,
                  onClick: onOpenChecks,
                  title: 'Open checks panel',
                  ariaLabel:
                    !isChecksOpen && checksCount > 0 ? `Checks (${checksCount})` : 'Checks',
                  ariaPressed: isChecksOpen,
                  badge: {
                    count: checksCount,
                    testId: 'observations-count',
                    ariaLabel: `${checksCount} current ${checksCount === 1 ? 'check' : 'checks'}`,
                  },
                })}

              {onOpenReadiness &&
                renderNavButton({
                  icon: <ReadinessIcon className="w-4 h-4" />,
                  label: 'Review',
                  description: 'Research readiness',
                  testId: 'readiness-toggle',
                  isActive: isReadinessOpen,
                  isDisabled: readinessDisabled,
                  onClick: onOpenReadiness,
                  title: 'Open Research Review',
                  ariaLabel:
                    !isReadinessOpen && readinessCount > 0
                      ? `Review, ${readinessCount} ${readinessCount === 1 ? 'item is' : 'items are'} missing or broken`
                      : 'Review',
                  ariaPressed: isReadinessOpen,
                  badge: {
                    count: readinessCount,
                    testId: 'readiness-error-count',
                    ariaLabel: `${readinessCount} ${readinessCount === 1 ? 'item is' : 'items are'} missing or broken`,
                    tone: 'danger',
                  },
                })}
            </>
          )}
        </nav>

        {/* Trash: restorable until the purge date, then swept away. */}
        {trashedProjects.length > 0 && (
          <section className="border-t border-rule shrink-0" aria-label="Trash" data-testid="rail-trash">
            <button
              type="button"
              onClick={() => setIsTrashOpen((open) => !open)}
              aria-expanded={isTrashOpen}
              className="w-full px-3 py-2 flex items-center justify-between bg-transparent border-0 cursor-pointer hover:bg-subtle transition-colors"
              data-testid="btn-toggle-trash"
            >
              <span className="font-sans text-[11px] font-medium tracking-[0.08em] uppercase text-muted">
                Trash · {trashedProjects.length}
              </span>
              <span className="font-sans text-[11px] text-muted">{isTrashOpen ? '−' : '+'}</span>
            </button>
            {isTrashOpen && (
              <ul className="m-0 px-2 pb-3 list-none flex flex-col gap-1 max-h-[32vh] overflow-y-auto">
                {trashedProjects.map((project) => {
                  const purgeDate = new Date(project.purgeAfter);
                  const purgeLabel = Number.isNaN(purgeDate.getTime())
                    ? 'soon'
                    : purgeDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
                  return (
                    <li key={project.id} className="px-2 py-1.5 rounded-[6px] bg-sunken/60" data-testid={`trash-item-${project.id}`}>
                      <span className="block font-sans text-[13px] leading-[18px] text-ink-3 truncate" title={project.title}>
                        {project.title || 'Untitled project'}
                      </span>
                      <span className="block font-sans text-[11px] text-muted">Deletes {purgeLabel}</span>
                      <span className="mt-1 flex items-center gap-3">
                        {onRestoreProject && (
                          <button
                            type="button"
                            onClick={() => onRestoreProject(project.id)}
                            className="font-sans text-[11px] text-topic hover:underline cursor-pointer"
                            data-testid={`btn-restore-project-${project.id}`}
                          >
                            Restore
                          </button>
                        )}
                        {onPurgeProject && (
                          <button
                            type="button"
                            onClick={() => setPendingPurgeProject(project)}
                            className="font-sans text-[11px] text-danger hover:underline cursor-pointer"
                            data-testid={`btn-purge-project-${project.id}`}
                          >
                            Delete forever
                          </button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {/* Bottom utility area: guide, settings, clickable profile */}
        <div className="border-t border-rule bg-panel p-2 flex flex-col gap-0.5 shrink-0">
          <div ref={guideRef} className="relative">
            {openPopover === 'guide' && (
              <div
                className="absolute left-0 right-0 bottom-[calc(100%+6px)] max-h-[min(70vh,540px)] overflow-y-auto bg-panel border border-rule-strong rounded-[8px] p-3.5 z-50"
                role="dialog"
                aria-label="Canvas quick start"
                data-testid="guide-popover"
              >
                <h3 className="m-0 mb-2.5 font-sans text-[13px] font-medium text-ink-strong">Quick start</h3>
                <ul className="m-0 p-0 list-none flex flex-col gap-2 mb-3.5">
                  {GUIDE_TIPS.map((tip) => (
                    <li key={tip} className="flex gap-2">
                      <span className="mt-[7px] w-1 h-1 rounded-full bg-muted shrink-0" aria-hidden="true" />
                      <span className="font-sans text-[12px] leading-[17px] text-ink-read">{tip}</span>
                    </li>
                  ))}
                </ul>
                <div className="h-px bg-rule mb-2.5" />
                <h3 className="m-0 mb-2 font-sans text-[12px] font-medium text-ink-strong">Shortcuts</h3>
                <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
                  {GUIDE_SHORTCUTS.map((item) => (
                    <li key={item.label} className="flex items-center justify-between gap-3">
                      <span className="font-sans text-[12px] text-ink">{item.label}</span>
                      <span className="flex items-center gap-1 shrink-0 capitalize">
                        {item.keys.map((k) => (
                          <Kbd key={k}>{k}</Kbd>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
                {onOpenAcademy && (
                  <>
                    <div className="h-px bg-rule my-2.5" />
                    <button
                      type="button"
                      onClick={() => {
                        setOpenPopover(null);
                        onOpenAcademy();
                      }}
                      className="w-full h-8 px-2 flex items-center justify-between gap-2 rounded-[6px] border border-rule bg-panel-2 font-sans text-[12px] text-ink-3 hover:text-ink-strong hover:border-rule-strong transition-colors cursor-pointer"
                      data-testid="guide-academy-link"
                    >
                      <span>Open Root Academy</span>
                      <span aria-hidden="true">→</span>
                    </button>
                  </>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={() => togglePopover('guide')}
              aria-expanded={openPopover === 'guide'}
              title="Help & guide"
              className={`w-full h-8 px-2.5 flex items-center gap-2 rounded-[6px] font-sans text-[12.5px] text-ink-3 transition-colors cursor-pointer ${
                openPopover === 'guide' ? 'bg-sunken-2 text-ink-strong' : 'hover:bg-subtle hover:text-ink-strong'
              }`}
              data-testid="btn-guide"
            >
              <GuideIcon className="w-4 h-4 text-muted" />
              <span>Help &amp; guide</span>
            </button>
          </div>

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              title="Settings"
              aria-current={activePage === 'settings' ? 'page' : undefined}
              className={`w-full h-8 px-2.5 flex items-center gap-2 rounded-[6px] font-sans text-[12.5px] transition-colors cursor-pointer ${
                activePage === 'settings'
                  ? 'bg-sunken-2 text-ink-strong font-medium'
                  : 'text-ink-3 hover:bg-subtle hover:text-ink-strong'
              }`}
              data-testid="btn-settings"
            >
              <SettingsIcon className="w-4 h-4 text-muted" />
              <span>Settings</span>
            </button>
          )}

          {user && (
            <div ref={profileRef} className="relative">
              {openPopover === 'profile' && (
                <div
                  className="absolute left-0 right-0 bottom-[calc(100%+6px)] bg-panel border border-rule-strong rounded-[8px] p-1.5 z-50 flex flex-col gap-0.5"
                  role="menu"
                  aria-label="Account"
                  data-testid="profile-menu"
                >
                  {onOpenProfile && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenPopover(null);
                        onOpenProfile();
                      }}
                      className="w-full h-8 px-2.5 flex items-center gap-2 rounded-[6px] font-sans text-[12px] text-ink-read hover:bg-subtle hover:text-ink-strong transition-colors cursor-pointer"
                      data-testid="profile-menu-profile"
                    >
                      Profile
                    </button>
                  )}
                  {onOpenSettings && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOpenPopover(null);
                        onOpenSettings();
                      }}
                      className="w-full h-8 px-2.5 flex items-center gap-2 rounded-[6px] font-sans text-[12px] text-ink-read hover:bg-subtle hover:text-ink-strong transition-colors cursor-pointer"
                      data-testid="profile-menu-settings"
                    >
                      Settings
                    </button>
                  )}
                  <div
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                    data-testid="profile-menu-theme"
                  >
                    <span className="font-sans text-[12px] text-ink-read">Theme</span>
                    <ThemeToggle />
                  </div>
                  {onSignOut && (
                    <>
                      <div className="h-px bg-rule my-1" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setOpenPopover(null);
                          onSignOut();
                        }}
                        className="w-full h-8 px-2.5 flex items-center gap-2 rounded-[6px] font-sans text-[12px] font-medium text-danger hover:bg-danger-soft transition-colors cursor-pointer"
                        data-testid="btn-sign-out"
                      >
                        <SignOutIcon className="w-3.5 h-3.5" />
                        Sign out
                      </button>
                    </>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={() => togglePopover('profile')}
                aria-haspopup="menu"
                aria-expanded={openPopover === 'profile'}
                aria-current={activePage === 'profile' ? 'page' : undefined}
                className={`w-full flex items-center gap-2.5 px-2 py-2 rounded-[6px] text-left transition-colors cursor-pointer ${
                  openPopover === 'profile' || activePage === 'profile' ? 'bg-sunken-2' : 'hover:bg-subtle'
                }`}
                title="Account"
                data-testid="rail-user-profile"
              >
                <span
                  className="w-8 h-8 rounded-full bg-accent text-on-accent flex items-center justify-center shrink-0 font-sans text-[11.5px] font-semibold"
                  aria-hidden="true"
                >
                  {initialsFor(user)}
                </span>
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="font-sans text-[13px] font-medium leading-[17px] text-ink-strong truncate">
                    {user.name?.trim() || 'Your account'}
                  </span>
                  <span className="font-sans text-[11px] text-muted truncate" title={user.email}>
                    {user.email}
                  </span>
                </span>
                <ChevronDownIcon
                  className={`w-3.5 h-3.5 shrink-0 text-muted transition-transform ${openPopover === 'profile' ? 'rotate-180' : ''}`}
                />
              </button>
            </div>
          )}
        </div>
      </aside>

      {pendingProjectDelete && (
        <ConfirmDialog
          testId="confirm-delete-project"
          confirmTestId={`btn-confirm-delete-project-${pendingProjectDelete.id}`}
          cancelTestId={`btn-cancel-delete-project-${pendingProjectDelete.id}`}
          title={`Move “${pendingProjectDelete.title || 'Untitled project'}” to the trash?`}
          description="The project leaves your list. You can restore it from the trash until it is permanently deleted."
          confirmLabel="Move to trash"
          onCancel={() => setPendingProjectDelete(null)}
          onConfirm={() => {
            onDeleteProject?.(pendingProjectDelete.id);
            setPendingProjectDelete(null);
          }}
        />
      )}

      {pendingPurgeProject && (
        <ConfirmDialog
          testId="confirm-purge-project"
          confirmTestId={`btn-confirm-purge-project-${pendingPurgeProject.id}`}
          cancelTestId={`btn-cancel-purge-project-${pendingPurgeProject.id}`}
          title={`Delete “${pendingPurgeProject.title || 'Untitled project'}” forever?`}
          description="This permanently removes the project, its canvas, documents and feedback. This cannot be undone."
          confirmLabel="Delete forever"
          onCancel={() => setPendingPurgeProject(null)}
          onConfirm={() => {
            onPurgeProject?.(pendingPurgeProject.id);
            setPendingPurgeProject(null);
          }}
        />
      )}

      {pendingDocumentDelete && (
        <ConfirmDialog
          testId="confirm-delete-document"
          confirmTestId={`btn-confirm-delete-document-${pendingDocumentDelete.id}`}
          cancelTestId={`btn-cancel-delete-document-${pendingDocumentDelete.id}`}
          title={`Delete “${pendingDocumentDelete.title || 'Untitled document'}”?`}
          description="This document and its content will be removed. This cannot be undone."
          confirmLabel="Delete document"
          onCancel={() => setPendingDocumentDelete(null)}
          onConfirm={() => {
            onDeleteDocument?.(pendingDocumentDelete.id);
            setPendingDocumentDelete(null);
          }}
        />
      )}
    </>
  );
}

/**
 * Semantic alias for ProjectsRail
 */
export const ProjectsRail = StructuralIndexRail;
