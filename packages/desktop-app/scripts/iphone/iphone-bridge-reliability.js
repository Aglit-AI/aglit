'use strict';

function createDeadline(timeoutMs, now = Date.now) {
  const duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1;
  const expiresAt = now() + duration;
  return {
    remaining() {
      return Math.max(1, expiresAt - now());
    },
    expired() {
      return now() >= expiresAt;
    },
  };
}

function createKeyedOperationGate() {
  const active = new Map();
  return async function runExclusive(key, operation) {
    const previous = active.get(key) || Promise.resolve();
    let release;
    const current = new Promise(resolve => {
      release = resolve;
    });
    active.set(key, current);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (active.get(key) === current) active.delete(key);
    }
  };
}

function isDisconnectedOutput(value) {
  return /device (?:was )?disconnected|device not found|no device|connection (?:was )?(?:closed|lost|reset)|usbmux.*(?:disconnect|closed)|tunneld.*(?:unavailable|connect)|unable to connect to tunneld/i.test(
    String(value || '')
  );
}

module.exports = { createDeadline, createKeyedOperationGate, isDisconnectedOutput };
