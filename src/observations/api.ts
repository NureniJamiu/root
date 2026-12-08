/**
 * Browser client for Observations endpoints:
 *   - `GET /api/projects/:pid/observations/dismiss`
 *   - `POST /api/projects/:pid/observations/dismiss`
 *   - `POST /api/ai/observe` (with 60-second client-side abort timeout, Req 17.12)
 */

import type { AiAllowance, ObserveItem } from '../lib/ai/contracts';
import type { DismissedObservation } from '../lib/library-store';

/** Client-side abort timeout for `POST /api/ai/observe` (Requirement 17.12). */
export const OBSERVE_TIMEOUT_MS = 60_000;

/** Default error message when AI observations fail or time out (Requirement 17.12). */
export const OBSERVE_FAILURE_MESSAGE = 'AI observations could not be produced. Please try again.';
export const OBSERVE_TIMEOUT_MESSAGE = 'AI observations could not be produced within 60 seconds. Please try again.';

export interface ObserveApiResponse {
  readonly projectId: string;
  readonly observations: readonly ObserveItem[];
  readonly model?: string;
  readonly allowance?: AiAllowance;
}

export class ObservationRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ObservationRequestError';
  }
}

interface ErrorBody {
  readonly error?: string;
  readonly code?: string;
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

async function parseErrorBody(res: Response): Promise<ErrorBody> {
  try {
    return (await res.json()) as ErrorBody;
  } catch {
    return {};
  }
}

/**
 * Fetch persisted dismissed observations (`key` + `fingerprint`) for a project
 * (`GET /api/projects/:pid/observations/dismiss`, Requirement 17.10).
 */
export async function listDismissedObservations(
  projectId: string,
  signal?: AbortSignal,
): Promise<DismissedObservation[]> {
  let res: Response;
  try {
    res = await fetch(`/api/projects/${enc(projectId)}/observations/dismiss`, {
      method: 'GET',
      credentials: 'include',
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (isAbortError(err)) throw new ObservationRequestError('Request cancelled.', 0, 'aborted');
    throw new ObservationRequestError('Could not load dismissed observations.', 0, 'network');
  }

  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ObservationRequestError(
      body.error ?? 'Could not load dismissed observations.',
      res.status,
      body.code,
    );
  }
  return (await res.json()) as DismissedObservation[];
}

/**
 * Persist a dismissed observation (`key` + `fingerprint`) for a project
 * (`POST /api/projects/:pid/observations/dismiss`, Requirement 17.10).
 */
export async function dismissObservation(
  projectId: string,
  key: string,
  fingerprint: string,
  signal?: AbortSignal,
): Promise<DismissedObservation> {
  let res: Response;
  try {
    res = await fetch(`/api/projects/${enc(projectId)}/observations/dismiss`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, fingerprint }),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (isAbortError(err)) throw new ObservationRequestError('Request cancelled.', 0, 'aborted');
    throw new ObservationRequestError('Could not save observation dismissal.', 0, 'network');
  }

  if (!res.ok) {
    const body = await parseErrorBody(res);
    throw new ObservationRequestError(
      body.error ?? 'Could not save observation dismissal.',
      res.status,
      body.code,
    );
  }
  return (await res.json()) as DismissedObservation;
}

/**
 * Request AI observations for a project (`POST /api/ai/observe`), enforcing a
 * 60-second client-side abort timeout (Requirements 17.5, 17.12).
 */
export async function requestAiObservations(
  projectId: string,
  opts?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
): Promise<ObserveApiResponse> {
  const timeoutMs = opts?.timeoutMs ?? OBSERVE_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const externalSignal = opts?.signal;
  const onExternalAbort = (): void => {
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new ObservationRequestError('Request cancelled.', 0, 'aborted');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch('/api/ai/observe', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await parseErrorBody(res);
      if (res.status === 403 && body.code === 'upgrade') {
        throw new ObservationRequestError(
          body.error ?? 'AI observations require the Pro plan.',
          res.status,
          'upgrade',
        );
      }
      throw new ObservationRequestError(
        body.error ? `${OBSERVE_FAILURE_MESSAGE} (${body.error})` : OBSERVE_FAILURE_MESSAGE,
        res.status,
        body.code,
      );
    }

    return (await res.json()) as ObserveApiResponse;
  } catch (err) {
    if (err instanceof ObservationRequestError) throw err;
    if (timedOut) {
      throw new ObservationRequestError(OBSERVE_TIMEOUT_MESSAGE, 504, 'timeout');
    }
    if (isAbortError(err)) {
      throw new ObservationRequestError('Request cancelled.', 0, 'aborted');
    }
    throw new ObservationRequestError(OBSERVE_FAILURE_MESSAGE, 0, 'network');
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export type { DismissedObservation, ObserveItem };
