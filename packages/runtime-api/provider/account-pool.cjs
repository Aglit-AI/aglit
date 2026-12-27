/** Shared selection policy. Account admission and credential custody belong to
 * the native caller; this module never discovers credentials or changes owners. */
const { createHash } = require('node:crypto');

// Only newly initialized chats have a seed. Bind it to the chat so even a
// copied configuration cannot make a new conversation inherit the old draw.
function poolChatKey(sessionPath, sessionId) {
  if (!sessionPath || !sessionId) return undefined;
  const file = require('node:path').join(sessionPath, 'session-config.json');
  let config;
  try { config = JSON.parse(require('node:fs').readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  if (typeof config.poolChatSeed !== 'string' || !/^[0-9a-f-]{36}$/.test(config.poolChatSeed)) return undefined;
  return 'aglit-chat-v1-' + createHash('sha256').update(JSON.stringify([sessionId, config.poolChatSeed])).digest('hex');
}

function selectAccountIndex({ count, hash, sticky, available, chatKey, identity }) {
  if (!count) return -1;
  if (Number.isInteger(sticky) && sticky >= 0 && sticky < count && available(sticky)) return sticky;
  // Rendezvous sampling: one independent score per eligible identity from
  // the chat's persisted random draw. Reordering, duplicate routes and
  // simultaneous first requests cannot give a member extra chances.
  if (chatKey && identity && /^prompt:aglit-chat-v1-[a-f0-9]{64}$/.test(chatKey)) {
    let winner = -1, best = '';
    for (let i = 0; i < count; i++) {
      if (!available(i)) continue;
      const score = createHash('sha256').update(JSON.stringify([chatKey, identity(i)])).digest('hex');
      if (score > best) { winner = i; best = score; }
    }
    return winner;
  }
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
module.exports = { poolChatKey, selectAccountIndex, accountRetryAt, accountAffinity };
