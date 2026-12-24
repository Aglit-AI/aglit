'use strict';
importScripts('open-browser-use-background.js');
(() => {
'use strict';
importScripts('user-scripts.js');

const NATIVE_HOST = 'com.aglit.desktop_webauthn';
const MAX_JSON = 131072;
const MAX_PENDING = 8;
const proxy = chrome.webAuthenticationProxy;
const supported = Boolean(proxy?.attach && proxy?.onCreateRequest);
let port = null;
let connected = false;
let lease = null;
let watchdog = null;
let sequence = Promise.resolve();
let lastError = '';
const pending = new Map();
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => Object.keys(value).every(key => allowed.includes(key));
const validLease = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
const validRequestId = value => Number.isSafeInteger(value) && value >= 0;
const size = value => new TextEncoder().encode(value).byteLength;
const enqueue = action => {
  sequence = sequence.then(action).catch(() => {
    lastError = 'The FIDO2 proxy could not complete the operation.';
  });
};
const send = message => {
  if (!port) return false;
  try { port.postMessage(message); return true; }
  catch { return false; }
};
const acknowledge = (command, success, error) => {
  if (typeof command.commandId === 'string') {
    send({ type: 'ack', commandId: command.commandId, success,
      ...(error ? { error } : {}) });
  }
};

async function finish(request, result) {
  const details = { requestId: request.requestId, ...result };
  if (request.type === 'create') await proxy.completeCreateRequest(details);
  else await proxy.completeGetRequest(details);
}

async function detach(notify = true) {
  const previous = lease;
  lease = null;
  if (watchdog) clearTimeout(watchdog);
  watchdog = null;
  const requests = [...pending.values()];
  pending.clear();
  for (const request of requests) {
    await finish(request, { error: { name: 'NotAllowedError', message: 'The desktop FIDO2 session ended.' } }).catch(() => undefined);
  }
  if (supported) await proxy.detach().catch(() => undefined);
  if (previous && notify) send({ type: 'detached', leaseId: previous.id });
}

function renew(milliseconds) {
  if (!lease) return;
  lease.expiresAt = Date.now() + milliseconds;
  if (watchdog) clearTimeout(watchdog);
  watchdog = setTimeout(() => enqueue(() => detach()), milliseconds);
}

async function handleCommand(message) {
  if (!record(message) || typeof message.type !== 'string') throw new Error('Invalid message');
  if (message.type === 'focus-tab' && keys(message, ['type', 'tabId', 'commandId']) &&
      Number.isSafeInteger(message.tabId) && message.tabId > 0 &&
      typeof message.commandId === 'string' && /^[0-9a-f-]{36}$/.test(message.commandId)) {
    // Native-only explicit focus. No page script, URL substitution, navigation,
    // debugger permission, or WebAuthn attachment is involved.
    try {
      const original = await chrome.tabs.get(message.tabId);
      if (original.id !== message.tabId || !Number.isSafeInteger(original.windowId)) throw new Error();
      await chrome.tabs.update(original.id, { active: true });
      await chrome.windows.update(original.windowId, { focused: true });
      const [tab, window] = await Promise.all([chrome.tabs.get(original.id), chrome.windows.get(original.windowId)]);
      if (tab.id !== original.id || tab.windowId !== original.windowId || !tab.active || !window.focused) throw new Error();
      acknowledge(message, true);
    } catch { acknowledge(message, false, 'Exact native Chrome tab focus could not be verified.'); }
    return;
  }
  if (message.type === 'observe' && keys(message, ['type', 'nonce']) &&
      typeof message.nonce === 'string' && /^[0-9a-f-]{36}$/.test(message.nonce)) {
    // Metadata only: never attach the credential proxy or apply saved scripts.
    const currentPort = port;
    let timer;
    const result = await Promise.race([
      (async () => {
        const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
        let userScriptsAvailable = false;
        try { if (chrome.userScripts?.getScripts) { await chrome.userScripts.getScripts(); userScriptsAvailable = true; } } catch {}
        return { fileAccess, userScriptsAvailable };
      })(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500); }),
    ]).finally(() => clearTimeout(timer));
    if (result && currentPort === port) send({ type: 'observation', nonce: message.nonce,
      extensionId: chrome.runtime.id, extensionVersion: chrome.runtime.getManifest().version,
      fileAccess: result.fileAccess, userScriptsAvailable: result.userScriptsAvailable });
    return;
  }
  if (message.type === 'ready' && keys(message, ['type', 'expectedVersion']) &&
      typeof message.expectedVersion === 'string' && /^\d+(\.\d+){2,3}$/.test(message.expectedVersion)) {
    if (chrome.runtime.getManifest().version !== message.expectedVersion) {
      await detach(false);
      await backend.handOverAgentTabs().catch(() => undefined);
      chrome.runtime.reload(); return;
    }
    connected = true;
    lastError = '';
    return;
  }
  if (message.type === 'disconnected' && keys(message, ['type'])) {
    connected = false;
    lastError = 'Open Aglit and enable FIDO2 on the desktop stream.';
    await detach(false);
    return;
  }
  const commandKeys = message.type === 'complete'
    ? ['type', 'commandId', 'leaseId', 'requestId', 'responseJson', 'error']
    : message.type === 'attach' || message.type === 'heartbeat'
      ? ['type', 'commandId', 'leaseId', 'expiresInMs', ...(message.type === 'attach' ? ['isUvpaa'] : [])]
      : ['type', 'commandId', 'leaseId'];
  if (!['attach', 'heartbeat', 'complete', 'detach'].includes(message.type) ||
      !keys(message, commandKeys) || !validLease(message.leaseId) ||
      (message.commandId !== undefined && (typeof message.commandId !== 'string' || message.commandId.length > 64))) {
    acknowledge(message, false, 'Invalid FIDO2 proxy command.');
    return;
  }
  if (!supported || !connected) {
    acknowledge(message, false, 'This Chrome FIDO2 proxy is not ready.');
    return;
  }
  if (lease && lease.expiresAt <= Date.now()) await detach();
  if (message.type === 'attach') {
    if (message.expiresInMs !== 12000 || typeof message.isUvpaa !== 'boolean' ||
        (lease && (lease.id !== message.leaseId || lease.isUvpaa !== message.isUvpaa))) {
      acknowledge(message, false, 'Another desktop stream owns the Chrome FIDO2 proxy.');
      return;
    }
    try {
      if (!lease) {
        await proxy.attach();
        lease = { id: message.leaseId, expiresAt: 0, isUvpaa: message.isUvpaa };
      }
      renew(message.expiresInMs);
      acknowledge(message, true);
    } catch {
      acknowledge(message, false, 'Chrome could not attach the FIDO2 proxy. Another extension may already own it.');
    }
    return;
  }
  if (!lease || lease.id !== message.leaseId) {
    acknowledge(message, false, 'The FIDO2 session has ended.');
    return;
  }
  if (message.type === 'heartbeat') {
    if (message.expiresInMs === 12000) renew(message.expiresInMs);
    else acknowledge(message, false, 'Invalid FIDO2 lease deadline.');
    return;
  }
  if (message.type === 'detach') {
    await detach();
    acknowledge(message, true);
    return;
  }
  if (!validRequestId(message.requestId) || !pending.has(message.requestId) ||
      Object.hasOwn(message, 'responseJson') === Object.hasOwn(message, 'error')) {
    acknowledge(message, false, 'The FIDO2 request is not pending or its response is invalid.');
    return;
  }
  if (message.error !== undefined) {
    if (!record(message.error) || !keys(message.error, ['name', 'message']) ||
        typeof message.error.name !== 'string' || !/^[A-Za-z]{1,64}Error$/.test(message.error.name) ||
        typeof message.error.message !== 'string' || size(message.error.message) > 2048) {
      acknowledge(message, false, 'Invalid FIDO2 error response.');
      return;
    }
  } else if (typeof message.responseJson !== 'string' || size(message.responseJson) > MAX_JSON) {
    acknowledge(message, false, 'Invalid FIDO2 credential response.');
    return;
  }
  const request = pending.get(message.requestId);
  pending.delete(message.requestId);
  try {
    await finish(request, message.error ? { error: message.error } : { responseJson: message.responseJson });
    acknowledge(message, true);
  } catch {
    acknowledge(message, false, 'Chrome rejected the FIDO2 response or the request was cancelled.');
  }
}

async function handleRequest(type, details) {
  const request = { type, requestId: details.requestId };
  if (!validRequestId(details.requestId)) return;
  if (!lease || lease.expiresAt <= Date.now() || !connected || pending.size >= MAX_PENDING ||
      typeof details.requestDetailsJson !== 'string' || size(details.requestDetailsJson) > MAX_JSON) {
    await finish(request, { error: { name: 'NotAllowedError', message: 'No active desktop FIDO2 viewer is available.' } }).catch(() => undefined);
    return;
  }
  // Browser-validated origin, RP, challenge and all WebAuthn options remain untouched.
  const forwarded = { ...request, requestDetailsJson: details.requestDetailsJson };
  pending.set(details.requestId, forwarded);
  if (!send({ type: 'request', leaseId: lease.id, request: forwarded })) await detach(false);
}

function connect() {
  if (port) return;
  if (!supported) { lastError = 'Chrome 136 or newer on Windows, macOS or Linux is required.'; return; }
  try {
    const nextPort = chrome.runtime.connectNative(NATIVE_HOST);
    port = nextPort;
    nextPort.onMessage.addListener(message => enqueue(() => handleCommand(message)));
    nextPort.onDisconnect.addListener(() => {
      // Read lastError to suppress Chrome's unhandled native messaging warning; do not log it.
      void chrome.runtime.lastError;
      if (port !== nextPort) return;
      port = null;
      connected = false;
      lastError = 'Install the native host, open Aglit, then choose Connect.';
      enqueue(() => detach(false));
    });
    nextPort.postMessage({ type: 'hello', version: 1, extensionId: chrome.runtime.id, extensionVersion: chrome.runtime.getManifest().version, supported, observationProtocol: 1, focusProtocol: 1 });
  } catch {
    port = null;
    lastError = 'The native host could not be started.';
  }
}

// Event listeners are registered synchronously, including after service-worker restart.
if (supported) {
  proxy.onCreateRequest.addListener(details => enqueue(() => handleRequest('create', details)));
  proxy.onGetRequest.addListener(details => enqueue(() => handleRequest('get', details)));
  proxy.onIsUvpaaRequest.addListener(details => {
    void proxy.completeIsUvpaaRequest({ requestId: details.requestId,
      isUvpaa: Boolean(lease && lease.expiresAt > Date.now() && connected && lease.isUvpaa) }).catch(() => undefined);
  });
  proxy.onRequestCanceled.addListener(id => {
    pending.delete(id);
    if (lease) send({ type: 'cancelled', leaseId: lease.id, requestId: id });
  });
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('popup.html') ||
      !record(message) || !keys(message, ['action']) || !['connect', 'status'].includes(message.action)) return false;
  if (message.action === 'connect') connect();
  respond({ connected, active: Boolean(lease), error: lastError });
  return false;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== 'fido-bridge') return;
  enqueue(async () => {
    if (lease && lease.expiresAt <= Date.now()) await detach();
    connect();
  });
});
void chrome.alarms.create('fido-bridge', { periodInMinutes: 0.5 });
enqueue(async () => { await detach(false); connect(); });

})();
