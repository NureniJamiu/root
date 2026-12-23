/**
 * Root's API as an Express app, shared by the Node server (`server.ts`) and
 * the Cloudflare Worker (`src/worker.ts`). Each of those opens its own
 * database, blob storage and rate limiter and hands them in here.
 *
 *   - /api/auth/*                         Better Auth endpoints
 *   - /api/projects/*                     Projects and their canvases
 *   - /api/projects/:pid/documents/*      Research documents
 *   - /api/projects/:pid/assets/*         Images pasted into documents
 *   - /api/ai/*                           AI features, settings and usage
 *   - /api/billing/*                      Upgrading to Pro through Stripe
 *   - /api/health                         Liveness check for the host
 */
import express from 'express';
import cors from 'cors';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';

import { isGrantCapability, isMemberRole, isObjectKind, resolveAccess } from './access';
import type { Access, Capability, ObjectKind } from './access';
import type { Auth } from './auth';
import type { BlobStore } from './blob-store';
import { sqliteBlobStore, sqliteProjectBlobStore } from './blob-store';
import { createAuditStore, diffCanvas } from './audit-store';
import { createCommentStore, CommentError } from './comment-store';
import { createProjectLifecycle } from './project-lifecycle';
import { buildProjectExport, buildProjectZip, projectExportFileName } from './project-export';
import { createRetentionStore, retentionDays } from './retention';
import { anchoredDocumentTitles, resolveCommentTarget } from './comment-targets';
import { createDocumentStore, DocumentError } from './document-store';
import type { DocumentStore } from './document-store';
import { createDatasetRouter } from './dataset-api';
import { createDatasetStore } from './dataset-store';
import { createAnalysisRouter } from './analysis-api';
import { createAnalysisStore } from './analysis-store';
import { createQualitativeRouter } from './qualitative-api';
import { createQualitativeStore } from './qualitative-store';
import { createProtocolRouter } from './protocol-api';
import { createProtocolStore } from './protocol-store';
import { unavailableAnalysisRunner } from './analysis-methods';
import type { AnalysisRunner } from './analysis-methods';
import { createFormattingStore, FormattingError } from './formatting-store';
import { createSubmissionStore, SubmissionError } from './submission-store';
import {
  createLibraryRouter,
  createProjectInclusionsRouter,
  createProjectObservationsRouter,
} from './library-api';
import { createLibraryStore } from './library-store';
import type { LibraryStore } from './library-store';
import { createScholarlyRegistry, readRegistryEnv } from './scholarly-registry';
import { devMailboxEnabled, lastMailTo, projectInviteMail, sendMail } from './mailer';
import { createMembershipStore, MembershipError } from './membership-store';
import type { ObjectGrantInput } from './membership-store';
import { createProjectStore, ProjectError } from './project-store';
import type { ProjectStore } from './project-store';
import type { Sql } from './sql';
import { createRateLimiter, createSqlAiStore } from './ai/ai-store';
import type { RateLimiter } from './ai/ai-store';
import { deriveKeyFromSecret } from './ai/keys';
import { isPlan } from './ai/plans';
import { toPromptCanvas } from './ai/project-content';
import type { LoadedProject } from './ai/project-content';
import { readAiEnv } from './ai/providers';
import { createAiRouter } from './ai/routes';
import type { AiRouterOptions } from './ai/routes';
import { readResearchEnv, searchProvidersFor } from './ai/web-search';
import type { FetchLike } from './ai/web-search';
import { createSearchIndex } from './ai/search-index';
import { createSqlBillingStore } from './billing/billing-store';
import { createBillingRouter, readBillingEnv } from './billing/routes';
import { isReaderPdf, readPage, ReaderError } from './reader';
import { createStripeClient } from './billing/stripe';

export interface AppDeps {
  readonly sql: Sql;
  readonly auth: Auth;
  /** Where image bytes go; without it they stay in the database. */
  readonly blobs?: BlobStore;
  /** Limits AI requests per person. */
  readonly aiLimiter: RateLimiter;
  /** Settings: `process.env` on Node, the Worker's vars and secrets on Workers. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /**
   * Kick the ingestion runner promptly after an Entry_Point enqueues a job
   * (deferred from task 6.10). On Node this is a no-op — the `setInterval` loop
   * in `server.ts` claims the job on its next tick; on Workers it maps to
   * `ctx.waitUntil(runTick(...))`. Defaults to a no-op when omitted.
   */
  readonly scheduleTick?: () => void;
  /** Optional `fetch` override for the Scholarly_Registry (used by `E2E_MOCKS=1`). */
  readonly registryFetch?: FetchLike;
  /** Optional `buildModel` override for `/api/ai/*` (used by `E2E_MOCKS=1`). */
  readonly buildModel?: AiRouterOptions['buildModel'];
  /** Executes generated Python scripts on Node; Workers keep the unavailable runner. */
  readonly analysisRunner?: AnalysisRunner;
}

export interface ProjectLoaderStores {
  readonly projects: Pick<ProjectStore, 'get'>;
  readonly documents: Pick<DocumentStore, 'list' | 'get'>;
  readonly library: Pick<LibraryStore, 'graphView'>;
}

/**
 * Load a saved project for AI features (`ai.ask`, `ai.review`): its prompt
 * canvas, documents, and full `GraphView` with the user+project's
 * `LibraryGraphView` attached so the server gap check runs the same rules on
 * the same inputs as the client (M1 plan D7, Requirement 14.12).
 */
export async function loadProject(
  stores: ProjectLoaderStores,
  userId: string,
  projectId: string,
): Promise<LoadedProject | null> {
  const project = await stores.projects.get(userId, projectId);
  if (!project) return null;
  const [summaries, libraryView] = await Promise.all([
    stores.documents.list(userId, projectId),
    stores.library.graphView(userId, projectId),
  ]);
  const docs = await Promise.all(summaries.map((summary) => stores.documents.get(userId, projectId, summary.id)));
  return {
    title: project.title,
    canvas: toPromptCanvas(project.canvas),
    // The gap check's rules read the whole canvas plus the project's library state, as the cards do.
    graph: { ...project.canvas, library: libraryView },
    documents: docs.flatMap((doc) => (doc ? [{ id: doc.id, title: doc.title, content: doc.content }] : [])),
  };
}

export async function createApp({
  sql,
  auth,
  blobs,
  aiLimiter,
  env,
  scheduleTick,
  registryFetch,
  buildModel,
  analysisRunner,
}: AppDeps): Promise<express.Express> {
  const app = express();
  const isProduction = env.NODE_ENV === 'production';
  // Let Better Auth finish setting up now. On Workers the app is built during
  // one request, and set-up still running when that request ends never finishes.
  await auth.$context;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  app.use(
    cors({
      origin: env.VITE_APP_URL ?? 'http://localhost:5173',
      credentials: true,
    }),
  );

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Resolve the signed-in user, or null when there is no valid session.
  async function getUser(req: express.Request): Promise<{ id: string; email: string; name: string } | null> {
    try {
      const session = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
      });
      return session?.user ?? null;
    } catch (_err) {
      return null;
    }
  }

  async function getUserId(req: express.Request): Promise<string | null> {
    return (await getUser(req))?.id ?? null;
  }

  // Every project route requires a signed-in user; the id is stored on res.locals.
  async function requireUser(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): Promise<void> {
    const userId = await getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }
    res.locals.userId = userId;
    next();
  }

  app.use('/api/projects', requireUser);
  app.use('/api/account', requireUser);

  // Body parsers, sized per route: canvases carry inline images, documents do not.
  const canvasJson = express.json({ limit: '50mb' });
  const documentJson = express.json({ limit: '3mb' });
  const smallJson = express.json({ limit: '64kb' });
  const imageBody = express.raw({ type: 'image/*', limit: '5mb' });
  const pdfBody = express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '5mb' });

  const library = createLibraryStore(sql, blobs ?? sqliteBlobStore(sql));
  const formatting = createFormattingStore(sql, blobs ?? sqliteBlobStore(sql));
  const submissions = createSubmissionStore(sql);
  const projects = createProjectStore(sql, blobs, {
    // Deleting a project clears its Project_Inclusions in the same batch; the
    // Library_Entries themselves survive (the library is per user, shared).
    removalStatements: (userId, id) => library.inclusionRemovalStatements(userId, id),
  });
  const documents = createDocumentStore(sql, blobs);
  // Dataset sources and version tables always live in blob storage; on Node
  // that is the project-asset fallback, on Workers the R2 bucket.
  const datasets = createDatasetStore(sql, blobs ?? sqliteProjectBlobStore(sql));
  const analyses = createAnalysisStore(sql, datasets, {
    runner: analysisRunner ?? unavailableAnalysisRunner(),
  });
  const qualitative = createQualitativeStore(sql, datasets);
  const protocols = createProtocolStore(sql, { datasets });
  const comments = createCommentStore(sql);
  // History snapshots are blob-backed on Workers and stored in `project_asset`
  // on Node, so the drawer has versions to restore in both runtimes.
  const audit = createAuditStore(sql, blobs ?? sqliteProjectBlobStore(sql));
  const searchIndex = createSearchIndex(sql);
  const memberships = createMembershipStore(sql, {
    ...(env.VITE_APP_URL ? { appUrl: env.VITE_APP_URL } : {}),
  });
  const retention = createRetentionStore(sql, {
    ...(env.BETTER_AUTH_SECRET ? { secret: env.BETTER_AUTH_SECRET } : {}),
  });
  const lifecycle = createProjectLifecycle({
    sql,
    projects,
    documents,
    datasets,
    analyses,
    qualitative,
    protocols,
    searchIndex,
    comments,
    audit,
    memberships,
    retention,
    ...(blobs ? { blobs } : {}),
    retentionDays: retentionDays(env),
  });

  /* ------------------------------------------------------------------------ */
  /* Project access                                                           */
  /* ------------------------------------------------------------------------ */

  /**
   * Resolve the signed-in person's access to `:id`/`:pid`, refuse the request
   * when they have none, and put the owner id and actor on `res.locals`.
   *
   * Stores keep taking the content owner as their `userId`, so `userId` is set
   * to the owner here; per-person state uses `actorId`. The short-lived
   * `access` object answers capability questions for the current route.
   */
  /** One route parameter as a plain string; Express types them broadly once a shared middleware is in the chain. */
  function param(req: express.Request, name: string): string {
    const value = (req.params as Record<string, string | string[] | undefined>)[name];
    return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
  }

  /** A query-string value. `param` only sees path segments, never `?…`. */
  function query(req: express.Request, name: string): string {
    const value = (req.query as Record<string, unknown>)[name];
    if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
    return typeof value === 'string' ? value : '';
  }

  function requireProject(capability: Capability | ((req: express.Request) => Capability)): express.RequestHandler {
    return async (req, res, next): Promise<void> => {
      const projectId = param(req, 'pid') || param(req, 'id');
      const actorId = res.locals.userId as string;
      const access = await resolveAccess(sql, actorId, projectId);
      if (!access) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const required = typeof capability === 'function' ? capability(req) : capability;
      if (!access.can(required)) {
        res.status(403).json({
          error: required === 'comment' ? 'You cannot comment on this project.' : 'You cannot change this project.',
          code: 'forbidden',
        });
        return;
      }
      res.locals.access = access;
      res.locals.actorId = actorId;
      res.locals.ownerId = access.ownerId;
      res.locals.userId = access.ownerId;
      next();
    };
  }

  /** The access resolved for this request, when a route is behind `requireProject`. */
  function accessOf(res: express.Response): Access | null {
    return (res.locals.access as Access | undefined) ?? null;
  }

  /**
   * Check a capability against one specific object after `requireProject('view')`
   * has resolved access. Used for document-level edit/comment grants.
   */
  function requireTarget(capability: 'comment' | 'edit', kind: ObjectKind): express.RequestHandler {
    return (req, res, next): void => {
      const access = accessOf(res);
      const id = param(req, 'id');
      if (!access || !access.can(capability, { kind, id })) {
        res.status(403).json({ error: 'You cannot change this object.', code: 'forbidden' });
        return;
      }
      next();
    };
  }

  /** Write one audit event; history must never break the action it records. */
  async function recordAudit(
    projectId: string,
    actorId: string | null,
    actorKind: 'researcher' | 'editor' | 'viewer' | 'supervisor' | 'ai' | 'system',
    event: Parameters<typeof audit.record>[0]['event'],
  ): Promise<void> {
    try {
      await audit.record({ projectId, actorId, actorKind, event });
    } catch (error) {
      console.error('Failed to record a history event', error);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Project API Routes                                                       */
  /* ------------------------------------------------------------------------ */

  // Map a refused request to its HTTP response; anything else is a 500.
  function sendError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof ProjectError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  function sendMembershipError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof MembershipError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    return sendError(res, error, fallback);
  }

  /**
   * Validate object grants against the project's real objects before storing
   * them. A grant naming a document or node from another project is refused
   * rather than left as a dangling cross-project capability.
   */
  async function validateScopeGrants(
    ownerId: string,
    projectId: string,
    raw: readonly unknown[],
  ): Promise<{ readonly ok: true; readonly grants: ObjectGrantInput[] } | { readonly ok: false; readonly error: string }> {
    const grants: ObjectGrantInput[] = [];
    let canvas: Awaited<ReturnType<typeof projects.get>> | undefined;
    for (const item of raw) {
      const grant = item as Partial<ObjectGrantInput> | null;
      if (
        !grant ||
        !isObjectKind(grant.objectKind) ||
        typeof grant.objectId !== 'string' ||
        grant.objectId.trim() === '' ||
        !isGrantCapability(grant.capability)
      ) {
        return { ok: false, error: 'Choose a valid object and capability for each grant.' };
      }
      if (grant.capability === 'edit' && grant.objectKind !== 'document') {
        return { ok: false, error: 'Edit grants are available only for documents.' };
      }
      const objectId = grant.objectId;
      if (grant.objectKind === 'node') {
        if (canvas === undefined) canvas = await projects.get(ownerId, projectId);
        if (!canvas?.canvas.nodes.some((node) => node.id === objectId)) {
          return { ok: false, error: 'That object is not part of this project.' };
        }
      } else if (grant.objectKind === 'document') {
        if (!(await documents.get(ownerId, projectId, objectId))) {
          return { ok: false, error: 'That document is not part of this project.' };
        }
      } else {
        const inclusion = await library.getInclusion(ownerId, projectId, objectId);
        if (!inclusion || inclusion.status !== 'accepted') {
          return { ok: false, error: 'That source is not part of this project.' };
        }
      }
      grants.push({ objectKind: grant.objectKind, objectId, capability: grant.capability });
    }
    return { ok: true, grants };
  }

  /** The audit actor kind for a member's role. */
  function actorKindForRole(
    role: Access['role'],
  ): 'researcher' | 'editor' | 'viewer' | 'supervisor' {
    if (role === 'owner') return 'researcher';
    if (role === 'reviewer' || role === 'supervisor') return 'supervisor';
    return role;
  }

  /** Actor kind for an audit callback outside a route with `res.locals.access`. */
  async function auditActorKindFor(
    projectId: string,
    actorId: string,
  ): Promise<'researcher' | 'editor' | 'viewer' | 'supervisor'> {
    const access = await resolveAccess(sql, actorId, projectId);
    return access ? actorKindForRole(access.role) : 'researcher';
  }

  // 1. List every project the person can open: owned first, then shared.
  // `?trash=1` lists the owner's trashed projects instead, with their purge date.
  app.get('/api/projects', async (req, res) => {
    try {
      const actorId = res.locals.userId as string;
      if (req.query.trash === '1' || req.query.trash === 'true') {
        return res.json(await projects.listTrashed(actorId));
      }
      const owned = await projects.list(actorId, { autoCreate: false });
      const shared = await memberships.listSharedProjects(actorId);
      if (owned.length === 0 && shared.length === 0) {
        const created = await projects.create(actorId, { title: 'Interactive Graph' });
        const { canvas: _canvas, ...summary } = created;
        return res.json([{ ...summary, role: 'owner' }]);
      }
      return res.json([
        ...owned.map((project) => ({ ...project, role: 'owner' })),
        ...shared,
      ]);
    } catch (error) {
      return sendError(res, error, 'Failed to fetch projects');
    }
  });

  // 2. Get single project with full canvas document
  app.get('/api/projects/:id', requireProject('view'), async (req, res) => {
    try {
      const project = await projects.get(res.locals.userId, param(req, 'id'));
      if (!project) return res.status(404).json({ error: 'Project not found' });
      const access = accessOf(res)!;
      return res.json({ ...project, role: access.role, scopeKind: access.scopeKind, grants: access.grants });
    } catch (error) {
      return sendError(res, error, 'Failed to fetch project');
    }
  });

  // 3. Create a new project
  app.post('/api/projects', canvasJson, async (req, res) => {
    try {
      return res.status(201).json(await projects.create(res.locals.userId, req.body));
    } catch (error) {
      return sendError(res, error, 'Failed to create project');
    }
  });

  // 4. Update an existing project (title and/or canvas). Never creates one.
  app.put('/api/projects/:id', requireProject('edit'), canvasJson, async (req, res) => {
    try {
      const id = param(req, 'id');
      const ownerId = res.locals.userId as string;
      const before = await projects.get(ownerId, id);
      const updated = await projects.update(ownerId, id, req.body);
      if (!updated) return res.status(404).json({ error: 'Project not found' });

      // History is derived on the server from the two canvases, so it cannot be
      // forged by the client and dragging a card leaves no trace.
      if (before) {
        const after = await projects.get(ownerId, id);
        if (after) {
          const events = diffCanvas(before.canvas, after.canvas);
          if (events.length > 0) {
            await audit.snapshot(id, before.canvas, res.locals.actorId as string, 'Before this save');
            await audit.recordMany(
              id,
              res.locals.actorId as string,
              actorKindForRole(accessOf(res)!.role),
              events,
            );
          }
        }
      }
      return res.json({ success: true, ...updated });
    } catch (error) {
      return sendError(res, error, 'Failed to update project');
    }
  });

  // 4b. Owner-only history of the project and its bounded snapshots.
  app.get('/api/projects/:id/history', requireProject('manage'), async (req, res) => {
    try {
      const actorKind = query(req, 'actorKind');
      const parsedLimit = Number(query(req, 'limit'));
      const filters = {
        ...(actorKind === 'researcher' ||
        actorKind === 'editor' ||
        actorKind === 'viewer' ||
        actorKind === 'supervisor' ||
        actorKind === 'ai' ||
        actorKind === 'system'
          ? { actorKind: actorKind as 'researcher' | 'editor' | 'viewer' | 'supervisor' | 'ai' | 'system' }
          : {}),
        ...(query(req, 'action') ? { action: query(req, 'action') } : {}),
        ...(query(req, 'from') ? { from: query(req, 'from') } : {}),
        ...(query(req, 'to') ? { to: query(req, 'to') } : {}),
        ...(parsedLimit > 0 ? { limit: parsedLimit } : {}),
      };
      return res.json(await audit.list(param(req, 'id'), filters));
    } catch (error) {
      return sendError(res, error, 'Failed to fetch the project history');
    }
  });

  app.post('/api/projects/:id/history/:version/restore', requireProject('manage'), async (req, res) => {
    try {
      const id = param(req, 'id');
      const ownerId = res.locals.userId as string;
      const version = Number(param(req, 'version'));
      const snapshot = Number.isInteger(version) ? await audit.readSnapshot(id, version) : null;
      if (!snapshot) return res.status(404).json({ error: 'That version is no longer available.' });
      const current = await projects.get(ownerId, id);
      if (!current) return res.status(404).json({ error: 'Project not found' });
      await audit.snapshot(id, current.canvas, res.locals.actorId as string, 'Before restoring an earlier version');
      await projects.update(ownerId, id, { canvas: snapshot, title: snapshot.title });
      await audit.record({
        projectId: id,
        actorId: res.locals.actorId as string,
        actorKind: 'researcher',
        event: {
          action: 'project.restored',
          objectKind: 'project',
          objectId: id,
          summary: `Restored version ${version}`,
          metadata: { version },
        },
      });
      const restored = await projects.get(ownerId, id);
      return res.json({ success: true, project: restored });
    } catch (error) {
      return sendError(res, error, 'Failed to restore the project');
    }
  });

  // 4c. Export the whole project as JSON, or as a ZIP with Markdown and images.
  app.get('/api/projects/:id/export', requireProject('manage'), async (req, res) => {
    try {
      const id = param(req, 'id');
      const ownerId = res.locals.userId as string;
      const project = await projects.get(ownerId, id);
      if (!project) return res.status(404).json({ error: 'Project not found' });

      const [summaries, commentList, history, inclusionList, formattingProfiles] = await Promise.all([
        documents.list(ownerId, id),
        comments.list(id),
        audit.list(id, { limit: 500 }),
        library.listInclusions(ownerId, id),
        formatting.list(ownerId, id),
      ]);
      const documentDetails = (
        await Promise.all(summaries.map((summary) => documents.get(ownerId, id, summary.id)))
      ).filter((document): document is NonNullable<typeof document> => document !== null);
      const accepted = inclusionList.filter((inclusion) => inclusion.status === 'accepted');
      const entries = await library.getByIds(
        ownerId,
        accepted.map((inclusion) => inclusion.entryId),
      );
      const generatedAt = new Date().toISOString();
      const input = {
        project: {
          id: project.id,
          title: project.title,
          nodeCount: project.nodeCount,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          canvas: project.canvas,
        },
        documents: documentDetails,
        comments: commentList,
        events: history.events,
        snapshots: history.snapshots,
        inclusions: inclusionList,
        entries,
        formattingProfiles,
        generatedAt,
      };
      const exported = buildProjectExport(input);

      const includeOriginals = req.query.includeOriginals === '1' || req.query.includeOriginals === 'true';
      const zip = req.query.format === 'zip';
      await recordAudit(id, res.locals.actorId as string, 'researcher', {
        action: 'project.exported',
        objectKind: 'project',
        objectId: id,
        summary: zip ? 'Exported the project as a ZIP archive' : 'Exported the project as JSON',
        metadata: { format: zip ? 'zip' : 'json', includeOriginals },
      });

      if (!zip) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${projectExportFileName(project.title, 'json', new Date(generatedAt))}"`,
        );
        return res.json(exported);
      }

      const bytes = await buildProjectZip(exported, input, {
        includeOriginals,
        readOriginal: async (entryId) => {
          const original = await library.readOriginal(ownerId, entryId);
          return original ? { bytes: original.bytes, mime: original.mime } : null;
        },
      });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${projectExportFileName(project.title, 'zip', new Date(generatedAt))}"`,
      );
      return res.send(Buffer.from(bytes));
    } catch (error) {
      return sendError(res, error, 'Failed to export the project');
    }
  });

  // 5. Move a project to the trash; it can be restored until its purge date.
  app.delete('/api/projects/:id', requireProject('manage'), async (req, res) => {
    try {
      const id = param(req, 'id');
      if ((await projects.retentionInfo(res.locals.userId, id)) !== null) {
        return res.status(409).json({ error: 'That project is already in the trash.', code: 'already-trashed' });
      }
      const trashed = await lifecycle.trash(res.locals.actorId as string, id);
      if (!trashed) return res.status(404).json({ error: 'Project not found' });
      return res.json({ success: true, id, deletedAt: trashed.deletedAt, purgeAfter: trashed.purgeAfter });
    } catch (error) {
      return sendError(res, error, 'Failed to move the project to the trash');
    }
  });

  // 5b. Take a project back out of the trash.
  app.post('/api/projects/:id/restore', requireProject('manage'), async (req, res) => {
    try {
      const id = param(req, 'id');
      if (!(await lifecycle.restore(res.locals.actorId as string, id))) {
        return res.status(404).json({ error: 'That project is not in the trash.' });
      }
      return res.json({ success: true, id });
    } catch (error) {
      return sendError(res, error, 'Failed to restore the project');
    }
  });

  // 5c. Purge a trashed project now instead of waiting for its purge date.
  app.post('/api/projects/:id/purge', requireProject('manage'), async (req, res) => {
    try {
      const id = param(req, 'id');
      if ((await projects.retentionInfo(res.locals.userId, id)) === null) {
        return res.status(409).json({ error: 'Move the project to the trash before deleting it for good.' });
      }
      if (!(await lifecycle.purge(res.locals.actorId as string, id))) {
        return res.status(404).json({ error: 'Project not found' });
      }
      return res.json({ success: true, id });
    } catch (error) {
      return sendError(res, error, 'Failed to delete the project');
    }
  });

  // Expose the sweep to the runtimes that tick it (Node interval, Worker cron).
  app.locals.purgeExpiredProjects = () => lifecycle.purgeExpired();

  // 5d. Erase the signed-in person's account and everything they own. The
  // confirmation phrase is deliberate: this cannot be undone.
  app.delete('/api/account', smallJson, async (req, res) => {
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Not signed in' });
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (body.confirm !== 'erase my account') {
        return res.status(400).json({ error: 'Type “erase my account” to confirm.', code: 'confirm-required' });
      }
      await lifecycle.eraseAccount(user.id, user.email);
      return res.json({ success: true });
    } catch (error) {
      console.error('Account erasure failed', error);
      return res.status(500).json({ error: 'Failed to erase the account' });
    }
  });

  // 6. Members and invitations of a project.
  app.get('/api/projects/:id/members', requireProject('view'), async (req, res) => {
    try {
      const access = accessOf(res)!;
      const owner = await sql.first<{ id: string; name: string; email: string }>(
        'SELECT id, name, email FROM "user" WHERE id = ?',
        access.ownerId,
      );
      const members = await memberships.listMembers(param(req, 'id'));
      const invites = access.can('manage') ? await memberships.listInvites(param(req, 'id')) : [];
      const grants = access.can('manage') ? await memberships.listGrants(param(req, 'id')) : [];
      return res.json({
        owner: owner ? { userId: owner.id, name: owner.name, email: owner.email } : null,
        members,
        invites: invites.filter((invite) => !invite.acceptedAt && !invite.revokedAt),
        grants,
        role: access.role,
        scopeKind: access.scopeKind,
      });
    } catch (error) {
      return sendError(res, error, 'Failed to fetch members');
    }
  });

  // 7. Invite an editor, reviewer/commenter or viewer by email.
  app.post('/api/projects/:id/invites', requireProject('manage'), smallJson, async (req, res) => {
    try {
      const access = accessOf(res)!;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const email = typeof body.email === 'string' ? body.email : '';
      const rawRole = body.role === undefined ? 'supervisor' : body.role;
      if (!isMemberRole(rawRole)) {
        return res.status(400).json({ error: 'Choose the editor, reviewer or viewer role.', code: 'invalid' });
      }
      const role = rawRole;
      const scopeKind = body.scopeKind === 'objects' ? 'objects' : 'project';
      let scope: ObjectGrantInput[] = [];
      if (scopeKind === 'objects') {
        const rawScope = Array.isArray(body.scope) ? body.scope : [];
        const validated = await validateScopeGrants(access.ownerId, param(req, 'id'), rawScope);
        if (!validated.ok) return res.status(400).json({ error: validated.error, code: 'invalid' });
        if (validated.grants.length === 0) {
          return res
            .status(400)
            .json({ error: 'Choose at least one object for an object-scoped invitation.', code: 'invalid' });
        }
        scope = validated.grants;
      }

      const created = await memberships.createInvite({
        projectId: param(req, 'id'),
        email,
        role,
        scopeKind,
        ...(scopeKind === 'objects' ? { scope } : {}),
        invitedBy: res.locals.actorId as string,
      });

      const [project, inviter] = await Promise.all([
        sql.first<{ title: string }>('SELECT title FROM project WHERE id = ?', param(req, 'id')),
        sql.first<{ name: string }>('SELECT name FROM "user" WHERE id = ?', res.locals.actorId as string),
      ]);
      await sendMail(
        projectInviteMail(
          created.invite.email,
          inviter?.name ?? '',
          project?.title ?? 'a project',
          role,
          created.url,
        ),
      );
      await recordAudit(param(req, 'id'), res.locals.actorId as string, 'researcher', {
        action: 'member.invited',
        objectKind: 'member',
        objectId: created.invite.email,
        summary: `Invited ${created.invite.email} as ${role}`,
        metadata: {
          role,
          scopeKind,
          ...(scopeKind === 'objects' ? { grants: scope } : {}),
        },
      });

      return res.status(201).json({ invite: created.invite, url: created.url });
    } catch (error) {
      return sendMembershipError(res, error, 'Failed to send the invitation');
    }
  });

  // 8. Revoke a pending invitation.
  app.delete('/api/projects/:id/invites/:inviteId', requireProject('manage'), async (req, res) => {
    try {
      const removed = await memberships.revokeInvite(param(req, 'id'), param(req, 'inviteId'));
      if (!removed) return res.status(404).json({ error: 'Invitation not found' });
      await recordAudit(param(req, 'id'), res.locals.actorId as string, 'researcher', {
        action: 'member.invite-revoked',
        objectKind: 'invite',
        objectId: param(req, 'inviteId'),
        summary: 'Revoked an invitation',
      });
      return res.json({ success: true, id: param(req, 'inviteId') });
    } catch (error) {
      return sendError(res, error, 'Failed to revoke the invitation');
    }
  });

  // 8b. Change a member's role after they have joined.
  const changeMemberRole: express.RequestHandler = async (req, res): Promise<void> => {
    try {
      const access = accessOf(res)!;
      const userId = param(req, 'userId');
      if (userId === access.ownerId) {
        res.status(400).json({ error: 'The owner role cannot be changed.', code: 'invalid' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (!isMemberRole(body.role)) {
        res.status(400).json({ error: 'Choose the editor, reviewer or viewer role.', code: 'invalid' });
        return;
      }
      const updated = await memberships.updateMemberRole(param(req, 'id'), userId, body.role);
      if (!updated) {
        res.status(404).json({ error: 'Member not found' });
        return;
      }
      await recordAudit(param(req, 'id'), res.locals.actorId as string, 'researcher', {
        action: 'member.role-changed',
        objectKind: 'member',
        objectId: userId,
        summary: `Changed role from ${updated.previousRole} to ${updated.role}`,
        metadata: { from: updated.previousRole, to: updated.role },
      });
      res.json({ success: true, ...updated });
    } catch (error) {
      sendMembershipError(res, error, 'Failed to change the member role');
    }
  };
  for (const method of ['patch', 'put'] as const) {
    app[method]('/api/projects/:id/members/:userId', requireProject('manage'), smallJson, changeMemberRole);
    app[method]('/api/projects/:id/members/:userId/role', requireProject('manage'), smallJson, changeMemberRole);
  }

  // 9. Remove a member's access.
  app.delete('/api/projects/:id/members/:userId', requireProject('manage'), async (req, res) => {
    try {
      const access = accessOf(res)!;
      if (param(req, 'userId') === access.ownerId) {
        return res.status(400).json({ error: 'The owner cannot be removed.' });
      }
      const removed = await memberships.removeMember(param(req, 'id'), param(req, 'userId'));
      if (!removed) return res.status(404).json({ error: 'Member not found' });
      await recordAudit(param(req, 'id'), res.locals.actorId as string, 'researcher', {
        action: 'member.removed',
        objectKind: 'member',
        objectId: param(req, 'userId'),
        summary: 'Removed a person from the project',
      });
      return res.json({ success: true, userId: param(req, 'userId') });
    } catch (error) {
      return sendError(res, error, 'Failed to remove the member');
    }
  });

  // 10. Replace a member's object grants (per-document / object-scoped sharing).
  app.put('/api/projects/:id/members/:userId/grants', requireProject('manage'), smallJson, async (req, res) => {
    try {
      const access = accessOf(res)!;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawGrants = Array.isArray(body.grants) ? body.grants : [];
      const validated = await validateScopeGrants(access.ownerId, param(req, 'id'), rawGrants);
      if (!validated.ok) return res.status(400).json({ error: validated.error, code: 'invalid' });
      await memberships.replaceGrants({
        projectId: param(req, 'id'),
        userId: param(req, 'userId'),
        grants: validated.grants,
        grantedBy: res.locals.actorId as string,
      });
      await recordAudit(param(req, 'id'), res.locals.actorId as string, 'researcher', {
        action: 'member.grants-updated',
        objectKind: 'member',
        objectId: param(req, 'userId'),
        summary: 'Updated object sharing',
        metadata: { grants: validated.grants },
      });
      return res.json({ success: true });
    } catch (error) {
      return sendMembershipError(res, error, 'Failed to update the member grants');
    }
  });

  // 10b. Feedback on research objects.
  function commentTargetFrom(body: Record<string, unknown>): { kind: 'node' | 'document' | 'library-entry'; id: string } | null {
    const kind = body.objectKind;
    const id = body.objectId;
    if ((kind === 'node' || kind === 'document' || kind === 'library-entry') && typeof id === 'string' && id) {
      return { kind, id };
    }
    return null;
  }

  function sendCommentError(res: express.Response, error: unknown): express.Response {
    if (error instanceof CommentError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error('Comment request failed', error);
    return res.status(500).json({ error: 'Comment request failed' });
  }

  app.get('/api/projects/:pid/comments', requireProject('view'), async (req, res) => {
    try {
      const access = accessOf(res)!;
      const actorId = res.locals.actorId as string;
      const ownerId = access.ownerId;
      const objectKind = query(req, 'objectKind');
      const objectId = query(req, 'objectId');
      let filter: { kind: 'node' | 'document' | 'library-entry'; id: string } | undefined;
      if ((objectKind === 'node' || objectKind === 'document' || objectKind === 'library-entry') && objectId) {
        filter = { kind: objectKind, id: objectId };
      }
      const all = await comments.list(access.projectId, filter);
      const canSeeThread = (kind: ObjectKind, id: string): boolean =>
        access.role === 'owner' ||
        access.scopeKind === 'project' ||
        access.grants.some((grant) => grant.objectKind === kind && grant.objectId === id) ||
        access.can('comment', { kind, id });
      const visible = all.filter(
        (comment) => comment.authorId === actorId || canSeeThread(comment.objectKind, comment.objectId),
      );
      const counts = await comments.countOpen(access.projectId);
      const allowedCounts = counts.filter((count) => canSeeThread(count.objectKind, count.objectId));
      return res.json({
        comments: visible,
        counts: allowedCounts,
        anchors: await anchoredDocumentTitles(documents, ownerId, access.projectId),
      });
    } catch (error) {
      return sendCommentError(res, error);
    }
  });

  app.post('/api/projects/:pid/comments', requireProject('view'), smallJson, async (req, res) => {
    try {
      const access = accessOf(res)!;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const target = commentTargetFrom(body);
      if (!target) return res.status(400).json({ error: 'Choose an object to comment on.' });
      if (!access.can('comment', target)) {
        return res.status(403).json({ error: 'You can comment only on objects shared with you.' });
      }
      const resolved = await resolveCommentTarget(
        { projects, documents, library },
        access.ownerId,
        access.projectId,
        target,
        { includeUnaccepted: access.role === 'owner' },
      );
      if (!resolved) return res.status(404).json({ error: 'That object is no longer part of the project.' });
      const comment = await comments.create({
        projectId: access.projectId,
        object: target,
        authorId: res.locals.actorId as string,
        body: typeof body.body === 'string' ? body.body : '',
        fingerprint: resolved.fingerprint,
        snapshot: resolved.snapshot,
        parentId: typeof body.parentId === 'string' ? body.parentId : null,
        anchorStart: typeof body.anchorStart === 'number' ? body.anchorStart : null,
        anchorEnd: typeof body.anchorEnd === 'number' ? body.anchorEnd : null,
        anchorQuote: typeof body.anchorQuote === 'string' ? body.anchorQuote : null,
        suggestion: typeof body.suggestion === 'string' ? body.suggestion : null,
      });
      await recordAudit(access.projectId, res.locals.actorId as string, actorKindForRole(access.role), {
        action: 'comment.created',
        objectKind: target.kind,
        objectId: target.id,
        summary: `Commented on “${resolved.snapshot.title}”`,
      });
      return res.status(201).json(comment);
    } catch (error) {
      return sendCommentError(res, error);
    }
  });

  app.patch('/api/projects/:pid/comments/:commentId', requireProject('view'), smallJson, async (req, res) => {
    try {
      const access = accessOf(res)!;
      const comment = await comments.get(access.projectId, param(req, 'commentId'));
      if (!comment || comment.deletedAt !== null) return res.status(404).json({ error: 'Comment not found' });
      const actorId = res.locals.actorId as string;
      if (access.role !== 'owner' && comment.authorId !== actorId) {
        return res.status(403).json({ error: 'Only the author or the project owner can resolve a comment.' });
      }
      if (
        access.role !== 'owner' &&
        !access.can('comment', { kind: comment.objectKind, id: comment.objectId })
      ) {
        return res.status(403).json({ error: 'You can comment only on objects shared with you.' });
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const status = body.status === 'resolved' ? true : body.status === 'open' ? false : null;
      if (status === null) return res.status(400).json({ error: 'status must be open or resolved' });
      const updated = await comments.setStatus(access.projectId, comment.id, status, actorId);
      await recordAudit(access.projectId, actorId, actorKindForRole(access.role), {
        action: status ? 'comment.resolved' : 'comment.reopened',
        objectKind: comment.objectKind,
        objectId: comment.objectId,
        summary: status ? 'Resolved a comment' : 'Reopened a comment',
      });
      return res.json(updated);
    } catch (error) {
      return sendCommentError(res, error);
    }
  });

  app.delete('/api/projects/:pid/comments/:commentId', requireProject('view'), async (req, res) => {
    try {
      const access = accessOf(res)!;
      const comment = await comments.get(access.projectId, param(req, 'commentId'));
      if (!comment) return res.status(404).json({ error: 'Comment not found' });
      const actorId = res.locals.actorId as string;
      if (access.role !== 'owner' && comment.authorId !== actorId) {
        return res.status(403).json({ error: 'Only the author or the project owner can delete a comment.' });
      }
      if (
        access.role !== 'owner' &&
        !access.can('comment', { kind: comment.objectKind, id: comment.objectId })
      ) {
        return res.status(403).json({ error: 'You can comment only on objects shared with you.' });
      }
      if (comment.deletedAt !== null) return res.json({ success: true, comment });
      const updated = await comments.remove(access.projectId, comment.id, actorId);
      if (!updated) return res.status(404).json({ error: 'Comment not found' });
      const author = comment.authorName || comment.authorEmail || 'a member';
      const clean = comment.body.replace(/\s+/g, ' ').trim();
      const excerpt = clean.length > 80 ? `${clean.slice(0, 77)}…` : clean;
      await recordAudit(access.projectId, actorId, actorKindForRole(access.role), {
        action: 'comment.deleted',
        objectKind: comment.objectKind,
        objectId: comment.objectId,
        summary: `Deleted a comment by ${author}: “${excerpt}”`,
        metadata: {
          commentId: comment.id,
          commentAuthorId: comment.authorId,
          commentAuthorName: comment.authorName,
          excerpt,
          deletedByOwner: access.role === 'owner' && comment.authorId !== actorId,
        },
      });
      return res.json({ success: true, comment: updated });
    } catch (error) {
      return sendCommentError(res, error);
    }
  });

  app.use('/api/invites', requireUser);

  // 11. Preview an invitation for the signed-in account.
  app.get('/api/invites/:token', async (req, res) => {
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Not signed in' });
      const preview = await memberships.previewInvite(param(req, 'token'), user);
      if (!preview) return res.status(404).json({ error: 'Invitation not found' });
      return res.json(preview);
    } catch (error) {
      return sendError(res, error, 'Failed to read the invitation');
    }
  });

  // 12. Accept an invitation as the signed-in account.
  app.post('/api/invites/:token/accept', async (req, res) => {
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Not signed in' });
      const result = await memberships.acceptInvite(param(req, 'token'), user);
      if (!result.ok) {
        const message =
          result.reason === 'email-mismatch'
            ? 'This invitation was sent to a different email address.'
            : result.reason === 'expired'
              ? 'This invitation has expired. Ask for a new one.'
              : result.reason === 'revoked'
                ? 'This invitation was revoked.'
                : 'This invitation is no longer valid.';
        return res.status(400).json({ error: message, code: result.reason });
      }
      await recordAudit(result.projectId, user.id, result.role === 'editor' ? 'editor' : result.role === 'viewer' ? 'viewer' : 'supervisor', {
        action: 'member.joined',
        objectKind: 'member',
        objectId: user.id,
        summary: `Joined the project as ${result.role}`,
        metadata: { role: result.role },
      });
      return res.json({ success: true, projectId: result.projectId, role: result.role });
    } catch (error) {
      return sendError(res, error, 'Failed to accept the invitation');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Document API Routes                                                      */
  /* ------------------------------------------------------------------------ */

  function sendDocumentError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof DocumentError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.current ? { current: error.current } : {}),
      });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  app.get('/api/projects/:pid/documents', requireProject('view'), async (req, res) => {
    try {
      return res.json(await documents.list(res.locals.userId, param(req, 'pid')));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch documents');
    }
  });

  app.post('/api/projects/:pid/documents', requireProject('edit'), documentJson, async (req, res) => {
    try {
      const document = await documents.create(res.locals.userId, param(req, 'pid'), req.body, {
        actorId: res.locals.actorId as string,
      });
      await recordAudit(param(req, 'pid'), res.locals.actorId as string, actorKindForRole(accessOf(res)!.role), {
        action: 'document.created',
        objectKind: 'document',
        objectId: document.id,
        summary: `Started document “${document.title || 'Untitled document'}”`,
      });
      return res.status(201).json(document);
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to create document');
    }
  });

  app.get('/api/projects/:pid/documents/:id', requireProject('view'), async (req, res) => {
    try {
      const doc = await documents.get(res.locals.userId, param(req, 'pid'), param(req, 'id'));
      if (!doc) return res.status(404).json({ error: 'Document not found' });
      return res.json(doc);
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch document');
    }
  });

  app.put(
    '/api/projects/:pid/documents/:id',
    requireProject('view'),
    requireTarget('edit', 'document'),
    documentJson,
    async (req, res) => {
    try {
      const document = await documents.update(res.locals.userId, param(req, 'pid'), param(req, 'id'), req.body, {
        actorId: res.locals.actorId as string,
      });
      await recordAudit(param(req, 'pid'), res.locals.actorId as string, actorKindForRole(accessOf(res)!.role), {
        action: 'document.edited',
        objectKind: 'document',
        objectId: document.id,
        summary: `Edited document “${document.title || 'Untitled document'}”`,
        coalesceMs: 10 * 60 * 1000,
      });
      return res.json(document);
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to save document');
    }
  },
  );

  app.delete(
    '/api/projects/:pid/documents/:id',
    requireProject('view'),
    requireTarget('edit', 'document'),
    async (req, res) => {
    try {
      const removed = await documents.remove(res.locals.userId, param(req, 'pid'), param(req, 'id'));
      if (!removed) return res.status(404).json({ error: 'Document not found' });
      await recordAudit(param(req, 'pid'), res.locals.actorId as string, actorKindForRole(accessOf(res)!.role), {
        action: 'document.removed',
        objectKind: 'document',
        objectId: param(req, 'id'),
        summary: 'Deleted a document',
      });
      return res.json({ success: true, id: param(req, 'id') });
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to delete document');
    }
  },
  );

  app.get('/api/projects/:pid/documents/:id/versions', requireProject('view'), async (req, res) => {
    try {
      return res.json(await documents.listVersions(res.locals.userId, param(req, 'pid'), param(req, 'id')));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to list document versions');
    }
  });

  app.get('/api/projects/:pid/documents/:id/versions/diff', requireProject('view'), async (req, res) => {
    try {
      const from = Number(query(req, 'from'));
      const to = Number(query(req, 'to'));
      if (!Number.isInteger(from) || from < 1 || !Number.isInteger(to) || to < 1) {
        return res.status(400).json({ error: 'from and to must be version numbers' });
      }
      return res.json(await documents.diffVersions(res.locals.userId, param(req, 'pid'), param(req, 'id'), from, to));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to diff document versions');
    }
  });

  app.get('/api/projects/:pid/documents/:id/versions/:version', requireProject('view'), async (req, res) => {
    try {
      const version = Number(param(req, 'version'));
      if (!Number.isInteger(version) || version < 1) {
        return res.status(400).json({ error: 'version must be a positive number' });
      }
      const detail = await documents.getVersion(res.locals.userId, param(req, 'pid'), param(req, 'id'), version);
      if (!detail) return res.status(404).json({ error: 'Document version not found' });
      return res.json(detail);
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to load document version');
    }
  });

  app.post(
    '/api/projects/:pid/documents/:id/versions/:version/restore',
    requireProject('view'),
    requireTarget('edit', 'document'),
    smallJson,
    async (req, res) => {
      try {
        const version = Number(param(req, 'version'));
        if (!Number.isInteger(version) || version < 1) {
          return res.status(400).json({ error: 'version must be a positive number' });
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const baseRevision = typeof body.baseRevision === 'number' ? body.baseRevision : undefined;
        const detail = await documents.restoreVersion(
          res.locals.userId,
          param(req, 'pid'),
          param(req, 'id'),
          version,
          baseRevision !== undefined ? { baseRevision } : {},
          { actorId: res.locals.actorId as string },
        );
        await recordAudit(param(req, 'pid'), res.locals.actorId as string, actorKindForRole(accessOf(res)!.role), {
          action: 'document.restored',
          objectKind: 'document',
          objectId: param(req, 'id'),
          summary: `Restored document “${detail.title || 'Untitled document'}” from version ${version}`,
          metadata: { restoredFromVersion: version, revision: detail.revision },
        });
        return res.json(detail);
      } catch (error) {
        return sendDocumentError(res, error, 'Failed to restore document version');
      }
    },
  );

  app.get('/api/projects/:pid/backlinks', requireProject('view'), async (req, res) => {
    try {
      return res.json(await documents.backlinks(res.locals.userId, param(req, 'pid')));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch backlinks');
    }
  });

  app.get('/api/projects/:pid/document-regions', requireProject('view'), async (req, res) => {
    try {
      return res.json(await documents.projectRegions(res.locals.userId, param(req, 'pid')));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch document regions');
    }
  });

  function sendFormattingError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof FormattingError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  app.get('/api/projects/:pid/formatting-profiles', requireProject('view'), async (req, res) => {
    try {
      return res.json(await formatting.list(res.locals.userId, param(req, 'pid')));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to fetch formatting profiles');
    }
  });

  app.post('/api/projects/:pid/formatting-profiles', requireProject('edit'), documentJson, async (req, res) => {
    try {
      return res.status(201).json(await formatting.create(res.locals.userId, param(req, 'pid'), req.body));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to create formatting profile');
    }
  });

  app.post('/api/projects/:pid/formatting-profiles/upload', requireProject('edit'), pdfBody, async (req, res) => {
    try {
      const bytes = req.body instanceof Uint8Array ? req.body : new Uint8Array(0);
      const name = typeof req.query.name === 'string' && req.query.name.trim() ? req.query.name.trim() : 'guidelines.pdf';
      return res.status(201).json(await formatting.extractFromPdf(res.locals.userId, param(req, 'pid'), name, bytes));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to extract guidelines PDF');
    }
  });

  app.put('/api/projects/:pid/formatting-profiles/:id', requireProject('edit'), documentJson, async (req, res) => {
    try {
      return res.json(await formatting.update(res.locals.userId, param(req, 'pid'), param(req, 'id'), req.body));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to update formatting profile');
    }
  });

  app.delete('/api/projects/:pid/formatting-profiles/:id', requireProject('edit'), async (req, res) => {
    try {
      const removed = await formatting.remove(res.locals.userId, param(req, 'pid'), param(req, 'id'));
      if (!removed) return res.status(404).json({ error: 'Formatting profile not found' });
      return res.json({ success: true, id: param(req, 'id') });
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to delete formatting profile');
    }
  });

  function sendSubmissionError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof SubmissionError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  app.get('/api/projects/:pid/documents/:id/submissions', requireProject('view'), async (req, res) => {
    try {
      return res.json(
        await submissions.list(res.locals.userId, param(req, 'pid'), param(req, 'id')),
      );
    } catch (error) {
      return sendSubmissionError(res, error, 'Failed to list submission packages');
    }
  });

  app.post('/api/projects/:pid/documents/:id/submissions', requireProject('edit'), documentJson, async (req, res) => {
    try {
      const record = await submissions.create(
        res.locals.userId,
        param(req, 'pid'),
        param(req, 'id'),
        req.body,
      );
      await recordAudit(param(req, 'pid'), res.locals.actorId as string, 'researcher', {
        action: 'submission.created',
        objectKind: 'document',
        objectId: param(req, 'id'),
        summary: `Prepared submission package v${record.version} for ${record.venue}`,
      });
      return res.status(201).json(record);
    } catch (error) {
      return sendSubmissionError(res, error, 'Failed to record submission package');
    }
  });

  app.get('/api/projects/:pid/documents/:id/submissions/:submissionId', requireProject('view'), async (req, res) => {
    try {
      const record = await submissions.get(
        res.locals.userId,
        param(req, 'pid'),
        param(req, 'id'),
        param(req, 'submissionId'),
      );
      if (!record) return res.status(404).json({ error: 'Submission package not found' });
      return res.json(record);
    } catch (error) {
      return sendSubmissionError(res, error, 'Failed to load submission package');
    }
  });

  app.post('/api/projects/:pid/assets', requireProject('edit'), imageBody, async (req, res) => {
    try {
      const bytes = req.body instanceof Uint8Array ? req.body : new Uint8Array(0);
      const mime = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
      return res.status(201).json(await documents.putAsset(res.locals.userId, param(req, 'pid'), mime, bytes));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to upload image');
    }
  });

  app.get('/api/projects/:pid/assets/:id', requireProject('view'), async (req, res) => {
    try {
      const asset = await documents.getAsset(res.locals.userId, param(req, 'pid'), param(req, 'id'));
      if (!asset) return res.status(404).json({ error: 'Image not found' });
      res.setHeader('Content-Type', asset.mime);
      // Asset ids are never reused, so the bytes behind a URL never change.
      res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      return res.send(Buffer.from(asset.bytes.buffer, asset.bytes.byteOffset, asset.bytes.byteLength));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch image');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* AI API Routes                                                            */
  /* ------------------------------------------------------------------------ */

  // Everyone is on Pro in development so every feature can be tried; Free in production.
  const aiDefaultPlan = isPlan(env.AI_DEFAULT_PLAN) ? env.AI_DEFAULT_PLAN : isProduction ? 'free' : 'pro';
  const aiStore = createSqlAiStore(sql);
  const registry = createScholarlyRegistry(readRegistryEnv(env), registryFetch);
  app.use(
    '/api/ai',
    requireUser,
    createAiRouter({
      store: aiStore,
      env: readAiEnv(env),
      cryptoKey: await deriveKeyFromSecret(
        env.AI_KEY_SECRET || env.BETTER_AUTH_SECRET || 'root-development-only-secret',
      ),
      defaultPlan: aiDefaultPlan,
      limiter: aiLimiter,
      ...(buildModel ? { buildModel } : {}),
      index: searchIndex,
      // Research this question: Wikipedia and OpenAlex (free), plus the web with a Tavily key.
      research: searchProvidersFor(readResearchEnv(env)),
      // Ask and the gap check read the saved project: canvas, documents and library state, never images.
      loadProject: (userId, projectId) => loadProject({ projects, documents, library }, userId, projectId),
      // Evidence Library store and Scholarly_Registry for `ai.extract`, `ai.discover` and `ai.observe`.
      library,
      registry,
      qualitative,
      datasets,
    }),
  );

  /* ------------------------------------------------------------------------ */
  /* Evidence Library API Routes                                              */
  /* ------------------------------------------------------------------------ */

  // The one Library_Store built above (for the project-deletion cascade) is
  // shared with the routers so the request path and the ingestion runner use
  // the same store. `requireUser` in front puts the owner on res.locals.userId.
  const libraryRouterOpts = {
    store: library,
    ai: aiStore,
    defaultPlan: aiDefaultPlan,
    index: searchIndex,
    registry,
    ownsProject: (userId: string, projectId: string) => projects.owns(userId, projectId),
    // Entry_Point routes (task 8.3) kick the runner so a job starts promptly;
    // on Node the interval loop would pick it up anyway.
    ...(scheduleTick ? { scheduleTick } : {}),
    // Resolve inclusion project titles for the entry-detail route.
    projectTitles: async (userId: string, projectIds: readonly string[]) => {
      if (projectIds.length === 0) return {};
      const summaries = await projects.list(userId);
      const wanted = new Set(projectIds);
      const titles: Record<string, string | null> = {};
      for (const summary of summaries) if (wanted.has(summary.id)) titles[summary.id] = summary.title;
      return titles;
    },
  };
  app.use('/api/library', requireUser, createLibraryRouter(libraryRouterOpts));
  // `/api/projects` is already behind `requireUser` above.
  app.use(
    '/api/projects/:pid/inclusions',
    requireProject((req) => (req.method === 'GET' ? 'view' : 'edit')),
  );
  app.use('/api/projects/:pid/inclusions', createProjectInclusionsRouter(libraryRouterOpts));
  app.use('/api/projects/:pid/observations', requireProject('view'));
  app.use('/api/projects/:pid/observations', createProjectObservationsRouter(libraryRouterOpts));

  /* ------------------------------------------------------------------------ */
  /* Data Workspace API Routes                                                */
  /* ------------------------------------------------------------------------ */

  app.use(
    '/api/projects/:pid/datasets',
    requireProject((req) => (req.method === 'GET' ? 'view' : 'edit')),
  );
  app.use(
    '/api/projects/:pid/datasets',
    createDatasetRouter({
      store: datasets,
      audit: async (projectId, actorId, event) =>
        recordAudit(projectId, actorId, await auditActorKindFor(projectId, actorId), {
          action: event.action,
          objectKind: event.objectKind,
          objectId: event.objectId,
          summary: event.summary,
          ...(event.metadata ? { metadata: event.metadata } : {}),
        }),
    }),
  );

  /* ------------------------------------------------------------------------ */
  /* Analysis API Routes                                                      */
  /* ------------------------------------------------------------------------ */

  app.use(
    '/api/projects/:pid/analyses',
    requireProject((req) => (req.method === 'GET' ? 'view' : 'edit')),
  );
  app.use(
    '/api/projects/:pid/analyses',
    createAnalysisRouter({
      store: analyses,
      audit: async (projectId, actorId, event) =>
        recordAudit(projectId, actorId, await auditActorKindFor(projectId, actorId), {
          action: event.action,
          objectKind: event.objectKind,
          objectId: event.objectId,
          summary: event.summary,
          ...(event.metadata ? { metadata: event.metadata } : {}),
        }),
    }),
  );

  /* ------------------------------------------------------------------------ */
  /* Qualitative Coding API Routes                                            */
  /* ------------------------------------------------------------------------ */

  app.use(
    '/api/projects/:pid/qualitative',
    requireProject((req) => (req.method === 'GET' ? 'view' : 'edit')),
  );
  app.use(
    '/api/projects/:pid/qualitative',
    createQualitativeRouter({
      store: qualitative,
      audit: async (projectId, actorId, event) =>
        recordAudit(projectId, actorId, await auditActorKindFor(projectId, actorId), {
          action: event.action,
          objectKind: event.objectKind,
          objectId: event.objectId,
          summary: event.summary,
          ...(event.metadata ? { metadata: event.metadata } : {}),
        }),
    }),
  );

  /* ------------------------------------------------------------------------ */
  /* Experimental Protocol Logs API Routes                                    */
  /* ------------------------------------------------------------------------ */

  app.use(
    '/api/projects/:pid/protocols',
    requireProject((req) => (req.method === 'GET' ? 'view' : 'edit')),
  );
  app.use(
    '/api/projects/:pid/protocols',
    createProtocolRouter({
      store: protocols,
      audit: async (projectId, actorId, event) =>
        recordAudit(projectId, actorId, await auditActorKindFor(projectId, actorId), {
          action: event.action,
          objectKind: event.objectKind,
          objectId: event.objectId,
          summary: event.summary,
          ...(event.metadata ? { metadata: event.metadata } : {}),
        }),
    }),
  );

  /* ------------------------------------------------------------------------ */
  /* Source reader                                                            */
  /* ------------------------------------------------------------------------ */

  // Fetches a public page for a signed-in person and returns its text and
  // citation details (see `reader.ts`). Limited per person on each instance.
  const readerLimiter = createRateLimiter(30, 60_000);
  app.post('/api/reader', requireUser, express.json({ limit: '8kb' }), async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    if (!url) return res.status(400).json({ error: 'Give the address of a web page.' });
    if (!(await readerLimiter.take(String(res.locals.userId)))) {
      return res.status(429).json({ error: 'Too many pages at once. Wait a minute and try again.' });
    }
    try {
      const read = await readPage(url);
      if (isReaderPdf(read)) {
        // The browser reads the PDF itself; say where it finally came from.
        res.setHeader('content-type', 'application/pdf');
        res.setHeader('x-reader-url', encodeURI(read.url));
        res.setHeader('content-security-policy', "default-src 'none'; sandbox");
        return res.send(Buffer.from(read.bytes));
      }
      return res.json(read);
    } catch (error) {
      if (error instanceof ReaderError) return res.status(error.status).json({ error: error.message });
      console.error('reader failed', error);
      return res.status(500).json({ error: 'The page could not be read.' });
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Billing (Stripe)                                                         */
  /* ------------------------------------------------------------------------ */

  // Off until STRIPE_SECRET_KEY and STRIPE_PRICE_PRO are set; a test key (sk_test_…) never charges anyone.
  const billingEnv = readBillingEnv(env);
  app.use(
    '/api/billing',
    createBillingRouter({
      stripe: billingEnv.secretKey ? createStripeClient(billingEnv.secretKey) : null,
      env: billingEnv,
      store: createSqlBillingStore(sql),
      ai: aiStore,
      defaultPlan: aiDefaultPlan,
      currentUser: getUser,
      appUrl: (req) => env.VITE_APP_URL ?? `${req.protocol}://${req.get('host')}`,
    }),
  );

  /* ------------------------------------------------------------------------ */
  /* Development mailbox (e2e tests follow password reset links through it)   */
  /* ------------------------------------------------------------------------ */

  if (devMailboxEnabled()) {
    app.get('/api/dev/mailbox', (req, res) => {
      const mail = lastMailTo(String(req.query.to ?? ''));
      if (!mail) return res.status(404).json({ error: 'No mail for that address' });
      return res.json(mail);
    });
  }

  // Better Auth handles all /api/auth/* requests.
  // toNodeHandler converts the fetch-based handler to an Express-compatible one.
  app.all('/api/auth/*splat', toNodeHandler(auth));

  // Unknown API paths are a 404, never the app's HTML.
  app.all('/api/{*splat}', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  return app;
}
