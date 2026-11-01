/** Shared selection policy. Account admission and credential custody belong to
 * the native caller; this module never discovers credentials or changes owners. */
function selectAccountIndex({ count, hash, sticky, available }) {
  if (!count) return -1;
  if (Number.isInteger(sticky) && sticky >= 0 && sticky < count && available(sticky)) return sticky;
  const preferred = hash % count;
  if (available(preferred)) return preferred;
  const healthy = Array.from({ length: count }, (_, index) => index).filter(available);
  return healthy.length ? healthy[hash % healthy.length] : -1;
}
function accountRetryAt(retryAfter, now, cooldownMs, quota) {
  const seconds = typeof retryAfter === 'string' && /^\d+(?:\.\d+)?$/.test(retryAfter.trim()) ? Number(retryAfter) : NaN;
  const date = typeof retryAfter === 'string' ? Date.parse(retryAfter) : NaN;
  const parsed = Number.isFinite(seconds) ? now + seconds * 1000 : Number.isFinite(date) && date > now ? date : null;
  return quota ? Math.max(parsed ?? 0, now + cooldownMs) : parsed ?? now + cooldownMs;
}
function accountAffinity(body, sessionId) {
  const value = body && typeof body === 'object' && !Array.isArray(body) ? body.prompt_cache_key : null;
  const prompt = typeof value === 'string' ? value.trim() : '';
  return prompt ? `prompt:${prompt}` : sessionId ? `session:${sessionId}` : null;
}
module.exports = { selectAccountIndex, accountRetryAt, accountAffinity };
