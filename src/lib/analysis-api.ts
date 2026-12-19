/**
 * Project-scoped quantitative analysis API:
 *
 *   GET    /api/projects/:pid/analyses              list result summaries
 *   POST   /api/projects/:pid/analyses/run          methodology-gated native run
 *   POST   /api/projects/:pid/analyses/import       import R/SPSS/Python results
 *   GET    /api/projects/:pid/analyses/:id          full result + executed script
 *   GET    /api/projects/:pid/analyses/:id/script   download the executed script
 *
 * Mounted behind `requireUser` and `requireProject`.
 */

import express from 'express';

import { AnalysisError } from './analysis-store';
import type { AnalysisStore } from './analysis-store';

export interface AnalysisAuditEvent {
  action: string;
  objectKind: string;
  objectId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface AnalysisRouterOptions {
  readonly store: AnalysisStore;
  readonly audit?: (
    projectId: string,
    actorId: string,
    event: AnalysisAuditEvent,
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

function safeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'analysis';
}

export function createAnalysisRouter(options: AnalysisRouterOptions): express.Router {
  const router = express.Router({ mergeParams: true });
  const { store } = options;
  const runJson = express.json({ limit: '256kb' });
  const importJson = express.json({ limit: '6mb' });

  async function record(
    req: express.Request,
    res: express.Response,
    event: AnalysisAuditEvent,
  ): Promise<void> {
    if (!options.audit) return;
    try {
      await options.audit(param(req, 'pid'), actorOf(res), event);
    } catch (error) {
      console.error('Failed to record an analysis history event', error);
    }
  }

  function sendError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof AnalysisError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.reasons ? { reasons: error.reasons } : {}),
        ...(error.datasetId ? { datasetId: error.datasetId } : {}),
        ...(error.versionNumber !== undefined ? { versionNumber: error.versionNumber } : {}),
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
      return sendError(res, error, 'Failed to load analysis results');
    }
  });

  router.post('/run', runJson, async (req, res) => {
    try {
      const created = await store.runNative(
        ownerOf(res),
        param(req, 'pid'),
        actorOf(res),
        req.body,
      );
      await record(req, res, {
        action: 'analysis.ran',
        objectKind: 'analysis_result',
        objectId: created.id,
        summary: `Ran ${created.title}`,
        metadata: {
          datasetId: created.datasetId,
          datasetVersionNumber: created.datasetVersionNumber,
          dataSha256: created.dataSha256,
          technique: created.technique,
          family: created.family,
          source: created.source,
          tool: created.tool,
          scriptVersion: created.scriptVersion,
        },
      });
      return res.status(201).json(created);
    } catch (error) {
      return sendError(res, error, 'Failed to run the analysis');
    }
  });

  router.post('/import', importJson, async (req, res) => {
    try {
      const created = await store.importExternal(
        ownerOf(res),
        param(req, 'pid'),
        actorOf(res),
        req.body,
      );
      await record(req, res, {
        action: 'analysis.imported',
        objectKind: 'analysis_result',
        objectId: created.id,
        summary: `Imported external ${created.tool} result: ${created.title}`,
        metadata: {
          datasetId: created.datasetId,
          datasetVersionNumber: created.datasetVersionNumber,
          dataSha256: created.dataSha256,
          technique: created.technique,
          family: created.family,
          source: created.source,
          tool: created.tool,
          artifacts: created.artifacts.length,
        },
      });
      return res.status(201).json(created);
    } catch (error) {
      return sendError(res, error, 'Failed to import the external analysis result');
    }
  });

  router.get('/:id', async (req, res) => {
    try {
      return res.json(await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id')));
    } catch (error) {
      return sendError(res, error, 'Failed to load the analysis result');
    }
  });

  router.get('/:id/script', async (req, res) => {
    try {
      const result = await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id'));
      if (!result.script) {
        return res.status(404).json({ error: 'This imported result has no executed script attached.' });
      }
      const ext = result.scriptVersion?.startsWith('root-python') ? 'py' : 'txt';
      res.setHeader('Content-Type', ext === 'py' ? 'text/x-python; charset=utf-8' : 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(result.title)}.${ext}"`);
      return res.send(result.script);
    } catch (error) {
      return sendError(res, error, 'Failed to download the analysis script');
    }
  });

  return router;
}
