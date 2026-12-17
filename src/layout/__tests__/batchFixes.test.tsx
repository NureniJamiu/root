import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppHeader } from '../AppHeader';
import { StructuralIndexRail } from '../StructuralIndexRail';
import { NodeInspectorRail } from '../NodeInspectorRail';
import { CanvasView } from '../../canvas/CanvasView';
import { useCanvasStore, emptyCanvas } from '../../data';
import { setThemePreference } from '../../theme/theme';

// Mock reactflow styles
vi.mock('reactflow/dist/style.css', () => ({}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

describe('Batch Fixes Verification', () => {
  beforeAll(() => {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: ResizeObserverStub,
    });
  });

  afterEach(() => {
    setThemePreference('system');
  });
  it('Projects rail renders a compact project switcher, close button, and blue New Project button', () => {
    const handleClose = vi.fn();
    const handleNewProject = vi.fn();
    const handleSelectProject = vi.fn();

    render(
      <StructuralIndexRail
        nodeCount={3}
        onClose={handleClose}
        onNewProject={handleNewProject}
        onSelectProject={handleSelectProject}
        projects={[
          { id: 'p1', title: 'Biology Research', nodeCount: 3 },
          { id: 'p2', title: 'Cognitive Science', nodeCount: 0 },
        ]}
        activeProjectId="p1"
      />
    );

    const switcher = screen.getByTestId('project-switcher');
    expect(switcher).toHaveTextContent('Biology Research');
    expect(switcher).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('project-item-p2')).not.toBeInTheDocument();

    const closeBtn = screen.getByTestId('btn-close-projects');
    expect(closeBtn).toBeInTheDocument();
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalledTimes(1);

    const newProjectBtn = screen.getByTestId('btn-new-project');
    expect(newProjectBtn).toBeInTheDocument();
    // Verify blue background styling
    expect(newProjectBtn.className).toContain('bg-accent');

    fireEvent.click(newProjectBtn);
    expect(handleNewProject).toHaveBeenCalledTimes(1);

    fireEvent.click(switcher);
    expect(switcher).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('project-item-p2')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('project-item-p2'));
    expect(handleSelectProject).toHaveBeenCalledWith('p2');
    expect(screen.queryByTestId('project-switcher-menu')).not.toBeInTheDocument();
  });

  it('Projects rail opens the account menu from the profile trigger, and delete asks for confirmation', () => {
    const handleSignOut = vi.fn();
    const handleDelete = vi.fn();

    render(
      <StructuralIndexRail
        nodeCount={0}
        projects={[{ id: 'p1', title: 'Biology Research', nodeCount: 3 }]}
        activeProjectId="p1"
        onDeleteProject={handleDelete}
        user={{ name: 'Ada Lovelace', email: 'ada@example.com' }}
        onSignOut={handleSignOut}
      />
    );

    const profile = screen.getByTestId('rail-user-profile');
    expect(profile).toHaveTextContent('Ada Lovelace');
    expect(profile).toHaveTextContent('ada@example.com');
    expect(profile).toHaveTextContent('AL');
    expect(screen.queryByTestId('btn-sign-out')).not.toBeInTheDocument();
    fireEvent.click(profile);
    const signOut = screen.getByTestId('btn-sign-out');
    fireEvent.click(signOut);
    expect(handleSignOut).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('project-switcher'));
    fireEvent.click(screen.getByTestId('btn-delete-project-p1'));
    expect(handleDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('btn-confirm-delete-project-p1'));
    expect(handleDelete).toHaveBeenCalledWith('p1');
  });

  it('Profile menu offers Profile, Settings, Theme and Sign out', () => {
    const onOpenProfile = vi.fn();
    const onOpenSettings = vi.fn();
    const onSignOut = vi.fn();

    render(
      <StructuralIndexRail
        nodeCount={0}
        projects={[{ id: 'p1', title: 'Biology Research', nodeCount: 3 }]}
        activeProjectId="p1"
        user={{ name: 'Ada Lovelace', email: 'ada@example.com' }}
        onOpenProfile={onOpenProfile}
        onOpenSettings={onOpenSettings}
        onSignOut={onSignOut}
      />,
    );

    const profile = screen.getByTestId('rail-user-profile');
    fireEvent.click(profile);
    const menu = screen.getByTestId('profile-menu');
    expect(menu).toBeInTheDocument();
    expect(screen.getByTestId('profile-menu-profile')).toHaveTextContent('Profile');
    expect(screen.getByTestId('profile-menu-settings')).toHaveTextContent('Settings');
    expect(screen.getByTestId('profile-menu-theme')).toContainElement(screen.getByTestId('theme-toggle'));
    expect(screen.getByTestId('btn-sign-out')).toHaveTextContent('Sign out');

    fireEvent.click(screen.getByTestId('profile-menu-profile'));
    expect(onOpenProfile).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('profile-menu')).not.toBeInTheDocument();

    fireEvent.click(profile);
    fireEvent.click(screen.getByTestId('profile-menu-settings'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('profile-menu')).not.toBeInTheDocument();

    fireEvent.click(profile);
    fireEvent.click(screen.getByRole('radio', { name: 'Dark theme' }));
    expect(localStorage.getItem('root.theme')).toBe('dark');

    fireEvent.click(screen.getByTestId('btn-sign-out'));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('profile-menu')).not.toBeInTheDocument();
  });

  it('Sidebar Extensions hosts Checks and Review with counts, active state and callbacks', () => {
    const onOpenChecks = vi.fn();
    const onOpenReadiness = vi.fn();
    render(
      <StructuralIndexRail
        nodeCount={0}
        onOpenChecks={onOpenChecks}
        isChecksOpen={false}
        checksCount={2}
        onOpenReadiness={onOpenReadiness}
        isReadinessOpen={true}
        readinessCount={3}
      />,
    );

    const checks = screen.getByTestId('observations-toggle');
    expect(checks).toHaveTextContent('Checks');
    expect(checks).toHaveAttribute('aria-label', 'Checks (2)');
    expect(screen.getByTestId('observations-count')).toHaveTextContent('2');
    fireEvent.click(checks);
    expect(onOpenChecks).toHaveBeenCalledTimes(1);

    const review = screen.getByTestId('readiness-toggle');
    expect(review).toHaveTextContent('Review');
    expect(review).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('readiness-error-count')).toHaveTextContent('3');
    fireEvent.click(review);
    expect(onOpenReadiness).toHaveBeenCalledTimes(1);
  });

  it('Projects rail uses friendly research-stage, word-count, and @-linking wording', () => {
    const onSetStartingPoint = vi.fn();
    const { rerender } = render(
      <StructuralIndexRail
        nodeCount={0}
        projects={[{ id: 'p1', title: 'Biology Research', nodeCount: 0 }]}
        activeProjectId="p1"
        onSetStartingPoint={onSetStartingPoint}
        documents={[]}
        onOpenDocument={vi.fn()}
        onNewDocument={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('project-switcher'));
    expect(screen.getByTestId('btn-starting-point-p1')).toHaveAttribute('title', 'Research stage');
    expect(screen.getByText(/Type @ to link an idea or source\./)).toBeInTheDocument();

    rerender(
      <StructuralIndexRail
        nodeCount={0}
        projects={[{ id: 'p1', title: 'Biology Research', nodeCount: 0 }]}
        activeProjectId="p1"
        documents={[
          { id: 'd1', title: 'Field notes', wordCount: 24 },
          { id: 'd2', title: 'Draft', wordCount: 1 },
        ]}
        onOpenDocument={vi.fn()}
      />,
    );

    expect(screen.getByText('24 words')).toBeInTheDocument();
    expect(screen.getByText('1 word')).toBeInTheDocument();
  });

  it('Sidebar organizes workspace extensions and bottom utility actions', () => {
    const onSelectView = vi.fn();
    const onOpenMethodology = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <StructuralIndexRail
        nodeCount={0}
        projects={[{ id: 'p1', title: 'Biology Research', nodeCount: 0 }]}
        activeProjectId="p1"
        viewMode="library"
        onSelectView={onSelectView}
        onOpenMethodology={onOpenMethodology}
        onOpenSettings={onOpenSettings}
        documents={[]}
        onOpenDocument={vi.fn()}
      />,
    );

    expect(screen.getByTestId('view-mode-library')).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByTestId('rail-nav-canvas'));
    expect(onSelectView).toHaveBeenCalledWith('canvas');
    fireEvent.click(screen.getByTestId('view-mode-library'));
    expect(onSelectView).toHaveBeenCalledWith('library');
    fireEvent.click(screen.getByTestId('rail-writing'));
    expect(onSelectView).toHaveBeenCalledWith('write');
    expect(screen.getByTestId('rail-data-analysis')).toBeDisabled();

    fireEvent.click(screen.getByTestId('btn-methodology'));
    expect(onOpenMethodology).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('btn-settings'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('btn-guide'));
    const guide = screen.getByTestId('guide-popover');
    expect(guide).toHaveTextContent('Quick start');
    expect(guide).toHaveTextContent('Shortcuts');
  });

  it('NodeInspectorRail renders close button and calls onClose to slide right', () => {
    const handleClose = vi.fn();

    render(
      <NodeInspectorRail
        onClose={handleClose}
      />
    );

    expect(screen.getByText('Node Inspector')).toBeInTheDocument();
    const closeBtn = screen.getByTestId('btn-close-inspector');
    expect(closeBtn).toBeInTheDocument();
    fireEvent.click(closeBtn);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('AppHeader shows sidebar toggle + logo only while collapsed, and toggles the inspector', () => {
    const onToggleSidebar = vi.fn();
    const onToggleInspector = vi.fn();
    const onSelectTypeFilter = vi.fn();
    const onAddNode = vi.fn();

    const { rerender } = render(
      <AppHeader
        title="My Canvas"
        onAddNode={onAddNode}
        isSidebarOpen={true}
        onToggleSidebar={onToggleSidebar}
        isInspectorOpen={true}
        onToggleInspector={onToggleInspector}
        activeTypeFilter={null}
        onSelectTypeFilter={onSelectTypeFilter}
      />
    );

    // Sidebar open: the logo and expand toggle live in the sidebar, not the header
    expect(screen.queryByTestId('btn-toggle-sidebar')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Root')).not.toBeInTheDocument();
    // Theme lives in the profile menu and settings, not the header.
    expect(screen.queryByTestId('theme-toggle')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-toggle-inspector'));
    expect(onToggleInspector).toHaveBeenCalledTimes(1);

    // Secondary utilities stay tucked away until the overflow menu opens.
    expect(screen.queryByTestId('type-filter-select')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('btn-header-menu'));
    fireEvent.change(screen.getByTestId('type-filter-select'), { target: { value: 'question' } });
    expect(onSelectTypeFilter).toHaveBeenCalledWith('question');

    fireEvent.click(screen.getByTestId('btn-add-idea'));
    expect(onAddNode).toHaveBeenCalledTimes(1);

    // Guide and Methodology live in the sidebar, not the header
    expect(screen.queryByTestId('btn-guide')).not.toBeInTheDocument();
    expect(screen.queryByTestId('btn-methodology')).not.toBeInTheDocument();

    // Viewport controls no longer live in the header
    expect(screen.queryByTestId('btn-fit')).not.toBeInTheDocument();

    rerender(
      <AppHeader
        title="My Canvas"
        onAddNode={onAddNode}
        isSidebarOpen={false}
        onToggleSidebar={onToggleSidebar}
        isInspectorOpen={false}
        onToggleInspector={onToggleInspector}
      />
    );
    expect(screen.getByLabelText('Root')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('btn-toggle-sidebar'));
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  });

  it('AppHeader shows the save state beside the title and tucks project tools into a grouped menu', () => {
    render(
      <AppHeader
        title="My Canvas"
        onAddNode={vi.fn()}
        saveStatus="saving"
        shareSlot={
          <button type="button" data-testid="test-share">
            Share
          </button>
        }
        historySlot={
          <button type="button" data-testid="test-history">
            Version history
          </button>
        }
        exportSlot={
          <button type="button" data-testid="test-export">
            Export project…
          </button>
        }
        integritySlot={
          <button type="button" data-testid="test-integrity">
            Integrity &amp; sources
          </button>
        }
        readerSlot={
          <button type="button" data-testid="test-reader">
            Read web page
          </button>
        }
        onSelectTypeFilter={vi.fn()}
      />
    );

    expect(screen.getByTestId('save-status')).toHaveAttribute('data-status', 'saving');
    expect(screen.getByTestId('test-share')).toBeInTheDocument();
    expect(screen.queryByTestId('test-history')).not.toBeInTheDocument();
    expect(screen.queryByTestId('test-export')).not.toBeInTheDocument();
    expect(screen.queryByTestId('test-integrity')).not.toBeInTheDocument();
    expect(screen.queryByTestId('test-reader')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-header-menu'));
    const menu = screen.getByTestId('header-menu');
    expect(menu).toBeInTheDocument();
    expect(menu).toHaveTextContent('Project');
    expect(menu).toHaveTextContent('Reading & view');
    expect(screen.getByTestId('test-history')).toBeInTheDocument();
    expect(screen.getByTestId('test-export')).toBeInTheDocument();
    expect(screen.getByTestId('test-integrity')).toBeInTheDocument();
    expect(screen.getByTestId('test-reader')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('test-export'));
    expect(screen.queryByTestId('header-menu')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-header-menu'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('header-menu')).not.toBeInTheDocument();
  });

  it('CanvasView toolbar is the single home for pan, zoom, fit, root and auto layout', () => {
    const onTogglePan = vi.fn();
    useCanvasStore.setState({
      canvas: emptyCanvas(),
      selection: { nodeId: null, edgeId: null },
      editor: { openNodeId: null },
      deletePrompt: { nodeId: null },
      viewport: { x: 0, y: 0, zoom: 1 },
    });

    render(<CanvasView isPanActive={false} onTogglePan={onTogglePan} />);

    for (const id of ['btn-zoom-in', 'btn-zoom-out', 'btn-fit', 'btn-root', 'btn-auto-layout']) {
      expect(screen.getAllByTestId(id)).toHaveLength(1);
    }
    fireEvent.click(screen.getByTestId('btn-pan'));
    expect(onTogglePan).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('btn-pan')).toHaveAttribute('aria-pressed', 'false');
  });

  it('CanvasView does not contain any coordinate labels (COORD:)', () => {
    useCanvasStore.setState({
      canvas: emptyCanvas(),
      selection: { nodeId: null, edgeId: null },
      editor: { openNodeId: null },
      deletePrompt: { nodeId: null },
      viewport: { x: 123.4, y: 567.8, zoom: 1.5 },
    });

    const { container } = render(<CanvasView />);

    // Must not contain any COORD: text
    expect(container.textContent).not.toContain('COORD:');
    expect(container.textContent).not.toContain('Cartesian Orthographic');
  });
});
