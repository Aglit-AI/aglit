import { isRemoteScopeChangedAbort } from './remoteScopeAbort';
/** A missing device, stale transport or denied read is not a deleted chat. */
export function isConfirmedMissingChatError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { status?: unknown; code?: unknown; body?: unknown };
  if (value.status !== 404 && value.status !== 410) return false;
  const body = value.body && typeof value.body === 'object'
    ? value.body as Record<string, unknown> : null;
  const nested = body?.error && typeof body.error === 'object'
    ? body.error as Record<string, unknown> : null;
  const codes = [value.code, body?.code, body?.reason, nested?.code]
    .filter((code): code is string => typeof code === 'string' && Boolean(code.trim()));
  const missing = /^(?:chat|conversation|session|thread|native_thread)_(?:not_found|deleted|gone)$/i;
  if (codes.length) return codes.every(code => missing.test(code.trim()));
  return [body?.error, body?.message, nested?.message]
    .some(message => typeof message === 'string' && /^(?:chat|conversation|session|thread) (?:not found|has been deleted|was deleted|is deleted)[.!]?$/i.test(message.trim()));
}

export const SCOPED_CHAT_SESSION_REJECTED = 'scoped_chat_session_rejected';

// 401s that report the transport, not the reader's access: the request raced
// the encrypted channel setup, or the Worker could not reach the device tunnel.
// Observed on Staging alongside every device reconnect. They retry and never
// revoke a chat this browser already read; they grant nothing new either.
const TRANSIENT_UNAUTHORIZED_CODES = new Set(['encrypted_channel_required', 'tunnel_unreachable']);

function isTransientUnauthorizedRead(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { status?: unknown; code?: unknown; body?: unknown };
  if (value.status !== 401) return false;
  const body = value.body && typeof value.body === 'object'
    ? value.body as Record<string, unknown> : null;
  const nested = body?.error && typeof body.error === 'object'
    ? body.error as Record<string, unknown> : null;
  const codes = [value.code, body?.code, body?.reason, body?.error, nested?.code]
    .filter((code): code is string => typeof code === 'string' && Boolean(code.trim()))
    .map(code => code.trim());
  return codes.length > 0 && codes.every(code => TRANSIENT_UNAUTHORIZED_CODES.has(code));
}

// The encrypted request could not be set up or its reply could not be decrypted, usually
// while the device rotates keys or reconnects. The chat read still counts as rejected
// (shouldRevokeChatRead drops any cached copy), but a fresh read may succeed, so retry it
// briefly instead of flashing "Chat unavailable". A retry re-runs full authorization.
const ENCRYPTION_SETUP_CODES = new Set(['no_encryption_key', 'e2e_decrypt_failed']);
const ENCRYPTION_SETUP_RETRIES = 2;

function isEncryptionSetupFailure(error: unknown): boolean {
  const value = error as { status?: unknown; code?: unknown; body?: unknown };
  if (value.status !== 401) return false;
  const body = value.body && typeof value.body === 'object'
    ? value.body as Record<string, unknown> : null;
  const codes = [value.code, body?.code, body?.reason]
    .filter((code): code is string => typeof code === 'string' && Boolean(code.trim()))
    .map(code => code.trim());
  return codes.length > 0 && codes.every(code => ENCRYPTION_SETUP_CODES.has(code));
}

export function isInterruptedChatRead(error: unknown): boolean {
  if (isRemoteScopeChangedAbort(error)) return true;
  if (!(error && typeof error === 'object')) return false;
  const { name, message } = error as { name?: string; message?: string };
  return (name === 'Error' && (message === 'Remote channel scope changed' ||
      message === 'Verified remote device scope changed'));
}

export function chatReadReconnectDelay(error: unknown, attempt: number): number | null {
  if (!error || typeof error !== 'object') return null;
  const failure = error as { status?: number; code?: string; name?: string; message?: string; retryAfterMs?: number };
  if (failure.status === 401 && failure.code === SCOPED_CHAT_SESSION_REJECTED) {
    return attempt === 0 ? 5_100 : null;
  }
  // A fresh scoped read may repair a rotated transport. A second interruption
  // waits for a user retry or foreground transition.
  if (isInterruptedChatRead(error)) return attempt === 0 ? 5_100 : null;
  if (isEncryptionSetupFailure(error))
    return attempt < ENCRYPTION_SETUP_RETRIES ? 2_000 * 2 ** Math.max(0, attempt) : null;
  const networkFailure = failure.name === 'NetworkError' ||
    (failure.name === 'TypeError' && /^(?:Failed to fetch|Load failed|Network request failed|NetworkError when attempting to fetch resource\.?)$/i.test(failure.message ?? '')) ||
    (failure.name === 'Error' && /^Fetch failed for GET https?:\/\/[^\s]+: (?:Failed to fetch|Load failed|Network request failed|NetworkError when attempting to fetch resource\.?)$/i.test(failure.message ?? ''));
  if (!networkFailure && failure.name !== 'TimeoutError' && !isTransientUnauthorizedRead(error) &&
      ![408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530].includes(failure.status ?? 0)) {
    return null;
  }
  // Keep visible chats recoverable through longer outages, with bounded traffic.
  // Authorization denials and confirmed missing chats never enter this loop.
  const delay = Math.min(30_000, 5_100 * 2 ** Math.min(Math.max(0, attempt), 3));
  const retryAfter = failure.retryAfterMs;
  return typeof retryAfter === 'number' && Number.isFinite(retryAfter)
    ? Math.max(delay, Math.min(15_000, retryAfter))
    : delay;
}

/** Transient reads cannot revoke an earlier successful read of the same scope. */
export function shouldRevokeChatRead(error: unknown): boolean {
  if (isConfirmedMissingChatError(error)) return true;
  if (!error || typeof error !== 'object' || isTransientUnauthorizedRead(error)) return false;
  const value = error as { status?: unknown; code?: unknown };
  return value.status === 401 || value.status === 403 || value.code === 'chat_identity_mismatch';
}
