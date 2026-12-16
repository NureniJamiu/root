import { useState } from 'react';
import { Button } from '../ui/Button';
import { RootLogo } from './Logo';
import { PanelLeftIcon } from './panelIcons';

export type ProjectRole = 'owner' | 'supervisor' | 'viewer';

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
}

function initialsFor(user: RailUser): string {
  const source = user.name?.trim() || user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : source.slice(0, 2);
  return letters.toUpperCase();
}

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
}: StructuralIndexRailProps): JSX.Element {
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [pendingPurgeId, setPendingPurgeId] = useState<string | null>(null);
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [pendingDocDeleteId, setPendingDocDeleteId] = useState<string | null>(null);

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

  const ownedProjects = projectList.filter((project) => (project.role ?? 'owner') === 'owner');
  const sharedProjects = projectList.filter((project) => (project.role ?? 'owner') !== 'owner');

  const renderProjectRow = (project: ProjectItem, idx: number): JSX.Element => {
    const isActive = project.id === currentActiveId;
    const isConfirmingDelete = pendingDeleteId === project.id;
    const title = project.title || `Project ${idx + 1}`;
    const isOwner = (project.role ?? 'owner') === 'owner';
    return (
      <div
        key={project.id}
        onClick={() => onSelectProject?.(project.id)}
        onMouseLeave={() => isConfirmingDelete && setPendingDeleteId(null)}
        // Rows sit flat on the rail: no box, just a soft tint for the
        // open project and on hover, so the list reads as part of the nav.
        className={`group relative flex items-center gap-2 pl-3 pr-1.5 py-2 rounded-[4px] text-left transition-colors cursor-pointer ${
          isActive ? 'bg-sunken-2 text-ink-strong' : 'text-ink-3 hover:bg-subtle hover:text-ink-strong'
        }`}
        data-testid={`project-item-${project.id}`}
      >
        {isActive && (
          <span className="absolute left-0 top-2.5 bottom-2.5 w-[2px] rounded-full bg-accent" aria-hidden="true" />
        )}
        {/* The row's one real control: Enter/Space on it bubbles up to the row's click handler. */}
        <button
          type="button"
          aria-current={isActive ? 'page' : undefined}
          className="flex flex-col min-w-0 flex-1 text-left bg-transparent border-0 p-0 cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-topic"
        >
          <span className={`font-serif text-[14px] leading-[20px] truncate ${isActive ? 'font-medium' : ''}`}>{title}</span>
        </button>

        {!isOwner && (
          <span
            className="shrink-0 font-mono text-[9px] uppercase tracking-[0.06em] text-muted"
            data-testid={`project-role-${project.id}`}
          >
            {project.role}
          </span>
        )}

        {isOwner && isActive && onSetStartingPoint && !isConfirmingDelete && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSetStartingPoint(project.id);
            }}
            className="shrink-0 w-6 h-6 inline-flex items-center justify-center text-muted hover:text-ink-strong hover:bg-sunken-2 rounded-[2px] transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
            title="Set where you are with this research"
            aria-label={`Set the starting point of ${title}`}
            data-testid={`btn-starting-point-${project.id}`}
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="m15.5 8.5-2 5-5 2 2-5z" />
            </svg>
          </button>
        )}
        {isOwner &&
          onDeleteProject &&
          (isConfirmingDelete ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPendingDeleteId(null);
                onDeleteProject(project.id);
              }}
              className="shrink-0 h-6 px-2 font-mono text-[9.5px] font-medium rounded-[2px] bg-danger-fill text-on-accent hover:bg-danger-strong transition-colors cursor-pointer"
              data-testid={`btn-confirm-delete-project-${project.id}`}
            >
              Trash?
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPendingDeleteId(project.id);
              }}
              className="shrink-0 w-6 h-6 inline-flex items-center justify-center text-muted hover:text-danger hover:bg-sunken-2 rounded-[2px] transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
              title={`Move ${title} to the trash`}
              aria-label={`Move ${title} to the trash`}
              data-testid={`btn-delete-project-${project.id}`}
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 6h18" />
                <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
              </svg>
            </button>
          ))}
      </div>
    );
  };

  return (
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
          className="flex items-center rounded-[2px] hover:opacity-80 transition-opacity cursor-pointer disabled:cursor-default"
          title={onNavigateHome ? 'Back to home' : undefined}
        >
          <RootLogo className="h-8 w-auto" />
        </button>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 inline-flex items-center justify-center rounded-[2px] text-muted hover:text-ink-strong hover:bg-sunken-2 transition-colors cursor-pointer"
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            data-testid="btn-close-projects"
          >
            <PanelLeftIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Section heading + primary action */}
      <div className="px-3 pt-4 pb-3 flex flex-col gap-3 shrink-0">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] font-medium tracking-[0.08em] uppercase text-ink-3">
            Projects
          </span>
          <span className="font-mono text-[10px] text-muted">{projectList.length}</span>
        </div>
        <Button
          size="sm"
          variant="cobalt"
          onClick={onNewProject}
          className="w-full h-10 bg-accent text-[11px] uppercase"
          icon={
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          }
          data-testid="btn-new-project"
        >
          New Project
        </Button>
      </div>

      {/* Project list */}
      <nav className="flex-1 min-h-0 overflow-y-auto px-2 pb-3 flex flex-col gap-px" aria-label="Projects">
        {ownedProjects.length > 0 &&
          ownedProjects.map((project, idx) => renderProjectRow(project, idx))}

        {sharedProjects.length > 0 && (
          <>
            <span className="px-3 pt-3 pb-1 font-mono text-[9.5px] font-medium tracking-[0.08em] uppercase text-muted">
              Shared with you
            </span>
            {sharedProjects.map((project, idx) => renderProjectRow(project, idx))}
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
            <span className="font-mono text-[10px] font-medium tracking-[0.08em] uppercase text-muted">
              Trash · {trashedProjects.length}
            </span>
            <span className="font-mono text-[10px] text-muted">{isTrashOpen ? '−' : '+'}</span>
          </button>
          {isTrashOpen && (
            <ul className="m-0 px-2 pb-3 list-none flex flex-col gap-1 max-h-[32vh] overflow-y-auto">
              {trashedProjects.map((project) => {
                const purgeDate = new Date(project.purgeAfter);
                const purgeLabel = Number.isNaN(purgeDate.getTime())
                  ? 'soon'
                  : purgeDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
                return (
                  <li key={project.id} className="px-2 py-1.5 rounded-[4px] bg-sunken/60" data-testid={`trash-item-${project.id}`}>
                    <span className="block font-serif text-[13px] leading-[18px] text-ink-3 truncate" title={project.title}>
                      {project.title || 'Untitled project'}
                    </span>
                    <span className="block font-mono text-[9px] text-muted">Deletes {purgeLabel}</span>
                    <span className="mt-1 flex items-center gap-3">
                      {onRestoreProject && (
                        <button
                          type="button"
                          onClick={() => onRestoreProject(project.id)}
                          className="font-mono text-[9.5px] text-topic hover:underline cursor-pointer"
                          data-testid={`btn-restore-project-${project.id}`}
                        >
                          Restore
                        </button>
                      )}
                      {onPurgeProject &&
                        (pendingPurgeId === project.id ? (
                          <span className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setPendingPurgeId(null);
                                onPurgeProject(project.id);
                              }}
                              className="font-mono text-[9.5px] text-danger hover:underline cursor-pointer"
                              data-testid={`btn-confirm-purge-project-${project.id}`}
                            >
                              Delete forever?
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingPurgeId(null)}
                              className="font-mono text-[9.5px] text-muted hover:underline cursor-pointer"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setPendingPurgeId(project.id)}
                            className="font-mono text-[9.5px] text-danger hover:underline cursor-pointer"
                            data-testid={`btn-purge-project-${project.id}`}
                          >
                            Delete forever
                          </button>
                        ))}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Documents of the open project */}
      {documents && onOpenDocument && (
        <section
          className="border-t border-rule flex flex-col min-h-0 max-h-[42%] shrink-0"
          aria-label="Documents"
          data-testid="rail-documents"
        >
          <div className="px-3 pt-3 pb-2 flex items-center justify-between shrink-0">
            <span className="font-mono text-[10px] font-medium tracking-[0.08em] uppercase text-ink-3">
              Documents
            </span>
            {onNewDocument && (
              <button
                type="button"
                onClick={onNewDocument}
                className="h-6 px-2 inline-flex items-center gap-1 rounded-[2px] font-mono text-[10px] text-accent hover:bg-sunken-2 transition-colors cursor-pointer"
                title="New document in this project"
                data-testid="btn-new-document"
              >
                + New
              </button>
            )}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3 flex flex-col gap-px">
            {documents.length === 0 ? (
              <p className="px-3 py-1 m-0 font-serif text-[13px] leading-[18px] text-muted">
                Write up your research next to the canvas. Cite ideas with @.
              </p>
            ) : (
              documents.map((doc) => {
                const isActive = doc.id === activeDocumentId;
                const isConfirming = pendingDocDeleteId === doc.id;
                const title = doc.title || 'Untitled document';
                return (
                  <div
                    key={doc.id}
                    onClick={() => onOpenDocument(doc.id)}
                    onMouseLeave={() => isConfirming && setPendingDocDeleteId(null)}
                    className={`group relative flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-[4px] cursor-pointer transition-colors ${
                      isActive ? 'bg-sunken-2 text-ink-strong' : 'text-ink-3 hover:bg-subtle hover:text-ink-strong'
                    }`}
                    data-testid={`document-item-${doc.id}`}
                  >
                    <svg className="w-3.5 h-3.5 shrink-0 text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                      <path d="M14 2v6h6" />
                    </svg>
                    <button
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      className="flex-1 min-w-0 text-left bg-transparent border-0 p-0 cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-topic"
                    >
                      <span className={`block font-serif text-[14px] leading-[19px] truncate ${isActive ? 'font-medium' : ''}`}>
                        {title}
                      </span>
                    </button>
                    <span className="font-mono text-[9.5px] text-muted shrink-0 group-hover:hidden">
                      {doc.wordCount} w
                    </span>
                    {onDeleteDocument &&
                      (isConfirming ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDocDeleteId(null);
                            onDeleteDocument(doc.id);
                          }}
                          className="shrink-0 h-6 px-2 font-mono text-[9.5px] font-medium rounded-[2px] bg-danger-fill text-on-accent hover:bg-danger-strong transition-colors cursor-pointer"
                          data-testid={`btn-confirm-delete-document-${doc.id}`}
                        >
                          Delete?
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDocDeleteId(doc.id);
                          }}
                          className="shrink-0 w-6 h-6 hidden group-hover:inline-flex items-center justify-center text-muted hover:text-danger hover:bg-sunken-2 rounded-[2px] transition-colors cursor-pointer"
                          title={`Delete ${title}`}
                          aria-label={`Delete ${title}`}
                          data-testid={`btn-delete-document-${doc.id}`}
                        >
                          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M3 6h18" />
                            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                            <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                          </svg>
                        </button>
                      ))}
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* Account footer: sign out, then the signed-in profile beneath it */}
      {(onSignOut || user) && (
        <div className="border-t border-rule bg-panel p-2 flex flex-col gap-1 shrink-0">
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="h-8 px-2 flex items-center gap-2 rounded-[2px] font-mono text-[11px] text-danger bg-danger-soft hover:bg-danger-soft transition-colors cursor-pointer"
              data-testid="btn-sign-out"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
              Sign out
            </button>
          )}

          {user && (
            <div className="flex items-center gap-2.5 px-2 py-2 border-t border-sunken-2" data-testid="rail-user-profile">
              <div
                className="w-8 h-8 rounded-full bg-accent text-on-accent flex items-center justify-center shrink-0 font-mono text-[11px] font-medium"
                aria-hidden="true"
              >
                {initialsFor(user)}
              </div>
              <div className="flex flex-col min-w-0">
                <span className="font-serif text-[13px] font-medium leading-[16px] text-ink-strong truncate">
                  {user.name?.trim() || 'Your account'}
                </span>
                <span className="font-mono text-[9.5px] text-muted truncate" title={user.email}>
                  {user.email}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

/**
 * Semantic alias for ProjectsRail
 */
export const ProjectsRail = StructuralIndexRail;
