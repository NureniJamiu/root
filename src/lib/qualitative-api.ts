/**
 * Project-scoped qualitative coding API:
 *
 *   GET    /api/projects/:pid/qualitative                codes + themes
 *   POST   /api/projects/:pid/qualitative/codes          add researcher code
 *   PATCH  /api/projects/:pid/qualitative/codes/:id      rename / notes
 *   POST   /api/projects/:pid/qualitative/codes/:id/accept
 *   POST   /api/projects/:pid/qualitative/codes/:id/reject
 *   POST   /api/projects/:pid/qualitative/codes/:id/merge
 *   POST   /api/projects/:pid/qualitative/themes         create theme/sub-theme
 *   PATCH  /api/projects/:pid/qualitative/themes/:id     edit theme
 *   POST   /api/projects/:pid/qualitative/themes/:id/accept
 *   POST   /api/projects/:pid/qualitative/themes/:id/reject
 *
 * Mounted behind `requireUser` and `requireProject`.
 */

import express from 'express';

import { QualitativeError } from './qualitative-store';
import type { QualitativeStore } from './qualitative-store';

export interface QualitativeAuditEvent {
  action: string;
  objectKind: string;
  objectId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface QualitativeRouterOptions {
  readonly store: QualitativeStore;
  readonly audit?: (
    projectId: string,
    actorId: string,
    event: QualitativeAuditEvent,
  ) => Promise<void> | void;
}

function param(req: express.Request, name: string): string {
  const value = (req.params as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function ownerOf(res: express.Response): string {
  return (res.locals.ownerId as string | undefined) ?? (res.locals.userId as string);
}

function actorOf(res: express.Response): string {
  return (res.locals.actorId as string | undefined) ?? (res.locals.userId as string);
}

export function createQualitativeRouter(options: QualitativeRouterOptions): express.Router {
  const router = express.Router({ mergeParams: true });
  const { store } = options;
  const json = express.json({ limit: '256kb' });

  async function record(
    req: express.Request,
    res: express.Response,
    event: QualitativeAuditEvent,
  ): Promise<void> {
    if (!options.audit) return;
    try {
      await options.audit(param(req, 'pid'), actorOf(res), event);
    } catch (error) {
      console.error('Failed to record a qualitative history event', error);
    }
  }

  function sendError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof QualitativeError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.reasons ? { reasons: error.reasons } : {}),
      });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  router.get('/', async (req, res) => {
    try {
      const datasetId = typeof req.query.datasetId === 'string' ? req.query.datasetId : undefined;
      const rawVersion = typeof req.query.versionNumber === 'string' ? Number(req.query.versionNumber) : undefined;
      const versionNumber =
        rawVersion !== undefined && Number.isInteger(rawVersion) && rawVersion > 0 ? rawVersion : undefined;
      return res.json(
        await store.list(ownerOf(res), param(req, 'pid'), {
          ...(datasetId ? { datasetId } : {}),
          ...(versionNumber !== undefined ? { versionNumber } : {}),
        }),
      );
    } catch (error) {
      return sendError(res, error, 'Failed to load qualitative coding');
    }
  });

  router.post('/codes', json, async (req, res) => {
    try {
      const code = await store.createCode(ownerOf(res), param(req, 'pid'), actorOf(res), req.body);
      await record(req, res, {
        action: 'code.created',
        objectKind: 'qualitative_code',
        objectId: code.id,
        summary: `Coded “${code.quote.slice(0, 60)}” as “${code.label}”`,
        metadata: {
          datasetId: code.datasetId,
          datasetVersionNumber: code.datasetVersionNumber,
          rowIndex: code.rowIndex,
          startOffset: code.startOffset,
          endOffset: code.endOffset,
          label: code.label,
          origin: code.origin,
        },
      });
      return res.status(201).json(code);
    } catch (error) {
      return sendError(res, error, 'Failed to save the code');
    }
  });

  router.patch('/codes/:codeId', json, async (req, res) => {
    try {
      const code = await store.updateCode(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'codeId'),
        req.body,
      );
      await record(req, res, {
        action: 'code.edited',
        objectKind: 'qualitative_code',
        objectId: code.id,
        summary: `Updated code “${code.label}”`,
        metadata: { label: code.label, status: code.status },
      });
      return res.json(code);
    } catch (error) {
      return sendError(res, error, 'Failed to update the code');
    }
  });

  router.post('/codes/:codeId/accept', json, async (req, res) => {
    try {
      const code = await store.setCodeStatus(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'codeId'),
        'accepted',
      );
      await record(req, res, {
        action: 'code.accepted',
        objectKind: 'qualitative_code',
        objectId: code.id,
        summary: `Accepted code “${code.label}”`,
        metadata: { origin: code.origin, datasetVersionNumber: code.datasetVersionNumber },
      });
      return res.json(code);
    } catch (error) {
      return sendError(res, error, 'Failed to accept the code');
    }
  });

  router.post('/codes/:codeId/reject', json, async (req, res) => {
    try {
      const code = await store.setCodeStatus(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'codeId'),
        'rejected',
      );
      await record(req, res, {
        action: 'code.rejected',
        objectKind: 'qualitative_code',
        objectId: code.id,
        summary: `Rejected code “${code.label}”`,
        metadata: { origin: code.origin, datasetVersionNumber: code.datasetVersionNumber },
      });
      return res.json(code);
    } catch (error) {
      return sendError(res, error, 'Failed to reject the code');
    }
  });

  router.post('/codes/:codeId/merge', json, async (req, res) => {
    try {
      const code = await store.mergeCode(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'codeId'),
        req.body,
      );
      await record(req, res, {
        action: 'code.merged',
        objectKind: 'qualitative_code',
        objectId: code.id,
        summary: `Merged code “${code.label}” into another code`,
        metadata: { mergedIntoId: code.mergedIntoId },
      });
      return res.json(code);
    } catch (error) {
      return sendError(res, error, 'Failed to merge the code');
    }
  });

  router.post('/themes', json, async (req, res) => {
    try {
      const theme = await store.createTheme(ownerOf(res), param(req, 'pid'), actorOf(res), req.body);
      await record(req, res, {
        action: 'theme.created',
        objectKind: 'qualitative_theme',
        objectId: theme.id,
        summary: `Created theme “${theme.title}” from ${theme.codeIds.length} code${theme.codeIds.length === 1 ? '' : 's'}`,
        metadata: {
          datasetId: theme.datasetId,
          datasetVersionNumber: theme.datasetVersionNumber,
          codeIds: theme.codeIds,
          parentThemeId: theme.parentThemeId,
          contrastingPerspective: Boolean(theme.contrastingPerspective),
          negativeCaseCount: theme.negativeCaseCodeIds.length,
        },
      });
      return res.status(201).json(theme);
    } catch (error) {
      return sendError(res, error, 'Failed to create the theme');
    }
  });

  router.patch('/themes/:themeId', json, async (req, res) => {
    try {
      const theme = await store.updateTheme(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'themeId'),
        req.body,
      );
      await record(req, res, {
        action: 'theme.edited',
        objectKind: 'qualitative_theme',
        objectId: theme.id,
        summary: `Updated theme “${theme.title}”`,
        metadata: { codeIds: theme.codeIds, status: theme.status },
      });
      return res.json(theme);
    } catch (error) {
      return sendError(res, error, 'Failed to update the theme');
    }
  });

  router.post('/themes/:themeId/accept', json, async (req, res) => {
    try {
      const theme = await store.setThemeStatus(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'themeId'),
        'accepted',
      );
      await record(req, res, {
        action: 'theme.accepted',
        objectKind: 'qualitative_theme',
        objectId: theme.id,
        summary: `Accepted theme “${theme.title}”`,
        metadata: { codeIds: theme.codeIds },
      });
      return res.json(theme);
    } catch (error) {
      return sendError(res, error, 'Failed to accept the theme');
    }
  });

  router.post('/themes/:themeId/reject', json, async (req, res) => {
    try {
      const theme = await store.setThemeStatus(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'themeId'),
        'rejected',
      );
      await record(req, res, {
        action: 'theme.rejected',
        objectKind: 'qualitative_theme',
        objectId: theme.id,
        summary: `Rejected theme “${theme.title}”`,
      });
      return res.json(theme);
    } catch (error) {
      return sendError(res, error, 'Failed to reject the theme');
    }
  });

  return router;
}
