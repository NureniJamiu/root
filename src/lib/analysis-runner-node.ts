/**
 * Node-only runner for the inspectable Phase 1 Python analysis scripts.
 *
 * The Worker runtime cannot spawn processes, so `createApp` takes an
 * `AnalysisRunner` dependency; `server.ts` injects this one and the Worker
 * keeps the `unavailableAnalysisRunner`. Scripts run in a fresh temporary
 * directory with the standard library only (`python3 -I`), a fixed timeout,
 * and no network or project data beyond the rows embedded in the script.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { AnalysisRunnerError } from './analysis-methods';
import type { AnalysisRunner, AnalysisRunnerRequest, AnalysisRunnerResult } from './analysis-methods';

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface NodeAnalysisRunnerOptions {
  /** Python executable; defaults to `PYTHON_BIN` or `python3`. */
  readonly pythonBin?: string;
  /** Extra environment variables for the child (for example PATH). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function appendCapped(current: string, chunk: Buffer): string {
  if (current.length >= MAX_OUTPUT_BYTES) return current;
  const next = current + chunk.toString('utf8');
  return next.length > MAX_OUTPUT_BYTES ? next.slice(0, MAX_OUTPUT_BYTES) : next;
}

export function createNodeAnalysisRunner(options: NodeAnalysisRunnerOptions = {}): AnalysisRunner {
  const pythonBin = options.pythonBin ?? process.env.PYTHON_BIN ?? 'python3';

  return {
    available: true,
    async run(request: AnalysisRunnerRequest): Promise<AnalysisRunnerResult> {
      const dir = await mkdtemp(path.join(tmpdir(), 'root-analysis-'));
      const scriptPath = path.join(dir, 'analysis.py');
      const timeoutMs = request.timeoutMs ?? 20_000;
      const started = Date.now();
      try {
        await writeFile(scriptPath, request.script, { encoding: 'utf8', mode: 0o600 });
        return await new Promise<AnalysisRunnerResult>((resolve, reject) => {
          const child = spawn(pythonBin, ['-I', scriptPath], {
            cwd: dir,
            // Keep PATH and locale so Python resolves normally, but pass no secrets.
            env: {
              PATH: options.env?.PATH ?? process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
              LANG: options.env?.LANG ?? process.env.LANG ?? 'C.UTF-8',
              PYTHONIOENCODING: 'utf-8',
              PYTHONDONTWRITEBYTECODE: '1',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let stdout = '';
          let stderr = '';
          let settled = false;
          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn();
          };
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            finish(() =>
              reject(
                new AnalysisRunnerError(
                  'timeout',
                  `The Python analysis exceeded the ${Math.round(timeoutMs / 1000)}-second time limit.`,
                ),
              ),
            );
          }, timeoutMs);
          child.stdout.on('data', (chunk: Buffer) => {
            stdout = appendCapped(stdout, chunk);
          });
          child.stderr.on('data', (chunk: Buffer) => {
            stderr = appendCapped(stderr, chunk);
          });
          child.on('error', (error) => {
            finish(() =>
              reject(
                new AnalysisRunnerError(
                  'unavailable',
                  error.message.includes('ENOENT')
                    ? 'Python 3 was not found on this server. External result import is still available.'
                    : `Could not start the Python analysis: ${error.message}`,
                ),
              ),
            );
          });
          child.on('close', (code, signal) => {
            finish(() => {
              if (code === 0) {
                resolve({ stdout, stderr, durationMs: Date.now() - started });
                return;
              }
              let stdoutError = '';
              try {
                const parsed = JSON.parse(stdout.trim()) as { error?: unknown };
                if (typeof parsed.error === 'string') stdoutError = parsed.error;
              } catch {
                /* not JSON */
              }
              const detail = (stdoutError || stderr.trim().split('\n').slice(-3).join(' ')).slice(0, 400);
              reject(
                new AnalysisRunnerError(
                  'failed',
                  detail ||
                    (signal
                      ? `The Python analysis stopped (${signal}).`
                      : `The Python analysis exited with status ${code ?? 'unknown'}.`),
                ),
              );
            });
          });
        });
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
