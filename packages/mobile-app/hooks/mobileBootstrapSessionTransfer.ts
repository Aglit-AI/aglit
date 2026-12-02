import type { createMobilePublicApiClient } from '../lib/publicApiClient';

const BOOTSTRAP_SESSION_TRANSFER_TIMEOUT_MS = 8_000;

/** Restore through the original account client without holding native startup indefinitely. */
export async function requestMobileBootstrapSessionTransfer(
  client: ReturnType<typeof createMobilePublicApiClient>,
  headers: Record<string, string> = {}
) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BOOTSTRAP_SESSION_TRANSFER_TIMEOUT_MS);
  try {
    // invoke consumes the response body as well as the headers within this deadline.
    return await client.invoke('/users/me/session-transfer', {}, {
      headers, credentials: 'include', signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    console.info('[bootstrap] session transfer settled', { durationMs: Date.now() - startedAt });
  }
}


/** Keep the public-session deadline active until its body has been consumed. */
export async function requestMobileBootstrapPublicSession(
  client: ReturnType<typeof createMobilePublicApiClient>,
  options: { headers?: Record<string, string>; credentials?: RequestCredentials } = {}
) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BOOTSTRAP_SESSION_TRANSFER_TIMEOUT_MS);
  try {
    const response = await client.request('/users/me', {}, {
      ...options,
      signal: controller.signal,
      fetch: (input, init) => {
        const url = new URL(String(input));
        url.searchParams.set('view', 'identity');
        return fetch(url.toString(), init);
      },
    });
    let payload: { user?: { email?: unknown } } | null = null;
    if (response.ok) {
      try {
        payload = await response.json();
      } catch (error) {
        // Preserve the existing malformed-body policy, but never hide a deadline.
        if (controller.signal.aborted) throw error;
      }
    }
    return { response, payload };
  } finally {
    clearTimeout(timer);
    console.info('[bootstrap] public session settled', { durationMs: Date.now() - startedAt });
  }
}
