/** Shared selection policy. Account admission and credential custody belong to
 * the native caller; this module never discovers credentials or changes owners. */
const { createHash } = require('node:crypto');

// Reserve a cache-key prefix for the new policy. The v1 broker requires 64 hex
// characters and older hosts must still accept the chat-specific cache key.
const balancedPrefix = 'ba1aaced';
const balancedKey = 'prompt:aglit-chat-v1-' + balancedPrefix;

// Only newly initialized chats have a seed. Bind it to the chat so even a
// copied configuration cannot make a new conversation inherit the old draw.
function poolChatKey(sessionPath, sessionId) {
  if (!sessionPath || !sessionId) return undefined;
  const file = require('node:path').join(sessionPath, 'session-config.json');
  let config;
  try { config = JSON.parse(require('node:fs').readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  if (typeof config.poolChatSeed !== 'string' || !/^[0-9a-f-]{36}$/.test(config.poolChatSeed)) return undefined;
  const digest = createHash('sha256').update(JSON.stringify([sessionId, config.poolChatSeed])).digest('hex');
  // Keep the broker wire format and all previously issued draws unchanged.
  return 'aglit-chat-v1-' + (config.poolChatPolicy === 'recent-load-v1' ? balancedPrefix + digest.slice(balancedPrefix.length) : digest);
}

// Scoped by the caller's pool policy. Ten minute buckets count successful
// requests. Short reservations keep simultaneous first calls on the same login.
function createPoolLoad() {
  const recent = new Map(), pending = new Map();
  const pool = require('node:crypto').randomBytes(4).toString('hex');
  let label = 0, reportAt = 0;
  function member(id, now) {
    if (!recent.has(id)) {
      if (recent.size >= 512) recent.delete(recent.keys().next().value);
      recent.set(id, { slot: ++label, buckets: new Map() });
    }
    const row = recent.get(id);
    const minute = Math.floor(now / 60000);
    for (const t of row.buckets.keys()) if (t <= minute - 10) row.buckets.delete(t);
    return row;
  }
  function snapshot(now) {
    const scores = new Map();
    for (const id of recent.keys()) {
      const row = member(id, now);
      scores.set(id, [...row.buckets.values()].reduce((a,b) => a+b, 0));
    }
    for (const [key, reservation] of pending) {
      if (reservation.until <= now) pending.delete(key);
      else scores.set(reservation.id, (scores.get(reservation.id) || 0) + 1);
    }
    return scores;
  }
  return {
    rank(key, now) {
      if (!key?.startsWith(balancedKey)) return undefined;
      const scores = snapshot(now);
      const reserved = pending.get(key)?.id;
      return id => {
        member(id, now);
        return id === reserved ? -1 : scores.get(id) || 0;
      };
    },
    reserve(key, id, now) {
      if (!key?.startsWith(balancedKey)) return;
      if (pending.size >= 4096 && !pending.has(key)) pending.delete(pending.keys().next().value);
      pending.set(key, { id, until: now + 120000 });
    },
    accepted(key, id, now) {
      pending.delete(key);
      const row = member(id, now), minute = Math.floor(now / 60000);
      row.buckets.set(minute, (row.buckets.get(minute) || 0) + 1);
      if (now >= reportAt) {
        reportAt = now + 60000;
        snapshot(now);
        console.info('[ModelAccountPool] accepted requests by anonymous slot (10 minute buckets)', pool,
          [...recent.values()].map(r => ({ slot:r.slot, accepted:[...r.buckets.values()].reduce((a,b) => a+b,0) })));
      }
    },
  };
}

function selectAccountIndex({ count, hash, sticky, available, chatKey, identity, load }) {
  if (!count) return -1;
  if (Number.isInteger(sticky) && sticky >= 0 && sticky < count && available(sticky)) return sticky;
  // Rendezvous sampling: one independent score per eligible identity from
  // the chat's persisted random draw. Reordering, duplicate routes and
  // simultaneous first requests cannot give a member extra chances.
  if (chatKey && identity && /^prompt:aglit-chat-v1-[a-f0-9]{64}$/.test(chatKey)) {
    let winner = -1, best = '', minimum = Infinity;
    for (let i = 0; i < count; i++) {
      if (!available(i)) continue;
      const score = createHash('sha256').update(JSON.stringify([chatKey, identity(i)])).digest('hex');
      const usage = load?.(identity(i)) ?? 0;
      if (usage < minimum || (usage === minimum && score > best)) {
        minimum = usage; winner = i; best = score;
      }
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
module.exports = { createPoolChatSeed, createPoolLoad, poolChatKey, selectAccountIndex, accountRetryAt, accountAffinity };
