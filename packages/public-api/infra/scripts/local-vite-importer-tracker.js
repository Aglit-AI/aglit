'use strict';

class LocalViteImporterTracker {
  constructor({ ttlMs = 10 * 60 * 1000, limit = 4096, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.limit = limit;
    this.now = now;
    this.importers = new Map();
  }

  getKey(urlLike) {
    if (typeof urlLike !== 'string' || urlLike.trim().length === 0) {
      return null;
    }
    try {
      const url = new URL(urlLike, 'https://console.aglit.app');
      return url.pathname || '/';
    } catch {
      return null;
    }
  }

  remember(urlLike) {
    const key = this.getKey(urlLike);
    if (!key) {
      return;
    }
    const now = this.now();
    this.importers.set(key, now + this.ttlMs);
    if (this.importers.size <= this.limit) {
      return;
    }
    for (const [candidate, expiresAt] of this.importers) {
      if (expiresAt <= now || this.importers.size > this.limit) {
        this.importers.delete(candidate);
      }
    }
  }

  has(urlLike) {
    const key = this.getKey(urlLike);
    if (!key) {
      return false;
    }
    const expiresAt = this.importers.get(key);
    if (!expiresAt) {
      return false;
    }
    if (expiresAt <= this.now()) {
      this.importers.delete(key);
      return false;
    }
    return true;
  }

  forget(urlLike) {
    const key = this.getKey(urlLike);
    if (!key) {
      return;
    }
    this.importers.delete(key);
  }
}

module.exports = { LocalViteImporterTracker };
