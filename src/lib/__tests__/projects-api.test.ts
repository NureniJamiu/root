import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  fetchProjects,
  fetchTrashedProjects,
  purgeProjectApi,
  restoreProjectApi,
  fetchProject,
  createProjectApi,
  updateProjectApi,
  deleteProjectApi,
} from '../projects-api';
import { emptyCanvas } from '../../data';

describe('Projects API Client & Database Boundary', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('fetchProjects calls GET /api/projects with credentials and returns items', async () => {
    const mockProjects = [
      {
        id: 'proj-1',
        title: 'Project 1',
        nodeCount: 3,
        updatedAt: '2026-10-03T10:00:00Z',
      },
    ];

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockProjects,
    });

    const result = await fetchProjects();
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/projects', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    expect(result).toEqual(mockProjects);
  });

  it('fetchProject calls GET /api/projects/:id and returns project with canvas', async () => {
    const mockCanvas = emptyCanvas();
    const mockDetail = {
      id: 'proj-1',
      title: 'Project 1',
      nodeCount: 0,
      canvas: mockCanvas,
      createdAt: '2026-10-03T10:00:00Z',
      updatedAt: '2026-10-03T10:00:00Z',
    };

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockDetail,
    });

    const result = await fetchProject('proj-1');
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/projects/proj-1', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    expect(result).toEqual(mockDetail);
  });

  it('createProjectApi calls POST /api/projects', async () => {
    const canvas = emptyCanvas();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: canvas.id,
        title: 'New Research Project',
        nodeCount: 0,
        updatedAt: '2026-10-03T10:00:00Z',
      }),
    });

    const result = await createProjectApi({
      id: canvas.id,
      title: 'New Research Project',
      canvas,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/projects',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      }),
    );
    expect(result?.id).toBe(canvas.id);
  });

  it('updateProjectApi calls PUT /api/projects/:id', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
    });

    const canvas = emptyCanvas();
    const success = await updateProjectApi('proj-1', {
      title: 'Updated Title',
      canvas,
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/projects/proj-1',
      expect.objectContaining({
        method: 'PUT',
      }),
    );
    expect(success.ok).toBe(true);
  });

  it('fetchTrashedProjects asks for the trash and returns its items', async () => {
    const item = {
      id: 'proj-1',
      title: 'Old study',
      nodeCount: 2,
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: '2026-01-02T00:00:00.000Z',
      purgeAfter: '2026-02-01T00:00:00.000Z',
    };
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [item] });

    expect(await fetchTrashedProjects()).toEqual([item]);
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/projects?trash=1', {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
  });

  it('restores and purges through the project routes', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true });

    expect(await restoreProjectApi('proj-1')).toBe(true);
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/projects/proj-1/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });

    expect(await purgeProjectApi('proj-1')).toBe(true);
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/projects/proj-1/purge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
  });

  it('deleteProjectApi calls DELETE /api/projects/:id', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
    });

    const success = await deleteProjectApi('proj-1');
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/projects/proj-1', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    expect(success).toBe(true);
  });
});
