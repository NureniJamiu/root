/**
 * Project-scoped Data Workspace API:
 *
 *   GET    /api/projects/:pid/datasets
 *   POST   /api/projects/:pid/datasets              upload immutable source + version 1
 *   GET    /api/projects/:pid/datasets/:id          detail, columns, versions
 *   GET    /api/projects/:pid/datasets/:id/source   original upload bytes
 *   GET    /api/projects/:pid/datasets/:id/media    inline, range-capable media stream
 *   POST   /api/projects/:pid/datasets/:id/transcript import an .srt/.vtt transcript sidecar
 *   PUT    /api/projects/:pid/datasets/:id/columns  column → Variable mapping
 *   GET    /api/projects/:pid/datasets/:id/versions/:version
 *   POST   /api/projects/:pid/datasets/:id/versions derive a working copy
 *   POST   /api/projects/:pid/datasets/:id/versions/:version/flags/:flagId/disposition
 *
 * Mounted behind `requireUser` and `requireProject`, which put the owning user
 * and actor on `res.locals`.
 */

import express from 'express';

import { DATASET_MAX_BYTES } from './dataset-parse';
import { DatasetError } from './dataset-store';
import type { DatasetStore } from './dataset-store';

export interface DatasetAuditEvent {
  action: string;
  objectKind: string;
  objectId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface DatasetRouterOptions {
  readonly store: DatasetStore;
  readonly audit?: (
    projectId: string,
    actorId: string,
    event: DatasetAuditEvent,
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

function decodeBase64(input: string): Uint8Array {
  const clean = input.replace(/^data:[^,]*;base64,/, '').replace(/\s+/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new DatasetError(400, 'invalid', 'The uploaded file was not valid base64 data.');
  }
  let binary: string;
  try {
    binary = atob(clean);
  } catch {
    throw new DatasetError(400, 'invalid', 'The uploaded file was not valid base64 data.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function safeFileName(name: string): string {
  return name.replace(/[\r\n"\\/]+/g, '_').slice(0, 255) || 'dataset';
}

function parseByteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'invalid' | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return 'invalid';
  if (size <= 0) return 'invalid';
  const startRaw = match[1] ?? '';
  const endRaw = match[2] ?? '';
  if (startRaw === '' && endRaw === '') return 'invalid';
  let start: number;
  let end: number;
  if (startRaw === '') {
    const suffix = Number(endRaw);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startRaw);
    if (!Number.isInteger(start) || start < 0 || start >= size) return 'invalid';
    if (endRaw === '') {
      end = size - 1;
    } else {
      end = Number(endRaw);
      if (!Number.isInteger(end) || end < start) return 'invalid';
      end = Math.min(end, size - 1);
    }
  }
  return { start, end };
}

export function createDatasetRouter(options: DatasetRouterOptions): express.Router {
  const router = express.Router({ mergeParams: true });
  const { store } = options;
  const uploadJson = express.json({ limit: '16mb' });

  async function record(
    req: express.Request,
    res: express.Response,
    event: DatasetAuditEvent,
  ): Promise<void> {
    if (!options.audit) return;
    try {
      await options.audit(param(req, 'pid'), actorOf(res), event);
    } catch (error) {
      console.error('Failed to record a dataset history event', error);
    }
  }

  function sendError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof DatasetError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  router.get('/', async (req, res) => {
    try {
      return res.json(await store.list(ownerOf(res), param(req, 'pid')));
    } catch (error) {
      return sendError(res, error, 'Failed to load datasets');
    }
  });

  router.post('/', uploadJson, async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.fileBase64 !== 'string') {
        return res.status(400).json({ error: 'Choose a file to upload.' });
      }
      if (body.fileBase64.length > Math.ceil(DATASET_MAX_BYTES / 3) * 4 + 1024) {
        return res.status(413).json({ error: 'Datasets can be at most 10 MB.', code: 'too-large' });
      }
      const bytes = decodeBase64(body.fileBase64);
      const created = await store.create(ownerOf(res), param(req, 'pid'), actorOf(res), {
        title: typeof body.title === 'string' ? body.title : '',
        description: typeof body.description === 'string' ? body.description : '',
        fileName: typeof body.fileName === 'string' ? body.fileName : '',
        bytes,
        instrumentNodeId: typeof body.instrumentNodeId === 'string' ? body.instrumentNodeId : '',
        objectiveNodeIds: Array.isArray(body.objectiveNodeIds)
          ? body.objectiveNodeIds.filter((id): id is string => typeof id === 'string')
          : [],
      });
      await record(req, res, {
        action: 'dataset.uploaded',
        objectKind: 'dataset',
        objectId: created.id,
        summary: `Uploaded dataset “${created.title}” (${created.sourceFileName})`,
        metadata: {
          version: 1,
          rows: created.rowCount ?? 0,
          columns: created.columnCount ?? 0,
          sourceSha256: created.sourceSha256,
        },
      });
      return res.status(201).json(created);
    } catch (error) {
      return sendError(res, error, 'Failed to upload the dataset');
    }
  });

  router.get('/:id', async (req, res) => {
    try {
      return res.json(await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id')));
    } catch (error) {
      return sendError(res, error, 'Failed to load the dataset');
    }
  });

  router.get('/:id/source', async (req, res) => {
    try {
      const source = await store.readSource(ownerOf(res), param(req, 'pid'), param(req, 'id'));
      res.setHeader('Content-Type', source.mime);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeFileName(source.fileName)}"; filename*=UTF-8''${encodeURIComponent(source.fileName)}`,
      );
      return res.send(Buffer.from(source.bytes));
    } catch (error) {
      return sendError(res, error, 'Failed to download the original file');
    }
  });

  router.get('/:id/media', async (req, res) => {
    try {
      const source = await store.readSource(ownerOf(res), param(req, 'pid'), param(req, 'id'));
      const total = source.bytes.byteLength;
      const range = parseByteRange(req.headers.range, total);
      res.setHeader('Content-Type', source.mime);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${safeFileName(source.fileName)}"; filename*=UTF-8''${encodeURIComponent(source.fileName)}`,
      );
      res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
      if (range === 'invalid') {
        res.status(416).setHeader('Content-Range', `bytes */${total}`);
        return res.end();
      }
      if (range) {
        const length = range.end - range.start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${total}`);
        res.setHeader('Content-Length', String(length));
        return res.end(Buffer.from(source.bytes.subarray(range.start, range.end + 1)));
      }
      res.status(200);
      res.setHeader('Content-Length', String(total));
      return res.end(Buffer.from(source.bytes));
    } catch (error) {
      return sendError(res, error, 'Failed to stream the media file');
    }
  });

  router.post('/:id/transcript', uploadJson, async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (typeof body.fileBase64 !== 'string') {
        return res.status(400).json({ error: 'Choose an .srt or .vtt transcript file.' });
      }
      if (body.fileBase64.length > Math.ceil(DATASET_MAX_BYTES / 3) * 4 + 1024) {
        return res.status(413).json({ error: 'Transcript files can be at most 10 MB.', code: 'too-large' });
      }
      const bytes = decodeBase64(body.fileBase64);
      const fileName = typeof body.fileName === 'string' ? body.fileName : '';
      const version = await store.importTranscriptSidecar(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'id'),
        actorOf(res),
        { fileName, bytes },
      );
      const dataset = await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id'));
      const timed = version.table.rows.filter((r) => (r.startMs ?? '') !== '' && (r.endMs ?? '') !== '')
        .length;
      await record(req, res, {
        action: 'dataset.transcript-imported',
        objectKind: 'dataset',
        objectId: dataset.id,
        summary: `Imported transcript sidecar “${fileName}” as version ${version.versionNumber} of “${dataset.title}”`,
        metadata: {
          version: version.versionNumber,
          fileName,
          rows: version.rowCount,
          timedRows: timed,
          source: 'sidecar',
        },
      });
      return res.status(201).json(version);
    } catch (error) {
      return sendError(res, error, 'Failed to import the transcript sidecar');
    }
  });

  router.put('/:id/columns', express.json({ limit: '128kb' }), async (req, res) => {
    try {
      const updated = await store.updateColumns(ownerOf(res), param(req, 'pid'), param(req, 'id'), req.body);
      const mapped = updated.columns.filter((c) => c.variableNodeId !== null).length;
      await record(req, res, {
        action: 'dataset.mapping-updated',
        objectKind: 'dataset',
        objectId: updated.id,
        summary: `Updated variable mapping for “${updated.title}” (${mapped}/${updated.columns.length} columns mapped)`,
        metadata: { mappedColumns: mapped, totalColumns: updated.columns.length },
      });
      return res.json(updated);
    } catch (error) {
      return sendError(res, error, 'Failed to save the column mapping');
    }
  });

  router.get('/:id/versions/:version', async (req, res) => {
    try {
      const version = Number(param(req, 'version'));
      if (!Number.isInteger(version) || version < 1) {
        return res.status(404).json({ error: 'Dataset version not found' });
      }
      return res.json(await store.getVersion(ownerOf(res), param(req, 'pid'), param(req, 'id'), version));
    } catch (error) {
      return sendError(res, error, 'Failed to load the dataset version');
    }
  });

  router.post('/:id/versions', express.json({ limit: '256kb' }), async (req, res) => {
    try {
      const derived = await store.deriveVersion(
        ownerOf(res),
        param(req, 'pid'),
        param(req, 'id'),
        actorOf(res),
        req.body,
      );
      const dataset = await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id'));
      await record(req, res, {
        action: 'dataset.version-created',
        objectKind: 'dataset',
        objectId: derived.datasetId,
        summary: `Created dataset version ${derived.versionNumber} of “${dataset.title}”`,
        metadata: {
          version: derived.versionNumber,
          parentVersion: derived.parentVersionNumber,
          dataSha256: derived.dataSha256,
          rows: derived.rowCount,
          transformations: derived.transformationLog.length,
        },
      });
      return res.json(derived);
    } catch (error) {
      return sendError(res, error, 'Failed to create the working copy');
    }
  });

  router.post(
    '/:id/versions/:version/flags/:flagId/disposition',
    express.json({ limit: '64kb' }),
    async (req, res) => {
      try {
        const version = Number(param(req, 'version'));
        if (!Number.isInteger(version) || version < 1) {
          return res.status(404).json({ error: 'Dataset version not found' });
        }
        const flagId = param(req, 'flagId');
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(flagId)) {
          return res.status(404).json({ error: 'Quality flag not found' });
        }
        const result = await store.disposeFlag(
          ownerOf(res),
          param(req, 'pid'),
          param(req, 'id'),
          version,
          flagId,
          actorOf(res),
          req.body,
        );
        const dataset = await store.get(ownerOf(res), param(req, 'pid'), param(req, 'id'));
        await record(req, res, {
          action: 'dataset.flag-disposed',
          objectKind: 'dataset',
          objectId: dataset.id,
          summary: `${result.disposition === 'ignore' ? 'Ignored' : result.disposition === 'exclude' ? 'Excluded row for' : 'Transformed'} quality flag ${result.flag.code} in “${dataset.title}”`,
          metadata: {
            sourceVersion: version,
            disposition: result.disposition,
            flagId,
            code: result.flag.code,
            columnName: result.flag.columnName,
            rowIndex: result.flag.rowIndex,
            resolvedVersion: result.flag.resolvedVersionNumber,
          },
        });
        return res.json(result);
      } catch (error) {
        return sendError(res, error, 'Failed to record the flag disposition');
      }
    },
  );

  return router;
}
