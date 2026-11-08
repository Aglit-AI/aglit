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
