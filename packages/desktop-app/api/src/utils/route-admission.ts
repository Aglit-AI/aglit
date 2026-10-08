import type { EventEmitter } from 'node:events';

/** Bound pre-execution reads. A shared settings read may continue, but cannot admit this request later. */
export class RouteAdmissionTimeoutError extends Error {
  constructor() {
    super('Runtime routing settings are unavailable. No action was executed.');
    this.name = 'RouteAdmissionTimeoutError';
  }
}

export async function readRouteAdmission<T>(
  read: () => Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<T> {
  const { signal, timeoutMs = 10_000 } = options;
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const unavailable = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RouteAdmissionTimeoutError()), timeoutMs);
    if (signal) {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    return await Promise.race([read(), unavailable]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

type AdmissionEvents = Pick<EventEmitter, 'once' | 'removeListener'>;
export async function readHttpRouteAdmission<T>(
  req: AdmissionEvents & { aborted?: boolean },
  res: AdmissionEvents & { destroyed?: boolean },
  read: () => Promise<T>
): Promise<T> {
  const admission = new AbortController();
  const onDisconnect = () =>
    admission.abort(new Error('Request disconnected during routing admission'));
  req.once('aborted', onDisconnect);
  res.once('close', onDisconnect);
  if (req.aborted || res.destroyed) onDisconnect();
  try {
    return await readRouteAdmission(read, { signal: admission.signal });
  } finally {
    req.removeListener('aborted', onDisconnect);
    res.removeListener('close', onDisconnect);
  }
}
