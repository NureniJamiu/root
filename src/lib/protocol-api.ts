/**
 * Project-scoped experimental protocol log API:
 *
 *   GET    /api/projects/:pid/protocols                    list summaries
 *   POST   /api/projects/:pid/protocols                    create a protocol log
 *   GET    /api/projects/:pid/protocols/:id                detail + conditions + trials + audit
 *   PATCH  /api/projects/:pid/protocols/:id                update header / links / design
 *   DELETE /api/projects/:pid/protocols/:id                delete the protocol log
 *   PUT    /api/projects/:pid/protocols/:id/conditions     replace condition definitions
 *   POST   /api/projects/:pid/protocols/:id/trials         append a trial row
 *   DELETE /api/projects/:pid/protocols/:id/trials/:tid    remove a trial row
 *   GET    /api/projects/:pid/protocols/:id/trials.csv     download the trial table
 *
 * Mounted behind `requireUser` and `requireProject`.
 */

import express from 'express';

import { ProtocolError, protocolTrialsCsv } from './protocol-store';
import type { ProtocolStore } from './protocol-store';

export interface ProtocolAuditEvent {
  action: string;
  objectKind: string;
  objectId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface ProtocolRouterOptions {
  readonly store: ProtocolStore;
  readonly audit?: (
    projectId: string,
    actorId: string,
    event: ProtocolAuditEvent,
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
  return (
    name
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'protocol-trials'
  );
}

export function createProtocolRouter(options: ProtocolRouterOptions): express.Router {
  const router = express.Router({ mergeParams: true });
  const { store } = options;
  const smallJson = express.json({ limit: '128kb' });
  const trialJson = express.json({ limit: '64kb' });

  async function record(
    req: express.Request,
    res: express.Response,
    event: ProtocolAuditEvent,
  ): Promise<void> {
    if (!options.audit) return;
    try {
      await options.audit(param(req, 'pid'), actorOf(res), event);
    } catch (error) {
      console.error('Failed to record a protocol history event', error);
    }
  }

  function sendError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof ProtocolError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  router.get('/', async (req, res) => {
    try {
      return res.json(await store.list(ownerOf(res), param(req, 'pid')));
    } catch (error) {
      return sendError(res, error, 'Failed to load protocol logs');
    }
  });

  router.post('/', smallJson, async (req, res) => {
    try {
      const created = await store.create(
        ownerOf(res),
        param(req, 'pid'),
        actorOf(res),
        req.body,
      );
      await record(req, res, {
        action: 'protocol.created',
        objectKind: 'protocol',
        objectId: created.id,
        summary: `Created experimental protocol “${created.title}”`,
        metadata: { design: created.design, datasetId: created.datasetId },
      });
      return res.status(201).json(created);
    } catch (error) {
      return sendError(res, error, 'Failed to create the protocol log');
    }
  });

  router.get('/:id', async (req, res) => {
    try {
      return res.json(await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id')));
    } catch (error) {
      return sendError(res, error, 'Failed to load the protocol log');
    }
  });

  router.patch('/:id', smallJson, async (req, res) => {
    try {
      const updated = await store.update(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'id'),
        req.body,
      );
      await record(req, res, {
        action: 'protocol.updated',
        objectKind: 'protocol',
        objectId: updated.id,
        summary: `Updated protocol “${updated.title}”`,
        metadata: { design: updated.design, datasetId: updated.datasetId },
      });
      return res.json(updated);
    } catch (error) {
      return sendError(res, error, 'Failed to update the protocol log');
    }
  });

  router.delete('/:id', async (req, res) => {
    try {
      const id = param(req, 'id');
      await store.remove(ownerOf(res), param(req, 'pid'), id);
      await record(req, res, {
        action: 'protocol.deleted',
        objectKind: 'protocol',
        objectId: id,
        summary: 'Deleted an experimental protocol log',
      });
      return res.status(204).end();
    } catch (error) {
      return sendError(res, error, 'Failed to delete the protocol log');
    }
  });

  router.put('/:id/conditions', smallJson, async (req, res) => {
    try {
      const updated = await store.setConditions(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'id'),
        req.body,
      );
      await record(req, res, {
        action: 'protocol.conditions-updated',
        objectKind: 'protocol',
        objectId: updated.id,
        summary: `Defined ${updated.conditions.length} condition${updated.conditions.length === 1 ? '' : 's'} for “${updated.title}”`,
        metadata: { conditions: updated.conditions.map((c) => c.name) },
      });
      return res.json(updated);
    } catch (error) {
      return sendError(res, error, 'Failed to save the protocol conditions');
    }
  });

  router.get('/:id/trials.csv', async (req, res) => {
    try {
      const detail = await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id'));
      const csv = protocolTrialsCsv(detail);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeFileName(detail.title)}-trials.csv"`,
      );
      return res.send(csv);
    } catch (error) {
      return sendError(res, error, 'Failed to export the protocol trial table');
    }
  });

  router.post('/:id/trials', trialJson, async (req, res) => {
    try {
      const actorId = actorOf(res);
      const updated = await store.addTrial(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'id'),
        actorId,
        req.body,
      );
      const latest = updated.trials[updated.trials.length - 1];
      await record(req, res, {
        action: 'protocol.trial-logged',
        objectKind: 'protocol',
        objectId: updated.id,
        summary: `Logged trial ${latest?.trialIndex ?? ''} for subject ${latest?.subjectCode ?? ''} in “${updated.title}”`,
        metadata: {
          trialId: latest?.id,
          subjectCode: latest?.subjectCode,
          conditionName: latest?.conditionName,
          trialIndex: latest?.trialIndex,
        },
      });
      return res.status(201).json(updated);
    } catch (error) {
      return sendError(res, error, 'Failed to log the protocol trial');
    }
  });

  router.delete('/:id/trials/:tid', async (req, res) => {
    try {
      const updated = await store.removeTrial(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'id'),
        param(req, 'tid'),
      );
      await record(req, res, {
        action: 'protocol.trial-removed',
        objectKind: 'protocol',
        objectId: updated.id,
        summary: `Removed a trial row from “${updated.title}”`,
        metadata: { trialId: param(req, 'tid') },
      });
      return res.json(updated);
    } catch (error) {
      return sendError(res, error, 'Failed to remove the protocol trial');
    }
  });

  return router;
}
