/**
 * Root on Cloudflare Workers. Cloudflare serves the built app (`dist/`)
 * itself; requests under /api/* come here (see `wrangler.jsonc`).
 *
 * The API is the same Express app the Node server runs (`src/lib/app.ts`),
 * started once per Worker instance on its first request, with D1 for the
 * database, R2 for images and Cloudflare's rate limiter for AI requests.
 *
 * ## Background ingestion (decision D1)
 *
 * A Worker cannot hold a persistent loop open across invocations, so the leased
 * Ingestion_Pipeline runner (`ingestion.ts`) is driven two ways here:
 *   - a **Cron Trigger** (`wrangler.jsonc` `triggers.crons`, every minute) calls
 *     the {@link scheduled} handler, which runs ticks until no job is claimable
 *     or a time budget ends; and
 *   - each API request schedules one tick through `ctx.waitUntil` after the
 *     response, so a just-queued job starts without waiting for the next Cron.
 * Both build the runner's {@link StageDeps} from the same `ingestionDeps` helper
 * the Node server uses, so the two runtimes never drift (Requirement 4.8).
 */
import http from 'node:http';
import { handleAsNodeRequest } from 'cloudflare:node';

import { createApp } from './lib/app';
import { createAuth } from './lib/auth';
import { r2BlobStore } from './lib/blob-store';
import type { BlobStore } from './lib/blob-store';
import type { WorkerEnv } from './lib/cloudflare';
import { d1Sql } from './lib/sql';
import type { Sql } from './lib/sql';
import { cloudflareRateLimiter, createRateLimiter, createSqlAiStore } from './lib/ai/ai-store';
import type { RateLimiter } from './lib/ai/ai-store';
import {
  aiPlanOwnerResolver,
  ingestionDeps,
  runUntilIdle,
} from './lib/ingestion-runner';
import { createLibraryStore } from './lib/library-store';

/** A port inside the Worker only; nothing outside can reach it. */
const PORT = 3001;

/** The bindings and settings one Worker instance resolved once, reused by ticks. */
interface Started {
  readonly sql: Sql;
  readonly blobs: BlobStore;
  readonly settings: Record<string, string>;
  /** Shared by the AI routes and background OCR calls. */
  readonly aiLimiter: RateLimiter;
  /** Purge projects whose restore window has closed (rides the Cron trigger). */
  readonly purgeExpired: () => Promise<number>;
}

let started: Promise<Started> | undefined;

async function start(env: WorkerEnv, origin: string): Promise<Started> {
  // Vars and secrets are strings; bindings (DB, FILES, AI_LIMITER) are not.
  const settings: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) if (typeof value === 'string') settings[name] = value;
  // Without a URL set in wrangler.jsonc, the app's URL is the one it is reached on.
  settings.BETTER_AUTH_URL ??= origin;
  settings.VITE_APP_URL ??= settings.BETTER_AUTH_URL;
  // Code that reads process.env (email, for one) sees the same settings.
  Object.assign(process.env, settings);

  // Without the database, Better Auth would quietly keep accounts in memory and lose them.
  if (!env.DB) throw new Error('The D1 binding "DB" is missing: check d1_databases[0].binding in wrangler.jsonc.');
  if (!env.FILES) throw new Error('The R2 binding "FILES" is missing: check r2_buckets[0].binding in wrangler.jsonc.');
  if (!settings.BETTER_AUTH_SECRET) throw new Error('BETTER_AUTH_SECRET is not set: run `npx wrangler secret put BETTER_AUTH_SECRET`.');

  // Build the database and blob storage once and share them between the API and
  // the runner, so a job the API queues is the job a tick picks up (same `Sql`).
  const sql = d1Sql(env.DB);
  const blobs = r2BlobStore(env.FILES);
  const aiLimiter = env.AI_LIMITER
    ? cloudflareRateLimiter(env.AI_LIMITER)
    : createRateLimiter(10, 60_000);

  const app = await createApp({
    sql,
    auth: createAuth({
      database: env.DB,
      appUrl: settings.VITE_APP_URL,
      rateLimitInDatabase: true,
      validateSchema: false,
    }),
    blobs,
    aiLimiter,
    env: settings,
  });
  await new Promise<void>((resolve) => http.createServer(app).listen(PORT, resolve));
  return {
    sql,
    blobs,
    settings,
    aiLimiter,
    purgeExpired: (app.locals.purgeExpiredProjects as (() => Promise<number>) | undefined) ?? (async () => 0),
  };
}

/** The Worker's `ExecutionContext`: the part we use (`waitUntil`). */
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * Run the ingestion runner on this Worker instance's shared deps. Resolves each
 * job's owner Plan from the AI store so a Pro Researcher's Library_Limit
 * applies. The lease owner is a per-invocation id — the store's lease stops two
 * invocations from claiming the same job, so a fresh id per run is fine.
 */
async function drainIngestion(s: Started, owner: string): Promise<void> {
  const store = createLibraryStore(s.sql, s.blobs);
  const deps = ingestionDeps({ sql: s.sql, blobs: s.blobs, env: s.settings, limiter: s.aiLimiter });
  await runUntilIdle(deps, {
    owner,
    ownerResolver: aiPlanOwnerResolver(store, createSqlAiStore(s.sql)),
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    started ??= start(env, new URL(request.url).origin).catch((error: unknown) => {
      started = undefined; // try again on the next request
      throw error;
    });
    const resolved = await started;
    const response = await handleAsNodeRequest(PORT, request, env, ctx as unknown);
    // Nudge the runner after the response so a just-queued job starts without
    // waiting for the next Cron tick (Requirement 4.1). Errors here are logged,
    // never surfaced to the request.
    ctx.waitUntil(
      drainIngestion(resolved, `fetch-${crypto.randomUUID()}`).catch((error: unknown) => {
        console.error('ingestion drain (fetch) failed', error);
      }),
    );
    return response;
  },

  /**
   * The Cron Trigger entry point (`wrangler.jsonc` `triggers.crons`). Sweeps
   * stalled jobs and drains the queue within a time budget, resuming across
   * invocations because each stage persists its progress.
   */
  async scheduled(_event: unknown, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    started ??= start(env, env.BETTER_AUTH_URL ? String(env.BETTER_AUTH_URL) : 'https://root.workers.dev').catch(
      (error: unknown) => {
        started = undefined;
        throw error;
      },
    );
    const resolved = await started;
    ctx.waitUntil(
      resolved.purgeExpired().catch((error: unknown) => {
        console.error('retention sweep (cron) failed', error);
      }),
    );
    ctx.waitUntil(
      drainIngestion(resolved, `cron-${crypto.randomUUID()}`).catch((error: unknown) => {
        console.error('ingestion drain (cron) failed', error);
      }),
    );
  },
};
