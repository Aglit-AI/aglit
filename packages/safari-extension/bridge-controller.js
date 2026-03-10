const extensionApi = globalThis.browser ?? globalThis.chrome;
const statusNode = document.getElementById('status');
const POLL_INTERVAL_MS = 1200;
const DEFAULT_TEST_URL = 'https://www.yelp.com/';

const state = {
  bridgeTabId: null,
  lastPollAt: null,
  lastResult: null,
  pollTimer: null,
  inFlight: false,
  nativePortConnected: false,
  nativePortMode: null,
};

let nativePort = null;
let nativePortRequestCounter = 0;
let nativePortReadyPromise = null;
const nativePortPendingRequests = new Map();

function setStatus(payload) {
  if (!statusNode) {
    return;
  }
  statusNode.textContent = JSON.stringify(payload, null, 2);
}

function isPromise(value) {
  return Boolean(value && typeof value.then === 'function');
}

function callApi(target, method, ...args) {
  return new Promise((resolve, reject) => {
    const fn = target?.[method];
    if (typeof fn !== 'function') {
      reject(new Error(`Missing API method: ${method}`));
      return;
    }

    try {
      const maybePromise = fn.call(target, ...args, result => {
        const lastError = extensionApi?.runtime?.lastError;
        if (lastError) {
          reject(new Error(lastError.message || String(lastError)));
          return;
        }
        resolve(result);
      });

      if (isPromise(maybePromise)) {
        maybePromise.then(resolve).catch(reject);
      }
    } catch (error) {
      reject(error);
    }
  });
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeUrl(url) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return DEFAULT_TEST_URL;
  }
  return url.trim();
}

function summarizeTab(tab) {
  if (!tab) {
    return null;
  }

  return {
    id: tab.id ?? null,
    active: tab.active === true,
    status: tab.status || 'unknown',
    title: tab.title || '',
    url: tab.url || tab.pendingUrl || '',
    windowId: tab.windowId ?? null,
  };
}

async function waitForTabComplete(tabId, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const tab = await callApi(extensionApi.tabs, 'get', tabId);
    if (tab?.status === 'complete') {
      return tab;
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for tab ${tabId} to finish loading`);
}

async function sendNativeMessage(message) {
  const sendNativeMessageFn = extensionApi.runtime?.sendNativeMessage;
  if (typeof sendNativeMessageFn === 'function') {
    const response = await new Promise((resolve, reject) => {
      const maybePromise = sendNativeMessageFn.call(extensionApi.runtime, message, response => {
        const lastError = extensionApi.runtime?.lastError;
        if (lastError) {
          reject(new Error(lastError.message || String(lastError)));
          return;
        }
        resolve(response);
      });

      if (isPromise(maybePromise)) {
        maybePromise.then(resolve).catch(reject);
      }
    });

    state.nativePortConnected = true;
    state.nativePortMode = 'sendNativeMessage';
    return response;
  }

  const response = await sendNativeMessageViaPort(message);
  state.nativePortConnected = true;
  state.nativePortMode = 'connectNative';
  return response;
}

function resetNativePort(errorMessage = 'native port disconnected') {
  if (nativePort) {
    try {
      nativePort.onMessage?.removeListener?.(handleNativePortMessage);
      nativePort.onDisconnect?.removeListener?.(handleNativePortDisconnect);
    } catch (_error) {
      // Ignore listener cleanup failures during disconnect.
    }
  }

  nativePort = null;
  nativePortReadyPromise = null;
  state.nativePortConnected = false;

  for (const { reject, timeoutId } of nativePortPendingRequests.values()) {
    clearTimeout(timeoutId);
    reject(new Error(errorMessage));
  }
  nativePortPendingRequests.clear();
}

function handleNativePortMessage(message) {
  const messageId = typeof message?.__aglitRequestId === 'string' ? message.__aglitRequestId : null;
  if (!messageId) {
    state.lastResult = {
      ok: false,
      error: 'Received native port response without request id',
    };
    setStatus(state);
    return;
  }

  const pending = nativePortPendingRequests.get(messageId);
  if (!pending) {
    return;
  }

  clearTimeout(pending.timeoutId);
  nativePortPendingRequests.delete(messageId);
  pending.resolve(message);
}

function handleNativePortDisconnect() {
  const lastError = extensionApi.runtime?.lastError;
  resetNativePort(lastError?.message || 'native port disconnected');
}

function ensureNativePort() {
  if (nativePort) {
    return Promise.resolve(nativePort);
  }

  if (nativePortReadyPromise) {
    return nativePortReadyPromise;
  }

  const connectNativeFn = extensionApi.runtime?.connectNative;
  if (typeof connectNativeFn !== 'function') {
    return Promise.reject(new Error('runtime.sendNativeMessage and runtime.connectNative are unavailable'));
  }

  nativePortReadyPromise = new Promise((resolve, reject) => {
    try {
      const port = connectNativeFn.call(extensionApi.runtime);
      if (!port || typeof port.postMessage !== 'function') {
        throw new Error('runtime.connectNative returned an invalid port');
      }

      nativePort = port;
      state.nativePortMode = 'connectNative';
      state.nativePortConnected = true;
      nativePort.onMessage?.addListener?.(handleNativePortMessage);
      nativePort.onDisconnect?.addListener?.(handleNativePortDisconnect);
      resolve(port);
    } catch (error) {
      nativePortReadyPromise = null;
      reject(error);
    }
  });

  return nativePortReadyPromise;
}

async function sendNativeMessageViaPort(message, timeoutMs = 8000) {
  const port = await ensureNativePort();
  const requestId = `native_${Date.now()}_${nativePortRequestCounter++}`;

  return await new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      nativePortPendingRequests.delete(requestId);
      reject(new Error(`Timed out waiting for native port response to ${message?.type || 'unknown'}`));
    }, timeoutMs);

    nativePortPendingRequests.set(requestId, {
      resolve,
      reject,
      timeoutId,
    });

    try {
      port.postMessage({
        ...message,
        __aglitRequestId: requestId,
      });
    } catch (error) {
      clearTimeout(timeoutId);
      nativePortPendingRequests.delete(requestId);
      reject(error);
    }
  });
}

async function openTab(payload) {
  const created = await callApi(extensionApi.tabs, 'create', {
    url: normalizeUrl(payload?.url),
    active: payload?.active === true,
  });
  const loaded = await waitForTabComplete(created.id);
  state.bridgeTabId = loaded.id ?? created.id ?? null;
  return {
    ok: true,
    tab: summarizeTab(loaded),
  };
}

async function executeScript(payload) {
  const tabId =
    typeof payload?.tabId === 'number'
      ? payload.tabId
      : typeof state.bridgeTabId === 'number'
        ? state.bridgeTabId
        : null;

  if (typeof tabId !== 'number') {
    return {
      ok: false,
      error: 'executeScript requires tabId',
    };
  }

  const expression =
    typeof payload?.expression === 'string' && payload.expression.trim().length > 0
      ? payload.expression
      : 'document.title';

  const results = await callApi(extensionApi.scripting, 'executeScript', {
    target: { tabId },
    func: code => {
      try {
        const value = globalThis.eval(code);
        return { ok: true, value };
      } catch (error) {
        return {
          ok: false,
          error: error?.message || String(error),
        };
      }
    },
    args: [expression],
  });

  const first = Array.isArray(results) ? results[0] : null;
  const tab = await callApi(extensionApi.tabs, 'get', tabId);
  return {
    ok: true,
    tab: summarizeTab(tab),
    execution: first?.result ?? null,
  };
}

async function captureVisibleTab() {
  const dataUrl = await callApi(extensionApi.tabs, 'captureVisibleTab');
  return {
    ok: true,
    dataUrlLength: typeof dataUrl === 'string' ? dataUrl.length : 0,
    prefix: typeof dataUrl === 'string' ? dataUrl.slice(0, 32) : '',
  };
}

async function listTabs() {
  const tabs = await callApi(extensionApi.tabs, 'query', {});
  return {
    ok: true,
    tabs: Array.isArray(tabs) ? tabs.map(summarizeTab).filter(Boolean) : [],
  };
}

async function executeCommand(command) {
  switch (command?.type) {
    case 'ping':
      return {
        ok: true,
        result: {
          pong: true,
          at: new Date().toISOString(),
          source: 'bridge-controller',
        },
      };
    case 'openTab':
      return {
        ok: true,
        result: await openTab(command.payload || {}),
      };
    case 'executeScript':
      return {
        ok: true,
        result: await executeScript(command.payload || {}),
      };
    case 'captureVisibleTab':
      return {
        ok: true,
        result: await captureVisibleTab(),
      };
    case 'listTabs':
      return {
        ok: true,
        result: await listTabs(),
      };
    default:
      return {
        ok: false,
        error: `Unsupported Safari bridge command: ${String(command?.type)}`,
      };
  }
}

async function pollOnce() {
  if (state.inFlight) {
    return;
  }

  state.inFlight = true;
  try {
    const response = await sendNativeMessage({ type: 'drainCommands', limit: 4 });
    state.lastPollAt = new Date().toISOString();
    const commands = Array.isArray(response?.commands)
      ? response.commands
      : Array.isArray(response?.result?.commands)
        ? response.result.commands
        : [];

    for (const command of commands) {
      const result = await executeCommand(command);
      state.lastResult = {
        id: command?.id || null,
        type: command?.type || 'unknown',
        ...result,
      };
      await sendNativeMessage({
        type: 'completeCommand',
        id: command.id,
        ok: Boolean(result.ok),
        result: Object.prototype.hasOwnProperty.call(result, 'result') ? result.result : null,
        error: typeof result.error === 'string' ? result.error : null,
      });
    }
  } catch (error) {
    state.lastResult = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    state.inFlight = false;
    setStatus({
      ready: true,
      href: location.href,
      bridgeTabId: state.bridgeTabId,
      lastPollAt: state.lastPollAt,
      lastResult: state.lastResult,
    });
  }
}

async function start() {
  setStatus({
    ready: false,
    href: location.href,
  });

  await pollOnce();
  state.pollTimer = globalThis.setInterval(() => {
    void pollOnce();
  }, POLL_INTERVAL_MS);
}

void start();
