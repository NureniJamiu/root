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

import type { Auth } from './auth';
import type { BlobStore } from './blob-store';
import { sqliteBlobStore } from './blob-store';
import { createDocumentStore, DocumentError } from './document-store';
import type { DocumentStore } from './document-store';
import { createFormattingStore, FormattingError } from './formatting-store';
import {
  createLibraryRouter,
  createProjectInclusionsRouter,
  createProjectObservationsRouter,
} from './library-api';
import { createLibraryStore } from './library-store';
import type { LibraryStore } from './library-store';
import { createScholarlyRegistry, readRegistryEnv } from './scholarly-registry';
import { devMailboxEnabled, lastMailTo } from './mailer';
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

  // Body parsers, sized per route: canvases carry inline images, documents do not.
  const canvasJson = express.json({ limit: '50mb' });
  const documentJson = express.json({ limit: '3mb' });
  const imageBody = express.raw({ type: 'image/*', limit: '5mb' });
  const pdfBody = express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '5mb' });

  const library = createLibraryStore(sql, blobs ?? sqliteBlobStore(sql));
  const formatting = createFormattingStore(sql, blobs ?? sqliteBlobStore(sql));
  const projects = createProjectStore(sql, blobs, {
    // Deleting a project clears its Project_Inclusions in the same batch; the
    // Library_Entries themselves survive (the library is per user, shared).
    removalStatements: (userId, id) => library.inclusionRemovalStatements(userId, id),
  });
  const documents = createDocumentStore(sql, blobs);
  const searchIndex = createSearchIndex(sql);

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

  // 1. List all projects for current user (summaries only, excluding heavy canvas payloads)
  app.get('/api/projects', async (_req, res) => {
    try {
      return res.json(await projects.list(res.locals.userId));
    } catch (error) {
      return sendError(res, error, 'Failed to fetch projects');
    }
  });

  // 2. Get single project with full canvas document
  app.get('/api/projects/:id', async (req, res) => {
    try {
      const project = await projects.get(res.locals.userId, req.params.id);
      if (!project) return res.status(404).json({ error: 'Project not found' });
      return res.json(project);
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
  app.put('/api/projects/:id', canvasJson, async (req, res) => {
    try {
      const updated = await projects.update(res.locals.userId, req.params.id, req.body);
      if (!updated) return res.status(404).json({ error: 'Project not found' });
      return res.json({ success: true, ...updated });
    } catch (error) {
      return sendError(res, error, 'Failed to update project');
    }
  });

  // 5. Delete project, with its documents, their images and its search index
  app.delete('/api/projects/:id', async (req, res) => {
    try {
      const { userId } = res.locals;
      const id = req.params.id;
      if (!(await projects.owns(userId, id))) return res.status(404).json({ error: 'Project not found' });
      await sql.batch([
        ...documents.removeProjectStatements(id),
        ...searchIndex.removeProjectStatements(id),
        ...projects.removeStatements(userId, id),
      ]);
      await documents.removeProjectBlobs(id);
      return res.json({ success: true, id });
    } catch (error) {
      return sendError(res, error, 'Failed to delete project');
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

  app.get('/api/projects/:pid/documents', async (req, res) => {
    try {
      return res.json(await documents.list(res.locals.userId, req.params.pid));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch documents');
    }
  });

  app.post('/api/projects/:pid/documents', documentJson, async (req, res) => {
    try {
      return res.status(201).json(await documents.create(res.locals.userId, req.params.pid, req.body));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to create document');
    }
  });

  app.get('/api/projects/:pid/documents/:id', async (req, res) => {
    try {
      const doc = await documents.get(res.locals.userId, req.params.pid, req.params.id);
      if (!doc) return res.status(404).json({ error: 'Document not found' });
      return res.json(doc);
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch document');
    }
  });

  app.put('/api/projects/:pid/documents/:id', documentJson, async (req, res) => {
    try {
      return res.json(await documents.update(res.locals.userId, req.params.pid, req.params.id, req.body));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to save document');
    }
  });

  app.delete('/api/projects/:pid/documents/:id', async (req, res) => {
    try {
      const removed = await documents.remove(res.locals.userId, req.params.pid, req.params.id);
      if (!removed) return res.status(404).json({ error: 'Document not found' });
      return res.json({ success: true, id: req.params.id });
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to delete document');
    }
  });

  app.get('/api/projects/:pid/backlinks', async (req, res) => {
    try {
      return res.json(await documents.backlinks(res.locals.userId, req.params.pid));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to fetch backlinks');
    }
  });

  app.get('/api/projects/:pid/document-regions', async (req, res) => {
    try {
      return res.json(await documents.projectRegions(res.locals.userId, req.params.pid));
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

  app.get('/api/projects/:pid/formatting-profiles', async (req, res) => {
    try {
      return res.json(await formatting.list(res.locals.userId, req.params.pid));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to fetch formatting profiles');
    }
  });

  app.post('/api/projects/:pid/formatting-profiles', documentJson, async (req, res) => {
    try {
      return res.status(201).json(await formatting.create(res.locals.userId, req.params.pid, req.body));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to create formatting profile');
    }
  });

  app.post('/api/projects/:pid/formatting-profiles/upload', pdfBody, async (req, res) => {
    try {
      const bytes = req.body instanceof Uint8Array ? req.body : new Uint8Array(0);
      const name = typeof req.query.name === 'string' && req.query.name.trim() ? req.query.name.trim() : 'guidelines.pdf';
      return res.status(201).json(await formatting.extractFromPdf(res.locals.userId, req.params.pid, name, bytes));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to extract guidelines PDF');
    }
  });

  app.put('/api/projects/:pid/formatting-profiles/:id', documentJson, async (req, res) => {
    try {
      return res.json(await formatting.update(res.locals.userId, req.params.pid, req.params.id, req.body));
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to update formatting profile');
    }
  });

  app.delete('/api/projects/:pid/formatting-profiles/:id', async (req, res) => {
    try {
      const removed = await formatting.remove(res.locals.userId, req.params.pid, req.params.id);
      if (!removed) return res.status(404).json({ error: 'Formatting profile not found' });
      return res.json({ success: true, id: req.params.id });
    } catch (error) {
      return sendFormattingError(res, error, 'Failed to delete formatting profile');
    }
  });

  app.post('/api/projects/:pid/assets', imageBody, async (req, res) => {
    try {
      const bytes = req.body instanceof Uint8Array ? req.body : new Uint8Array(0);
      const mime = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
      return res.status(201).json(await documents.putAsset(res.locals.userId, req.params.pid, mime, bytes));
    } catch (error) {
      return sendDocumentError(res, error, 'Failed to upload image');
    }
  });

  app.get('/api/projects/:pid/assets/:id', async (req, res) => {
    try {
      const asset = await documents.getAsset(res.locals.userId, req.params.pid, req.params.id);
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
  app.use('/api/projects/:pid/inclusions', createProjectInclusionsRouter(libraryRouterOpts));
  app.use('/api/projects/:pid/observations', createProjectObservationsRouter(libraryRouterOpts));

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
