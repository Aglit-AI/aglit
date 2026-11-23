/**
 * Dev only: brief retries while a dev backend flips (blue-green swap of the dev web or
 * API servers). See docs/development/dev-backend-flip-contract.md. Production builds keep
 * their existing behavior: every helper here is inert when import.meta.env.DEV is false.
 *
 * Callers re-run their whole request path for a retry, so each attempt is re-signed with a
 * fresh nonce and timestamp and re-encrypted; nothing caches credentials or signed bytes.
 */
const DEV_FLIP_RETRY_DELAYS_MS = [150, 600, 1_500];

/** Jittered delay before dev flip retry `attempt` (0-based), or null when none is left. */
export const devFlipRetryDelay = (attempt: number): number | null => {
  if (!import.meta.env.DEV || attempt >= DEV_FLIP_RETRY_DELAYS_MS.length) return null;
  return Math.round(DEV_FLIP_RETRY_DELAYS_MS[attempt] * (0.5 + Math.random()));
};

export const isIdempotentRead = (method: string): boolean => method === 'GET' || method === 'HEAD';

/**
 * The dev supervisor or dev proxy answered this request itself during a flip. With
 * `starting` or `refused` the request provably never reached a backend, so even a write
 * may be re-sent; any other value only allows re-sending reads.
 */
export const devFlipRetryableResponse = (method: string, response: Response): boolean => {
  if (!import.meta.env.DEV || response.status !== 503) return false;
  const marker = response.headers.get('x-aglit-dev-unavailable');
  if (!marker) return false;
  return isIdempotentRead(method) || marker === 'starting' || marker === 'refused';
};

export const sleepForDevFlipRetry = (delayMs: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new DOMException('Request cancelled', 'AbortError')); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new DOMException('Request cancelled', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
