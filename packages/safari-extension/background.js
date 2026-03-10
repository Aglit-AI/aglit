const extensionApi = globalThis.browser ?? globalThis.chrome;

const state = {
  testTabId: null,
  tabUrl: null,
  lastTabInfo: null,
  lastInteractionResult: null,
  lastNetworkResult: null,
  lastExecuteScriptResult: null,
  lastScreenshotResult: null,
  networkLogs: [],
  lastNativeResult: null,
};

const TEST_URL = 'https://example.com/?aglitSafari=1';
const MAX_NETWORK_LOGS = 200;

function runtimeSendResponse(sendResponse, payload) {
  try {
    sendResponse(payload);
  } catch (_error) {
    // Ignore late reply failures from the popup.
  }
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

async function waitForTabComplete(tabId, timeoutMs = 15000) {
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

function normalizeRequestedTestUrl(url) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return TEST_URL;
  }
  return url.trim();
}

async function ensureUsableTestTab(requestedUrl) {
  const normalizedUrl = normalizeRequestedTestUrl(requestedUrl);
  if (typeof state.testTabId === 'number') {
    try {
      const existing = await callApi(extensionApi.tabs, 'get', state.testTabId);
      const existingUrl = existing?.url || existing?.pendingUrl || '';
      if (existing?.id && (!normalizedUrl || existingUrl === normalizedUrl)) {
        return existing;
      }
    } catch (_error) {
      state.testTabId = null;
    }
  }

  const tab = await callApi(extensionApi.tabs, 'create', {
    url: normalizedUrl,
    active: false,
  });
  state.testTabId = tab?.id ?? null;
  state.tabUrl = tab?.url ?? normalizedUrl;
  const loadedTab = await waitForTabComplete(state.testTabId);
  state.lastTabInfo = summarizeTab(loadedTab);
  return loadedTab;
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

function pushNetworkEntry(entry) {
  state.networkLogs.push(entry);
  if (state.networkLogs.length > MAX_NETWORK_LOGS) {
    state.networkLogs.shift();
  }
}

async function sendMessageToTab(tabId, message) {
  return await callApi(extensionApi.tabs, 'sendMessage', tabId, message);
}

async function sendNativeMessage(message) {
  const sendNativeMessageFn = extensionApi.runtime?.sendNativeMessage;
  if (typeof sendNativeMessageFn !== 'function') {
    return {
      ok: false,
      apiAvailable: false,
      error: 'runtime.sendNativeMessage is unavailable in this Safari extension context',
    };
  }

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

    return {
      ok: true,
      apiAvailable: true,
      result,
    };
  } catch (error) {
    return {
      ok: false,
      apiAvailable: true,
      error: error?.message || String(error),
    };
  }
}

async function executeFunctionInTab(tabId, func, args = []) {
  if (!extensionApi.scripting || typeof extensionApi.scripting.executeScript !== 'function') {
    return {
      ok: false,
      apiAvailable: false,
      error: 'scripting.executeScript is unavailable in this Safari extension context',
    };
  }

  try {
    const results = await callApi(extensionApi.scripting, 'executeScript', {
      target: { tabId },
      func,
      args,
    });
    const first = Array.isArray(results) ? results[0] : null;
    return {
      ok: true,
      apiAvailable: true,
      result: first?.result ?? null,
      raw: results ?? null,
    };
  } catch (error) {
    return {
      ok: false,
      apiAvailable: true,
      error: error?.message || String(error),
    };
  }
}

function runInteractionTestInPage() {
  const HARNESS_ROOT_ID = 'aglit-safari-root';
  const HARNESS_INPUT_ID = 'aglit-safari-input';
  const HARNESS_BUTTON_ID = 'aglit-safari-button';
  const interactionEvents = [];

  function getHarnessElements() {
    let root = document.getElementById(HARNESS_ROOT_ID);
    let input = document.getElementById(HARNESS_INPUT_ID);
    let button = document.getElementById(HARNESS_BUTTON_ID);

    if (root && input && button) {
      return { root, input, button };
    }

    root = document.createElement('div');
    root.id = HARNESS_ROOT_ID;
    root.style.position = 'fixed';
    root.style.left = '12px';
    root.style.top = '12px';
    root.style.zIndex = '2147483647';
    root.style.padding = '12px';
    root.style.background = '#111827';
    root.style.color = '#f9fafb';
    root.style.fontFamily = 'Menlo, monospace';
    root.style.fontSize = '12px';
    root.style.border = '1px solid #374151';
    root.style.borderRadius = '8px';
    root.style.boxShadow = '0 8px 24px rgba(0,0,0,0.25)';

    const title = document.createElement('div');
    title.textContent = 'Aglit Safari Harness';
    title.style.marginBottom = '8px';
    title.style.fontWeight = '700';

    input = document.createElement('input');
    input.id = HARNESS_INPUT_ID;
    input.type = 'text';
    input.placeholder = 'background typing target';
    input.style.width = '260px';
    input.style.display = 'block';
    input.style.marginBottom = '8px';

    button = document.createElement('button');
    button.id = HARNESS_BUTTON_ID;
    button.type = 'button';
    button.textContent = 'Click target';

    root.appendChild(title);
    root.appendChild(input);
    root.appendChild(button);
    (document.body || document.documentElement).appendChild(root);

    return { root, input, button };
  }

  function recordInteractionEvent(eventType, event, extra = {}) {
    interactionEvents.push({
      eventType,
      isTrusted: event?.isTrusted === true,
      hasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
      activeElement:
        document.activeElement && 'id' in document.activeElement
          ? document.activeElement.id || document.activeElement.tagName
          : null,
      value: extra.value ?? null,
      key: extra.key ?? null,
      timestamp: new Date().toISOString(),
    });
  }

  const { input, button } = getHarnessElements();

  input.addEventListener('focus', event => recordInteractionEvent('focus', event), { once: false });
  input.addEventListener(
    'input',
    event => recordInteractionEvent('input', event, { value: input.value }),
    { once: false }
  );
  input.addEventListener(
    'change',
    event => recordInteractionEvent('change', event, { value: input.value }),
    { once: false }
  );
  input.addEventListener(
    'keydown',
    event => recordInteractionEvent('keydown', event, { key: event.key, value: input.value }),
    { once: false }
  );
  button.addEventListener('click', event => recordInteractionEvent('click', event), {
    once: false,
  });

  input.focus();
  input.value = '';
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', bubbles: true }));
  input.value = 'typed from extension in a background tab';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));

  return {
    ok: true,
    backgroundSignal: {
      hasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
      hidden: document.hidden,
    },
    finalValue: input.value,
    eventCount: interactionEvents.length,
    events: interactionEvents,
  };
}

async function runNetworkTestInPage(fetchUrl, xhrUrl) {
  const observedEntries = [];

  function record(entry) {
    observedEntries.push({
      ...entry,
      observedAt: new Date().toISOString(),
      pageVisibilityState: document.visibilityState,
      pageHasFocus: document.hasFocus(),
    });
  }

  const originalFetch = window.fetch.bind(window);
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  window.fetch = async function patchedFetch(input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    const method = (init && init.method) || (typeof input === 'object' && input?.method) || 'GET';
    record({ kind: 'fetch:start', method, url });

    try {
      const response = await originalFetch(input, init);
      record({
        kind: 'fetch:complete',
        method,
        url: response.url || url,
        status: response.status,
        ok: response.ok,
      });
      return response;
    } catch (error) {
      record({
        kind: 'fetch:error',
        method,
        url,
        error: error?.message || String(error),
      });
      throw error;
    }
  };

  XMLHttpRequest.prototype.open = function patchedOpen(method, url) {
    this.__aglitSafariMethod = method || 'GET';
    this.__aglitSafariUrl = url || '';
    return originalOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function patchedSend(body) {
    record({
      kind: 'xhr:start',
      method: this.__aglitSafariMethod || 'GET',
      url: this.__aglitSafariUrl || '',
    });

    this.addEventListener('load', () => {
      record({
        kind: 'xhr:complete',
        method: this.__aglitSafariMethod || 'GET',
        url: this.responseURL || this.__aglitSafariUrl || '',
        status: this.status,
        ok: this.status >= 200 && this.status < 400,
      });
    });

    this.addEventListener('error', () => {
      record({
        kind: 'xhr:error',
        method: this.__aglitSafariMethod || 'GET',
        url: this.responseURL || this.__aglitSafariUrl || '',
      });
    });

    return originalSend.call(this, body);
  };

  const result = {
    ok: true,
    detail: {
      fetchOk: false,
      fetchStatus: null,
      xhrStatus: null,
      errors: [],
    },
    pageState: {
      hasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
      hidden: document.hidden,
    },
    observedEntries,
  };

  try {
    const response = await window.fetch(fetchUrl, {
      method: 'GET',
      cache: 'no-store',
    });
    result.detail.fetchOk = response.ok;
    result.detail.fetchStatus = response.status;
  } catch (error) {
    result.detail.errors.push(error?.message || String(error));
  }

  try {
    const xhrStatus = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', xhrUrl, true);
      xhr.onload = () => resolve(xhr.status);
      xhr.onerror = () => reject(new Error('XHR failed'));
      xhr.send();
    });
    result.detail.xhrStatus = xhrStatus;
  } catch (error) {
    result.detail.errors.push(error?.message || String(error));
  }

  window.fetch = originalFetch;
  XMLHttpRequest.prototype.open = originalOpen;
  XMLHttpRequest.prototype.send = originalSend;

  return result;
}

async function handleCreateBackgroundTab(requestedUrl) {
  const tab = await ensureUsableTestTab(requestedUrl);
  state.lastTabInfo = summarizeTab(tab);
  return {
    ok: true,
    tab: state.lastTabInfo,
  };
}

async function handleRunInteractionTest(requestedUrl) {
  const tab = await ensureUsableTestTab(requestedUrl);
  const execution = await executeFunctionInTab(tab.id, runInteractionTestInPage);
  state.lastInteractionResult = execution.ok ? execution.result : execution;
  state.lastTabInfo = summarizeTab(await callApi(extensionApi.tabs, 'get', tab.id));
  return {
    ok: execution.ok,
    tab: state.lastTabInfo,
    interaction: state.lastInteractionResult,
  };
}

async function handleRunNetworkTest(requestedUrl, probeBaseUrl) {
  const tab = await ensureUsableTestTab(requestedUrl);
  const beforeCount = state.networkLogs.length;
  const requestId = `req_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const defaultProbeUrl = extensionApi.runtime?.getURL
    ? extensionApi.runtime.getURL('probe.json')
    : requestedUrl || TEST_URL;
  const fetchUrl = new URL(probeBaseUrl || defaultProbeUrl);
  fetchUrl.searchParams.set('aglitSafariFetch', requestId);
  fetchUrl.searchParams.set('t', String(Date.now()));

  const xhrUrl = new URL(probeBaseUrl || defaultProbeUrl);
  xhrUrl.searchParams.set('aglitSafariXhr', requestId);
  xhrUrl.searchParams.set('t', String(Date.now() + 1));

  const execution = await executeFunctionInTab(tab.id, runNetworkTestInPage, [
    fetchUrl.toString(),
    xhrUrl.toString(),
  ]);
  await delay(750);
  const newEntries = state.networkLogs.slice(beforeCount);
  state.lastNetworkResult = {
    ...(execution.ok ? execution.result : execution),
    observedEntries:
      newEntries.length > 0
        ? newEntries
        : execution.ok
          ? execution.result?.observedEntries || []
          : [],
  };
  state.lastTabInfo = summarizeTab(await callApi(extensionApi.tabs, 'get', tab.id));
  return {
    ok: execution.ok,
    tab: state.lastTabInfo,
    network: state.lastNetworkResult,
  };
}

async function executeScriptInTab(tabId, expression) {
  if (!extensionApi.scripting || typeof extensionApi.scripting.executeScript !== 'function') {
    return {
      ok: false,
      error: 'scripting.executeScript is unavailable in this Safari extension context',
      apiAvailable: false,
    };
  }

  try {
    const results = await callApi(extensionApi.scripting, 'executeScript', {
      target: { tabId },
      func: code => {
        try {
          // Intentionally evaluates controlled test input from the local harness.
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
    return {
      ok: true,
      apiAvailable: true,
      result: first?.result ?? null,
      raw: results ?? null,
    };
  } catch (error) {
    return {
      ok: false,
      apiAvailable: true,
      error: error?.message || String(error),
    };
  }
}

async function handleExecuteScript(requestedUrl, expression) {
  const tab = await ensureUsableTestTab(requestedUrl);
  const result = await executeScriptInTab(tab.id, expression);
  state.lastExecuteScriptResult = result;
  state.lastTabInfo = summarizeTab(await callApi(extensionApi.tabs, 'get', tab.id));
  return {
    ok: true,
    tab: state.lastTabInfo,
    execution: result,
  };
}

async function handleCaptureVisibleTab() {
  const captureFn = extensionApi.tabs?.captureVisibleTab;
  if (typeof captureFn !== 'function') {
    const unsupported = {
      ok: false,
      apiAvailable: false,
      error: 'tabs.captureVisibleTab is unavailable in this Safari extension context',
    };
    state.lastScreenshotResult = unsupported;
    return unsupported;
  }

  try {
    const dataUrl = await callApi(extensionApi.tabs, 'captureVisibleTab');
    const success = {
      ok: true,
      apiAvailable: true,
      dataUrlLength: typeof dataUrl === 'string' ? dataUrl.length : 0,
      prefix: typeof dataUrl === 'string' ? dataUrl.slice(0, 32) : '',
    };
    state.lastScreenshotResult = success;
    return success;
  } catch (error) {
    const failure = {
      ok: false,
      apiAvailable: true,
      error: error?.message || String(error),
    };
    state.lastScreenshotResult = failure;
    return failure;
  }
}

async function handleNativePing() {
  const nativeResult = await sendNativeMessage({
    type: 'ping',
    sentAt: new Date().toISOString(),
  });
  state.lastNativeResult = nativeResult;
  return nativeResult;
}

function getStatePayload() {
  return {
    ok: true,
    testTabId: state.testTabId,
    tab: state.lastTabInfo,
    lastInteractionResult: state.lastInteractionResult,
    lastNetworkResult: state.lastNetworkResult,
    lastExecuteScriptResult: state.lastExecuteScriptResult,
    lastScreenshotResult: state.lastScreenshotResult,
    lastNativeResult: state.lastNativeResult,
    networkLogs: state.networkLogs,
  };
}

extensionApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const type = message?.type;

  if (type === 'networkLog') {
    pushNetworkEntry({
      ...message.entry,
      tabId: sender?.tab?.id ?? message.entry?.tabId ?? null,
      recordedAt: new Date().toISOString(),
    });
    runtimeSendResponse(sendResponse, { ok: true });
    return false;
  }

  if (type === 'clearNetworkLogs') {
    state.networkLogs = [];
    state.lastNetworkResult = null;
    runtimeSendResponse(sendResponse, { ok: true });
    return false;
  }

  const action = (async () => {
    switch (type) {
      case 'ping':
        return {
          ok: true,
          pageTitle: 'background',
          pageUrl: 'extension-background',
        };
      case 'createBackgroundTab':
        return await handleCreateBackgroundTab(message?.url);
      case 'runInteractionTest':
        return await handleRunInteractionTest(message?.url);
      case 'runNetworkTest':
        return await handleRunNetworkTest(message?.url, message?.probeBaseUrl);
      case 'executeScript':
        return await handleExecuteScript(message?.url, message?.expression);
      case 'captureVisibleTab':
        return await handleCaptureVisibleTab();
      case 'nativePing':
        return await handleNativePing();
      case 'getState':
        return getStatePayload();
      default:
        return {
          ok: false,
          error: `Unknown message type: ${String(type)}`,
        };
    }
  })();

  action
    .then(result => runtimeSendResponse(sendResponse, result))
    .catch(error => {
      runtimeSendResponse(sendResponse, {
        ok: false,
        error: error?.message || String(error),
      });
    });

  return true;
});

extensionApi.tabs.onRemoved.addListener(tabId => {
  if (tabId === state.testTabId) {
    state.testTabId = null;
    state.tabUrl = null;
    state.lastTabInfo = null;
  }
});
