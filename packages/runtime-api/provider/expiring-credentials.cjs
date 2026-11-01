/** In-memory policy only. Native callers authorize every read and own the
 * loader/storage. Keys are binding identities, never claims granting access. */
function createExpiringCredentialCache({ now = Date.now, skewMs = 60000, maximum = 128 } = {}) {
  if (!Number.isFinite(skewMs) || skewMs < 0 || !Number.isSafeInteger(maximum) || maximum < 1 || maximum > 1024) throw Error('Invalid credential cache');
  const entries = new Map();
  const keyValid = key => typeof key === 'string' && key.length > 0 && key.length <= 4096;
  function invalidate(key) {
    const entry = entries.get(key);
    if (entry) { entry.generation++; entry.lease = undefined; }
  }
  return {
    invalidate,
    clear() { for (const key of entries.keys()) invalidate(key); entries.clear(); },
    async read(key, load, { force = false } = {}) {
      if (!keyValid(key) || typeof load !== 'function' || typeof force !== 'boolean') throw Error('Invalid credential cache request');
      let entry = entries.get(key);
      if (!entry) {
        if (entries.size >= maximum) {
          const oldest = entries.keys().next().value;
          invalidate(oldest); entries.delete(oldest);
        }
        entry = { generation: 0 }; entries.set(key, entry);
      }
      if (entry.pending) return { ...(await entry.pending) };
      const previous = entry.lease?.value;
      if (!force && entry.lease && entry.lease.expiresAt > now() + skewMs) return { ...previous };
      entry.lease = undefined; // Failed renewal never restores a rejected token.
      const generation = entry.generation;
      entry.pending = (async () => {
        const lease = await load(previous ? { ...previous } : undefined);
        if (entry.generation !== generation || entries.get(key) !== entry || !lease ||
            !lease.value || typeof lease.value !== 'object' || Array.isArray(lease.value) ||
            lease.expiresAt !== null && (!Number.isFinite(lease.expiresAt) || lease.expiresAt <= now() + skewMs))
          throw Error('Credential lease unavailable');
        const value = Object.freeze({ ...lease.value });
        // Opaque tokens without authoritative expiry remain usable but are not
        // cached indefinitely. The native broker can add expiry metadata later.
        if (lease.expiresAt !== null) entry.lease = { value, expiresAt: lease.expiresAt };
        return value;
      })();
      try { return { ...(await entry.pending) }; }
      finally { entry.pending = undefined; }
    },
  };
}
module.exports = { createExpiringCredentialCache };
