const extensionApi = globalThis.browser ?? globalThis.chrome;

const BRIDGE_ALARM_NAME = 'aglitSafariBridgePoll';
const BRIDGE_POLL_PERIOD_MINUTES = 0.05;
const DEFAULT_TEST_URL = 'https://www.yelp.com/';

const state = {
  bridgeTabId: null,
  lastTabInfo: null,
  lastNativeResult: null,
  lastBridgePollAt: null,
  lastBridgeCommandResult: null,
  nativePortConnected: false,
  nativePortMode: null,
};

let nativePort = null;
let nativePortRequestCounter = 0;
let nativePortReadyPromise = null;
const nativePortPendingRequests = new Map();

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

function normalizeUrl(url) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return DEFAULT_TEST_URL;
  }
  return url.trim();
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
    try {
      const result = await new Promise((resolve, reject) => {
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

      state.nativePortMode = 'sendNativeMessage';
      state.nativePortConnected = true;
      return {
        ok: true,
        apiAvailable: true,
        mode: 'sendNativeMessage',
        result,
      };
    } catch (error) {
      return {
        ok: false,
        apiAvailable: true,
        mode: 'sendNativeMessage',
        error: error?.message || String(error),
      };
    }
  }

  try {
    const result = await sendNativeMessageViaPort(message);
    state.nativePortMode = 'connectNative';
    state.nativePortConnected = true;
    return {
      ok: true,
      apiAvailable: true,
      mode: 'connectNative',
      result,
    };
  } catch (error) {
    state.nativePortMode = 'connectNative';
    state.nativePortConnected = false;
    return {
      ok: false,
      apiAvailable: typeof extensionApi.runtime?.connectNative === 'function',
      mode: 'connectNative',
      error: error?.message || String(error),
    };
  }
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
    state.lastNativeResult = {
      ok: false,
      mode: 'connectNative',
      error: 'Received native port response without request id',
    };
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
    return Promise.reject(
      new Error(
        'runtime.sendNativeMessage and runtime.connectNative are unavailable in this Safari extension context'
      )
    );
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
      reject(
        new Error(`Timed out waiting for native port response to ${message?.type || 'unknown'}`)
      );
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
    windowId: typeof payload?.windowId === 'number' ? payload.windowId : undefined,
  });
  const loaded = await waitForTabComplete(created.id);
  state.bridgeTabId = loaded.id ?? created.id ?? null;
  state.lastTabInfo = summarizeTab(loaded);
  return {
    ok: true,
    tab: state.lastTabInfo,
  };
}

async function navigateTab(payload) {
  const tabId =
    typeof payload?.tabId === 'number'
      ? payload.tabId
      : typeof state.bridgeTabId === 'number'
        ? state.bridgeTabId
        : null;

  if (typeof tabId !== 'number') {
    return {
      ok: false,
      error: 'navigateTab requires tabId',
    };
  }

  const updated = await callApi(extensionApi.tabs, 'update', tabId, {
    url: normalizeUrl(payload?.url),
    active: payload?.active === true,
  });
  const loaded = await waitForTabComplete(updated.id ?? tabId);
  state.bridgeTabId = loaded.id ?? tabId;
  state.lastTabInfo = summarizeTab(loaded);
  return {
    ok: true,
    tab: state.lastTabInfo,
  };
}

async function listTabs() {
  const tabs = await callApi(extensionApi.tabs, 'query', {});
  return Array.isArray(tabs) ? tabs.map(summarizeTab).filter(Boolean) : [];
}

async function getPageInfo(payload) {
  const tabId =
    typeof payload?.tabId === 'number'
      ? payload.tabId
      : typeof state.bridgeTabId === 'number'
        ? state.bridgeTabId
        : null;

  if (typeof tabId !== 'number') {
    return {
      ok: false,
      error: 'getPageInfo requires tabId',
    };
  }

  const tab = await callApi(extensionApi.tabs, 'get', tabId);
  state.lastTabInfo = summarizeTab(tab);
  return {
    ok: true,
    tab: state.lastTabInfo,
  };
}

async function switchTab(payload) {
  const tabId =
    typeof payload?.tabId === 'number'
      ? payload.tabId
      : typeof state.bridgeTabId === 'number'
        ? state.bridgeTabId
        : null;

  if (typeof tabId !== 'number') {
    return {
      ok: false,
      error: 'switchTab requires tabId',
    };
  }

  const updated = await callApi(extensionApi.tabs, 'update', tabId, {
    active: true,
  });
  if (payload?.focusWindow === true && updated?.windowId) {
    await callApi(extensionApi.windows, 'update', updated.windowId, { focused: true });
  }
  state.bridgeTabId = updated?.id ?? tabId;
  state.lastTabInfo = summarizeTab(updated);
  return {
    ok: true,
    tab: state.lastTabInfo,
  };
}

async function closeTab(payload) {
  const tabId =
    typeof payload?.tabId === 'number'
      ? payload.tabId
      : typeof state.bridgeTabId === 'number'
        ? state.bridgeTabId
        : null;

  if (typeof tabId !== 'number') {
    return {
      ok: false,
      error: 'closeTab requires tabId',
    };
  }

  await callApi(extensionApi.tabs, 'remove', tabId);
  if (state.bridgeTabId === tabId) {
    state.bridgeTabId = null;
    state.lastTabInfo = null;
  }
  return {
    ok: true,
    closedTabId: tabId,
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
        // Controlled expressions come from the local desktop bridge.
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
  state.lastTabInfo = summarizeTab(tab);

  return {
    ok: true,
    tab: state.lastTabInfo,
    execution: first?.result ?? null,
  };
}

async function captureVisibleTab() {
  const captureFn = extensionApi.tabs?.captureVisibleTab;
  if (typeof captureFn !== 'function') {
    return {
      ok: false,
      apiAvailable: false,
      error: 'tabs.captureVisibleTab is unavailable in this Safari extension context',
    };
  }

  const dataUrl = await callApi(extensionApi.tabs, 'captureVisibleTab');
  return {
    ok: true,
    apiAvailable: true,
    dataUrl: typeof dataUrl === 'string' ? dataUrl : '',
    dataUrlLength: typeof dataUrl === 'string' ? dataUrl.length : 0,
    prefix: typeof dataUrl === 'string' ? dataUrl.slice(0, 32) : '',
  };
}

async function executeBridgeCommand(command) {
  const type = command?.type;
  const payload = command?.payload ?? {};

  switch (type) {
    case 'ping':
      return {
        ok: true,
        result: {
          pong: true,
          at: new Date().toISOString(),
        },
      };
    case 'listTabs':
      return {
        ok: true,
        result: {
          tabs: await listTabs(),
        },
      };
    case 'getPageInfo':
      return {
        ok: true,
        result: await getPageInfo(payload),
      };
    case 'openTab':
      return {
        ok: true,
        result: await openTab(payload),
      };
    case 'navigateTab':
      return {
        ok: true,
        result: await navigateTab(payload),
      };
    case 'switchTab':
      return {
        ok: true,
        result: await switchTab(payload),
      };
    case 'closeTab':
      return {
        ok: true,
        result: await closeTab(payload),
      };
    case 'executeScript':
      return {
        ok: true,
        result: await executeScript(payload),
      };
    case 'captureVisibleTab':
      return {
        ok: true,
        result: await captureVisibleTab(),
      };
    default:
      return {
        ok: false,
        error: `Unsupported Safari bridge command: ${String(type)}`,
      };
  }
}

async function completeBridgeCommand(commandId, payload) {
  const nativeResult = await sendNativeMessage({
    type: 'completeCommand',
    id: commandId,
    ...payload,
  });
  state.lastNativeResult = nativeResult;
  return nativeResult;
}

async function drainBridgeCommands() {
  const nativeResult = await sendNativeMessage({
    type: 'drainCommands',
    limit: 4,
  });
  state.lastNativeResult = nativeResult;
  state.lastBridgePollAt = new Date().toISOString();

  const commands = Array.isArray(nativeResult?.result?.commands)
    ? nativeResult.result.commands
    : Array.isArray(nativeResult?.commands)
      ? nativeResult.commands
      : [];

  for (const command of commands) {
    const commandId = typeof command?.id === 'string' ? command.id : '';
    if (!commandId) {
      continue;
    }

    try {
      const execution = await executeBridgeCommand(command);
      state.lastBridgeCommandResult = {
        id: commandId,
        type: command?.type || 'unknown',
        ...execution,
      };
      await completeBridgeCommand(commandId, execution);
    } catch (error) {
      const failure = {
        ok: false,
        error: error?.message || String(error),
      };
      state.lastBridgeCommandResult = {
        id: commandId,
        type: command?.type || 'unknown',
        ...failure,
      };
      await completeBridgeCommand(commandId, failure);
    }
  }
}

function getStatePayload() {
  return {
    ok: true,
    bridgeTabId: state.bridgeTabId,
    tab: state.lastTabInfo,
    lastNativeResult: state.lastNativeResult,
    lastBridgePollAt: state.lastBridgePollAt,
    lastBridgeCommandResult: state.lastBridgeCommandResult,
    nativePortConnected: state.nativePortConnected,
    nativePortMode: state.nativePortMode,
  };
}

function scheduleBridgeAlarm() {
  if (!extensionApi.alarms?.create) {
    return;
  }

  try {
    extensionApi.alarms.create(BRIDGE_ALARM_NAME, {
      periodInMinutes: BRIDGE_POLL_PERIOD_MINUTES,
    });
  } catch (_error) {
    // Ignore alarm registration failures and rely on direct runtime messages.
  }
}

if (extensionApi.runtime?.onMessage?.addListener) {
  extensionApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'getState') {
      sendResponse(getStatePayload());
      return false;
    }

    if (message?.type === 'nativePing') {
      void sendNativeMessage({ type: 'ping' }).then(result => {
        state.lastNativeResult = result;
        sendResponse(result);
      });
      return true;
    }

    sendResponse({
      ok: false,
      error: `Unknown message type: ${String(message?.type)}`,
    });
    return false;
  });
}

if (extensionApi.tabs?.onRemoved?.addListener) {
  extensionApi.tabs.onRemoved.addListener(tabId => {
    if (tabId === state.bridgeTabId) {
      state.bridgeTabId = null;
      state.lastTabInfo = null;
    }
  });
}

if (extensionApi.alarms?.onAlarm?.addListener) {
  extensionApi.alarms.onAlarm.addListener(alarm => {
    if (alarm?.name === BRIDGE_ALARM_NAME) {
      void drainBridgeCommands().catch(() => {});
    }
  });
}

if (extensionApi.runtime?.onInstalled?.addListener) {
  extensionApi.runtime.onInstalled.addListener(() => {
    scheduleBridgeAlarm();
  });
}

if (extensionApi.runtime?.onStartup?.addListener) {
  extensionApi.runtime.onStartup.addListener(() => {
    scheduleBridgeAlarm();
    void drainBridgeCommands().catch(() => {});
  });
}

scheduleBridgeAlarm();
