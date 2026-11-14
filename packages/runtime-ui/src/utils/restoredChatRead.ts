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

/** Transient reads cannot revoke an earlier successful read of the same scope. */
export function shouldRevokeChatRead(error: unknown): boolean {
  if (isConfirmedMissingChatError(error)) return true;
  if (!error || typeof error !== 'object') return false;
  const value = error as { status?: unknown; code?: unknown };
  return value.status === 401 || value.status === 403 || value.code === 'chat_identity_mismatch';
}
