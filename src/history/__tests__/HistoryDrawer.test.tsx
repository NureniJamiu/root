import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HistoryDrawer } from '../HistoryDrawer';
import type { ChangeEvent, HistoryFeed } from '../api';

const PROJECT = 'project-1';
const TODAY = new Date();
const YESTERDAY = new Date(TODAY);
YESTERDAY.setDate(TODAY.getDate() - 1);

function iso(date: Date, hour: number): string {
  const copy = new Date(date);
  copy.setHours(hour, 0, 0, 0);
  return copy.toISOString();
}

function dayKey(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function event(overrides: Partial<ChangeEvent> & { id: string }): ChangeEvent {
  return {
    projectId: PROJECT,
    actorId: 'user-1',
    actorName: 'Owner',
    actorKind: 'researcher',
    action: 'node.edited',
    objectKind: 'node',
    objectId: 'node-1',
    summary: 'Edited Objective “Question”',
    metadata: { changed: ['title'] },
    at: iso(TODAY, 9),
    ...overrides,
  };
}

const SUPERVISOR_EVENT = event({
  id: 'event-supervisor',
  actorId: 'user-2',
  actorName: 'Sam Supervisor',
  actorKind: 'supervisor',
  action: 'comment.created',
  summary: 'Commented on “Objective”',
  metadata: null,
  at: iso(TODAY, 10),
});
const EDIT_EVENT = event({ id: 'event-edit', at: iso(TODAY, 9) });
const ADD_EVENT = event({
  id: 'event-add',
  actorKind: 'researcher',
  action: 'node.added',
  summary: 'Added Objective “First”',
  metadata: { type: 'objective' },
  at: iso(YESTERDAY, 16),
});

const SNAPSHOTS = [
  {
    version: 2,
    summary: 'Before this save',
    actorId: 'user-1',
    actorName: 'Owner',
    byteSize: 2048,
    createdAt: iso(TODAY, 8),
  },
];

function feedFor(url: URL): HistoryFeed {
  const actorKind = url.searchParams.get('actorKind');
  const action = url.searchParams.get('action');
  const events = [SUPERVISOR_EVENT, EDIT_EVENT, ADD_EVENT].filter(
    (item) =>
      (!actorKind || item.actorKind === actorKind) && (!action || item.action === action),
  );
  return { events, snapshots: SNAPSHOTS };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/restore')) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (url.pathname.endsWith('/history')) {
      return new Response(JSON.stringify(feedFor(url)), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('HistoryDrawer', () => {
  it('groups events by day and expands a day and an event', async () => {
    const user = userEvent.setup();
    render(<HistoryDrawer projectId={PROJECT} onClose={() => {}} />);

    const today = await screen.findByTestId(`history-day-${dayKey(TODAY)}`);
    expect(within(today).getByText('Today')).toBeTruthy();
    expect(within(today).getByText('2 changes')).toBeTruthy();

    const yesterday = screen.getByTestId(`history-day-${dayKey(YESTERDAY)}`);
    expect(within(yesterday).getByText('Yesterday')).toBeTruthy();
    expect(within(yesterday).getByTestId('history-event-event-add')).toBeTruthy();

    // Collapsing a day hides its rows; expanding it brings them back.
    await user.click(screen.getByTestId(`history-day-toggle-${dayKey(YESTERDAY)}`));
    expect(screen.queryByTestId('history-event-event-add')).toBeNull();
    expect(screen.getByTestId(`history-day-toggle-${dayKey(YESTERDAY)}`).getAttribute('aria-expanded')).toBe(
      'false',
    );
    await user.click(screen.getByTestId(`history-day-toggle-${dayKey(YESTERDAY)}`));
    expect(screen.getByTestId('history-event-event-add')).toBeTruthy();

    // An event row opens its actor, role, action and object.
    const row = screen.getByTestId('history-event-event-supervisor');
    expect(row.textContent).toContain('Sam Supervisor');
    await user.click(screen.getByTestId('history-event-toggle-event-supervisor'));
    const detail = screen.getByTestId('history-event-detail-event-supervisor');
    expect(within(detail).getByText('Sam Supervisor')).toBeTruthy();
    expect(within(detail).getByText('Supervisor')).toBeTruthy();
    expect(within(detail).getByText('comment.created')).toBeTruthy();
    expect(detail.textContent).toContain('node · node-1');
  });

  it('sends the who and what filters to the server and keeps every action available', async () => {
    const user = userEvent.setup();
    render(<HistoryDrawer projectId={PROJECT} onClose={() => {}} />);

    await screen.findByTestId('history-event-event-edit');

    await user.selectOptions(screen.getByTestId('history-actor'), 'supervisor');

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('actorKind=supervisor'))).toBe(true);
    });
    await waitFor(() => {
      expect(screen.queryByTestId('history-event-event-edit')).toBeNull();
    });
    expect(screen.getByTestId('history-event-event-supervisor')).toBeTruthy();

    // The action filter still offers what the first, unfiltered load saw.
    const action = screen.getByTestId('history-action') as HTMLSelectElement;
    expect([...action.options].some((option) => option.value === 'node.edited')).toBe(true);

    await user.selectOptions(action, 'node.edited');
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) => String(input).includes('actorKind=supervisor') && String(input).includes('action=node.edited'),
        ),
      ).toBe(true);
    });
    expect(screen.getByText('No changes match these filters.')).toBeTruthy();

    await user.click(screen.getByTestId('history-clear-filters'));
    await waitFor(() => {
      expect(screen.getByTestId('history-event-event-edit')).toBeTruthy();
    });
    expect((screen.getByTestId('history-actor') as HTMLSelectElement).value).toBe('');
  });

  it('names what a restore will replace and posts the chosen version', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });

    const user = userEvent.setup();
    render(<HistoryDrawer projectId={PROJECT} onClose={() => {}} />);

    const snapshot = await screen.findByTestId('history-snapshot-2');
    expect(snapshot.textContent).toContain('Version 2 · Before this save');

    await user.click(screen.getByTestId('history-restore-2'));
    expect(snapshot.textContent).toContain('Replaces the current canvas with version 2');
    expect(screen.getByTestId('history-confirm-restore-2').textContent).toBe('Replace with v2');

    await user.click(screen.getByTestId('history-confirm-restore-2'));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).endsWith(`/api/projects/${PROJECT}/history/2/restore`) &&
            (init as RequestInit | undefined)?.method === 'POST',
        ),
      ).toBe(true);
    });
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
});
