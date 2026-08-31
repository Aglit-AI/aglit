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

function isWdaTransportFailure(value) {
  return /ConnectionFailedError|failed to connect to service port|transport closed|connection reset|broken pipe|response did not contain headers terminator|timed out after|asyncio\.exceptions\.TimeoutError|Number['"]?:\s*3/i.test(
    String(value || '')
  );
}

function isSafeWdaRetryAction(action) {
  return ['screenshot', 'source'].includes(String(action || ''));
}

function isTartHostOnlyBind(host, networkInterfaces = {}) {
  if (host === '192.168.64.1') return true;
  const tartBridgeAddresses = networkInterfaces.bridge100;
  if (!Array.isArray(tartBridgeAddresses)) return false;
  return tartBridgeAddresses.some(
    entry => entry && (entry.family === 'IPv4' || entry.family === 4) && entry.address === host
  );
}

function assertBoundedKeyedResourceCapacity(resources, key, maxEntries, label = 'resource') {
  if (resources.has(key)) return;
  if (resources.size >= maxEntries) {
    throw new Error(`Refusing to create more than ${maxEntries} ${label} entries`);
  }
}

function selectSupersededMetroProxyKeys(states, { proxyKey, transport, udid }) {
  const normalizedUdid = String(udid || '').trim();
  const keys = [];
  for (const [key, state] of states) {
    if (key === proxyKey) continue;
    const listenerClosed = state?.server && state.server.listening === false;
    const supersededUsbListener =
      transport === 'usb-developer-tunnel' &&
      state?.transport === transport &&
      normalizedUdid &&
      state.udid === normalizedUdid;
    if (listenerClosed || supersededUsbListener) keys.push(key);
  }
  return keys;
}

module.exports = {
  assertBoundedKeyedResourceCapacity,
  createDeadline,
  createKeyedOperationGate,
  isDisconnectedOutput,
  isSafeWdaRetryAction,
  isTartHostOnlyBind,
  isWdaTransportFailure,
  selectSupersededMetroProxyKeys,
};
