/**
 * Root on Node: the API server, and in production the web server for the
 * built app. (On Cloudflare the same API runs from `src/worker.ts`.)
 *
 * The API itself is in `src/lib/app.ts`. This file opens the local SQLite
 * database, adds the built app from `dist/` when asked, and listens.
 *
 * Usage:
 *   npm run auth-server     development API (Vite serves the app on :5173)
 *   npm run build && npm start   production: one process serves app + API
 *
 * Settings come from the environment, or from a `.env` file when present
 * (see `.env.example`).
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApp } from './src/lib/app';
import { createAuth } from './src/lib/auth';
import { sqliteBlobStore } from './src/lib/blob-store';
import { createNodeAnalysisRunner } from './src/lib/analysis-runner-node';
import { db } from './src/lib/db';
import { sqliteSql } from './src/lib/sql';
import { createRateLimiter, createSqlAiStore } from './src/lib/ai/ai-store';
import { readAiEnv } from './src/lib/ai/providers';
import {
  aiPlanOwnerResolver,
  ingestionDeps,
  ingestionLoopEnabled,
  startIngestionLoop,
} from './src/lib/ingestion-runner';
import { createLibraryStore } from './src/lib/library-store';
import {
  createE2eBuildModel,
  createE2eRegistryFetch,
  E2E_INGESTION_INTERVAL_MS,
  e2eMockEnv,
  e2eMocksEnabled,
} from './src/lib/e2e-mocks';

const PORT = Number(process.env.PORT ?? process.env.AUTH_SERVER_PORT ?? 3001);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'dist');
// Serve the built app from this process in production, or when asked to.
const SERVE_APP = process.env.SERVE_APP ? process.env.SERVE_APP === '1' : IS_PRODUCTION;

if (IS_PRODUCTION && !process.env.BETTER_AUTH_SECRET) {
  console.error('BETTER_AUTH_SECRET must be set in production (see .env.example).');
  process.exit(1);
}

// The database and blob storage the API and the ingestion runner share, so a
// job the API queues is the job the runner (below) picks up (same `Sql`).
// On Node, `projects` and `documents` keep images in their own SQLite tables
// (so `blobs` is omitted from `createApp`), while `createLibraryStore` inside
// `createApp` automatically falls back to `sqliteBlobStore(sql)`.
const sql = sqliteSql(db);
const blobs = sqliteBlobStore(sql);

// Under E2E_MOCKS=1 (Playwright, never in production), swap the Scholarly_Registry
// fetch and AI buildModel for deterministic in-process mocks with no outbound calls.
const e2eMocks = e2eMocksEnabled(process.env);
const effectiveEnv = e2eMocks ? e2eMockEnv(process.env) : process.env;
const e2eRegistryFetch = e2eMocks ? createE2eRegistryFetch() : undefined;
const e2eBuildModel = e2eMocks ? createE2eBuildModel() : undefined;
// Shared by the AI routes and the background OCR calls so both draw from one budget.
const aiLimiter = createRateLimiter(10, 60_000);

const app = await createApp({
  sql,
  auth: createAuth({ database: db, appUrl: process.env.VITE_APP_URL ?? 'http://localhost:5173' }),
  aiLimiter,
  env: effectiveEnv,
  analysisRunner: createNodeAnalysisRunner(),
  ...(e2eRegistryFetch ? { registryFetch: e2eRegistryFetch } : {}),
  ...(e2eBuildModel ? { buildModel: e2eBuildModel } : {}),
});

/* -------------------------------------------------------------------------- */
/* Retention sweep                                                            */
/* -------------------------------------------------------------------------- */

// Purge projects whose restore window has closed. It rides the same one-minute
// cadence as ingestion but is independent of it: `RETENTION_SWEEP=off` turns it
// off for tests and dedicated deployments.
if (process.env.RETENTION_SWEEP !== 'off') {
  const sweep = async (): Promise<void> => {
    try {
      const purge = app.locals.purgeExpiredProjects as (() => Promise<number>) | undefined;
      await purge?.();
    } catch (error) {
      console.error('retention sweep failed', error);
    }
  };
  void sweep();
  setInterval(() => void sweep(), 60_000).unref();
}

/* -------------------------------------------------------------------------- */
/* Background ingestion runner (decision D1; Requirement 4.1)                 */
/* -------------------------------------------------------------------------- */

// On Node the runner is an in-process interval loop that ticks the leased
// pipeline. Off under the test runner and when INGESTION_RUNNER=off, so tests,
// dev and a dedicated-runner deployment never start it (see ingestion-runner.ts).
if (ingestionLoopEnabled(process.env)) {
  const store = createLibraryStore(sql, blobs);
  const loop = startIngestionLoop(
    ingestionDeps({
      sql,
      blobs,
      env: effectiveEnv,
      limiter: aiLimiter,
      ...(e2eRegistryFetch ? { fetch: e2eRegistryFetch } : {}),
      ...(e2eBuildModel ? { buildModel: e2eBuildModel } : {}),
    }),
    {
      // A real Plan per owner, so a Pro Researcher's Library_Limit applies.
      ownerResolver: aiPlanOwnerResolver(store, createSqlAiStore(sql)),
      ...(e2eMocks ? { intervalMs: E2E_INGESTION_INTERVAL_MS } : {}),
      onError: (error) => console.error('ingestion tick failed', error),
    },
  );
  const stop = () => loop.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(`  Ingestion:   runner on (owner ${loop.owner.slice(0, 8)}…)`);
}

/* -------------------------------------------------------------------------- */
/* The built app (production)                                                 */
/* -------------------------------------------------------------------------- */

if (SERVE_APP) {
  const indexHtml = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    console.error(`No built app at ${DIST_DIR}. Run \`npm run build\` first.`);
    process.exit(1);
  }
  // Hashed bundles can be cached forever; index.html must always be fresh.
  app.use(
    '/assets',
    express.static(path.join(DIST_DIR, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }),
  );
  app.use(express.static(DIST_DIR, { index: false, maxAge: '1h' }));
  // Client-side routes (/dashboard, /auth/login, …) all load the app.
  app.get('/{*splat}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
}

app.listen(PORT, () => {
  console.log(`Server running → http://localhost:${PORT}`);
  console.log(`  Auth API:    http://localhost:${PORT}/api/auth`);
  console.log(`  Project API: http://localhost:${PORT}/api/projects`);
  const aiProviders = Object.keys(readAiEnv(process.env).appKeys);
  console.log(`  AI:          ${aiProviders.length ? aiProviders.join(', ') : 'no app keys (people can add their own)'}`);
  if (SERVE_APP) console.log(`  App:         http://localhost:${PORT}/`);
});
