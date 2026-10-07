import './native-host-profile.js';
import './credential-autofill.js';
import './generated-app-password.js';

const state = {
  attachedTabIds: new Set(), // Per-tab debugger tracking (replaces single attachedTabId)
  debuggerReadyTabIds: new Set(), // Attachment is not proof that domain initialization succeeded.
  lastAttachedTabId: null,
  indicatorTabIds: new Set(), // Tabs currently showing the browser-action indicator
  recordingIndicatorTabIds: new Set(), // Tabs with persistent recording indicators
  networkLogs: [],
  maxNetworkLogs: 500,
  downloads: new Map(), // Map<downloadId, {streamId, url, fileName, startTime, status}>
  networkPolicies: new Map(), // Map<tabId, string[]>
  networkPolicyRuleIds: new Map(), // Map<tabId, number[]>
  userScripts: [],
  scriptsLoaded: false,
  scriptRuns: new Map(), // Map<tabId, { url, ranStart: Set<string>, ranIdle: Set<string> }>
  userScriptsSupported:
    typeof chrome !== 'undefined' &&
    !!(chrome.userScripts && typeof chrome.userScripts.register === 'function'),
  userScriptsEnabled:
    typeof chrome !== 'undefined' &&
    !!(chrome.userScripts && typeof chrome.userScripts.register === 'function'),
  userScriptsRegistered: 0,
  userScriptsLastError: null,
  userScriptsConfigured: false,
  actionRecording: null,
};
let nextNetworkPolicyRuleId = 1;

const SCRIPT_STORAGE_KEY = 'aglitUserScripts';
const SCRIPT_BADGE_COLOR = '#2563EB';
const DEBUGGER_IDLE_MS = 15000;
const DEBUGGER_CONNECTION_TIMEOUT_MS = 5000;
const DEBUGGER_COMMAND_TIMEOUT_MS = 15000;
const SCRIPT_EXECUTION_TIMEOUT_MS = 12000;
const NATIVE_MESSAGE_TIMEOUT_DEFAULT_MS = 8000;
const NATIVE_MESSAGE_TIMEOUT_MAX_MS = 120000;
const TAB_MESSAGE_TIMEOUT_MS = 1500;
const debuggerDetachReasons = new Map();
const debuggerDetachTimers = new Map(); // Map<tabId, timer> for per-tab idle detach
const debuggerConnectionPromises = new Map(); // Native attach/detach callbacks still in flight.
const debuggerOperationLocks = new Map(); // Map<tabId, Promise<void>> for per-tab debugger action serialization
const debuggerActionLocks = new Map(); // Map<tabId, Promise<void>> for per-tab debugger command sequencing
const debuggerActiveOperationCounts = new Map(); // Map<tabId, number> active debugger operations
const fileInputOperationLocks = new Map(); // Map<tabId, Promise<void>> for per-tab file input sequencing
const fileInputActiveOperationCounts = new Map(); // Map<tabId, number> file inputs inside their critical section
const NATIVE_SERIAL_QUEUE_MAX_DEPTH = 64;
const NATIVE_SERIALIZED_MESSAGE_TYPES = new Set([
  'openTab',
  'navigateTab',
  'closeTab',
  'switchTab',
  'setNetworkPolicy',
]);
const nativeMessageSerialTails = new Map();
let nativeMessageSerialQueueDepth = 0;

function withTimeout(promise, timeoutMs, timeoutMessage) {
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) {
    return promise;
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    Promise.resolve(promise)
      .then(value => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(error => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
  });
}

function clampNativeMessageTimeout(timeoutMs) {
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) {
    return NATIVE_MESSAGE_TIMEOUT_DEFAULT_MS;
  }
  return Math.min(Math.max(Math.floor(timeoutMs), 500), NATIVE_MESSAGE_TIMEOUT_MAX_MS);
}

function resolveNativeMessageTimeoutMs(message) {
  const type = typeof message?.type === 'string' ? message.type : '';
  const requestedTimeoutMs =
    typeof message?.timeoutMs === 'number' && Number.isFinite(message.timeoutMs)
      ? Math.max(message.timeoutMs, 0)
      : null;

  switch (type) {
    case 'ping':
    case 'status':
      return 2000;
    case 'captureScreenshot':
      return requestedTimeoutMs !== null
        ? clampNativeMessageTimeout(requestedTimeoutMs + 1000)
        : 8000;
    case 'executeScript':
    case 'evalRuntime':
      if (requestedTimeoutMs !== null) {
        return clampNativeMessageTimeout(requestedTimeoutMs);
      }
      return 12000;
    case 'setFileInputFiles':
      if (requestedTimeoutMs !== null) {
        return clampNativeMessageTimeout(requestedTimeoutMs + 3000);
      }
      return 22000;
    case 'dispatchMouseClick':
    case 'dispatchMouseWheel':
    case 'insertText':
    case 'dispatchKeyEvent':
    case 'sendDebuggerCommand':
      if (requestedTimeoutMs !== null) {
        return clampNativeMessageTimeout(requestedTimeoutMs + 20000);
      }
      return 30000;
    case 'download':
      return 28000;
    case 'openTab':
    case 'navigateTab':
      if (requestedTimeoutMs !== null) {
        return clampNativeMessageTimeout(requestedTimeoutMs + 2000);
      }
      return 16000;
    default:
      return NATIVE_MESSAGE_TIMEOUT_DEFAULT_MS;
  }
}

function postNativeMessage(port, payload) {
  if (!port) {
    return;
  }
  try {
    port.postMessage(payload);
  } catch (error) {
    const message = error?.message || String(error);
    console.warn('[Aglit] Failed to post native response:', message);
  }
}

function fireAndForget(promise, label) {
  Promise.resolve(promise).catch(error => {
    const message = error?.message || String(error);
    console.warn(`[Aglit] ${label} failed:`, message);
  });
}

function shouldSerializeNativeMessage(message) {
  const type = typeof message?.type === 'string' ? message.type : '';
  return NATIVE_SERIALIZED_MESSAGE_TYPES.has(type);
}

async function runNativeMessage(message, handler) {
  const deadlineAt = Date.now() + resolveNativeMessageTimeoutMs(message);
  const runIfCurrent = () => {
    if (Date.now() >= deadlineAt) {
      throw new Error('Native message expired while waiting for its tab; no action was started.');
    }
    return handler();
  };
  if (!shouldSerializeNativeMessage(message)) {
    return runIfCurrent();
  }

  if (nativeMessageSerialQueueDepth >= NATIVE_SERIAL_QUEUE_MAX_DEPTH) {
    throw new Error('Extension message queue is busy; retry shortly.');
  }

  nativeMessageSerialQueueDepth += 1;
  // Navigation and close affect only their explicit target. Opening a background
  // tab has no existing target to serialize; focus and network policy remain global.
  const key =
    message.type === 'openTab' && message.active === false
      ? Symbol('openTab')
      : (message.type === 'navigateTab' || message.type === 'closeTab') &&
          Number.isInteger(message.tabId)
        ? `tab:${message.tabId}`
        : 'browser';
  const previous = nativeMessageSerialTails.get(key) || Promise.resolve();
  const run = previous.catch(() => undefined).then(runIfCurrent);
  const tail = run.catch(() => undefined);
  nativeMessageSerialTails.set(key, tail);

  try {
    return await run;
  } finally {
    nativeMessageSerialQueueDepth = Math.max(0, nativeMessageSerialQueueDepth - 1);
    if (nativeMessageSerialTails.get(key) === tail) {
      nativeMessageSerialTails.delete(key);
    }
  }
}

function pushNetworkLog(entry) {
  state.networkLogs.push(entry);
  if (state.networkLogs.length > state.maxNetworkLogs) {
    state.networkLogs.shift();
  }
}

function getActiveTab() {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(tabs[0] || null);
    });
  });
}

function getMostRecentAttachedTabId() {
  const attachedTabIds = Array.from(state.attachedTabIds.values()).filter(tabId =>
    Number.isInteger(tabId)
  );
  if (attachedTabIds.length > 0) {
    return attachedTabIds[attachedTabIds.length - 1];
  }
  return Number.isInteger(state.lastAttachedTabId) ? state.lastAttachedTabId : null;
}

function getTabById(tabId) {
  return new Promise((resolve, reject) => {
    chrome.tabs.get(tabId, tab => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(tab || null);
    });
  });
}

const patternCache = new Map();

function buildScriptId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `script_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function normalizePatternList(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  return list
    .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(entry => entry.length > 0);
}

function supportsUserScripts() {
  const supported =
    typeof chrome !== 'undefined' &&
    !!(chrome.userScripts && typeof chrome.userScripts.register === 'function');
  state.userScriptsSupported = supported;
  return supported;
}

function probeUserScriptsSupport() {
  return new Promise(resolve => {
    if (!chrome?.userScripts || typeof chrome.userScripts.getScripts !== 'function') {
      resolve({
        supported: false,
        error: 'User scripts API unavailable in this extension context.',
      });
      return;
    }

    chrome.userScripts.getScripts({}, scripts => {
      const err = chrome.runtime.lastError;
      if (err) {
        resolve({
          supported: false,
          error: err.message || 'User scripts are unavailable in this extension context.',
        });
        return;
      }
      resolve({ supported: true, count: Array.isArray(scripts) ? scripts.length : 0 });
    });
  });
}

function markUserScriptsDisabled(message) {
  state.userScriptsEnabled = false;
  state.userScriptsRegistered = 0;
  state.userScriptsConfigured = false;
  if (message) {
    state.userScriptsLastError = message;
  }
}

function shouldUseUserScripts() {
  return (
    supportsUserScripts() && state.userScriptsEnabled === true && state.userScriptsRegistered > 0
  );
}

function normalizeUserScriptMatches(list) {
  const normalized = normalizePatternList(list);
  const expanded = [];
  for (const pattern of normalized) {
    if (pattern === '<all_urls>') {
      expanded.push('*://*/*');
    } else {
      expanded.push(pattern);
    }
  }
  return expanded;
}

function compileWildcardPattern(pattern) {
  if (patternCache.has(pattern)) {
    return patternCache.get(pattern);
  }
  // Match literal chunks instead of compiling wildcards into a backtracking regex.
  // Navigation URLs can be large; matching must never block the service worker.
  const parts = pattern.split('*');
  const prefix = parts[0];
  const suffix = parts.length > 1 ? parts[parts.length - 1] : '';
  const matcher = {
    test(value) {
      if (parts.length === 1) return value === prefix;
      if (!value.startsWith(prefix) || !value.endsWith(suffix)) return false;
      let cursor = prefix.length;
      const end = value.length - suffix.length;
      if (cursor > end) return false;
      for (let index = 1; index < parts.length - 1; index += 1) {
        const part = parts[index];
        if (!part) continue;
        const found = value.indexOf(part, cursor);
        if (found < 0 || found + part.length > end) return false;
        cursor = found + part.length;
      }
      return true;
    },
  };
  patternCache.set(pattern, matcher);
  return matcher;
}

function normalizeAllowedOrigins(rawOrigins) {
  if (!Array.isArray(rawOrigins)) {
    return [];
  }
  const normalized = [];
  const seen = new Set();
  for (const entry of rawOrigins) {
    if (typeof entry !== 'string') {
      continue;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const lowered = trimmed.toLowerCase();
    if (seen.has(lowered)) {
      continue;
    }
    seen.add(lowered);
    normalized.push(lowered);
  }
  return normalized;
}

function escapeRegexLiteral(value) {
  return String(value || '').replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
}

function patternToRegexFilter(pattern) {
  const normalized = String(pattern || '')
    .trim()
    .toLowerCase();
  if (!normalized || normalized === '<all_urls>') {
    return '^https?://';
  }

  let regex = '^';
  for (let index = 0; index < normalized.length; index += 1) {
    const nextPair = normalized.slice(index, index + 2);
    if (nextPair === ':*') {
      regex += '(?::[0-9]+)?';
      index += 1;
      continue;
    }
    const char = normalized[index];
    if (char === '*') {
      regex += '.*';
      continue;
    }
    regex += escapeRegexLiteral(char);
  }

  if (!normalized.includes('*')) {
    regex += '(?:$|[/?#].*)';
  } else if (!regex.endsWith('.*')) {
    regex += '$';
  }

  return regex;
}

async function updateTabScopedNetRequestRules(ops) {
  if (!chrome.declarativeNetRequest) {
    throw new Error('declarativeNetRequest is not available in this extension context');
  }

  if (typeof chrome.declarativeNetRequest.updateSessionRules === 'function') {
    await new Promise((resolve, reject) => {
      chrome.declarativeNetRequest.updateSessionRules(ops, () => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve();
      });
    });
    return;
  }

  if (typeof chrome.declarativeNetRequest.updateDynamicRules === 'function') {
    await new Promise((resolve, reject) => {
      chrome.declarativeNetRequest.updateDynamicRules(ops, () => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve();
      });
    });
    return;
  }

  throw new Error(
    'No supported declarativeNetRequest update API is available in this extension context'
  );
}

async function applyNetworkPolicyRulesForTab(tabId, allowedOrigins) {
  const previousRuleIds = state.networkPolicyRuleIds.get(tabId) || [];
  if (!allowedOrigins || allowedOrigins.length === 0) {
    if (previousRuleIds.length === 0) {
      return;
    }
    await updateTabScopedNetRequestRules({
      removeRuleIds: previousRuleIds,
    });
    state.networkPolicyRuleIds.delete(tabId);
    return;
  }

  const allowedRules = [];
  const newRuleIds = [];
  for (const allowed of allowedOrigins) {
    const regexFilter = patternToRegexFilter(allowed);
    if (!regexFilter) {
      continue;
    }
    const ruleId = nextNetworkPolicyRuleId++;
    allowedRules.push({
      id: ruleId,
      priority: 100,
      action: { type: 'allow' },
      condition: {
        regexFilter,
        tabIds: [tabId],
      },
    });
    newRuleIds.push(ruleId);
  }

  const blockRuleId = nextNetworkPolicyRuleId++;
  const blockRule = {
    id: blockRuleId,
    priority: 10,
    action: { type: 'block' },
    condition: {
      regexFilter: '^https?://',
      tabIds: [tabId],
    },
  };

  const rulesToAdd = [...allowedRules, blockRule];
  newRuleIds.push(blockRuleId);

  if (rulesToAdd.length === 1) {
    return;
  }

  await updateTabScopedNetRequestRules({
    removeRuleIds: previousRuleIds,
    addRules: rulesToAdd,
  });

  state.networkPolicyRuleIds.set(tabId, newRuleIds);
}

function isRequestAllowedByNetworkPolicy(url, allowedOrigins) {
  if (!allowedOrigins || allowedOrigins.length === 0) {
    return true;
  }
  if (!url || typeof url !== 'string') {
    return false;
  }
  if (
    url.startsWith('about:') ||
    url.startsWith('data:') ||
    url.startsWith('blob:') ||
    url.startsWith('file:') ||
    url.startsWith('chrome:') ||
    url.startsWith('chrome-extension:')
  ) {
    return true;
  }

  let parsedOrigin = '';
  try {
    const parsedUrl = new URL(url);
    parsedOrigin = `${parsedUrl.protocol}//${parsedUrl.hostname}${
      parsedUrl.port ? `:${parsedUrl.port}` : ''
    }`;
  } catch {
    return false;
  }

  for (const allowedPattern of allowedOrigins) {
    const pattern = String(allowedPattern || '').trim();
    if (!pattern) {
      continue;
    }
    const patternsToTest = [pattern];
    if (pattern.includes(':*')) {
      patternsToTest.push(pattern.replace(':*', ''));
    }

    for (const candidate of patternsToTest) {
      if (candidate.includes('*')) {
        let testRegex;
        try {
          testRegex = compileWildcardPattern(candidate);
        } catch {
          continue;
        }
        if (testRegex.test(url) || (parsedOrigin && testRegex.test(parsedOrigin))) {
          return true;
        }
        continue;
      }
      if (parsedOrigin === candidate || url.startsWith(candidate)) {
        return true;
      }
    }
  }

  return false;
}

function urlMatchesPattern(url, pattern) {
  if (!pattern) {
    return false;
  }
  if (pattern === '<all_urls>') {
    return true;
  }
  try {
    return compileWildcardPattern(pattern).test(url);
  } catch {
    return false;
  }
}

function scriptMatchesUrl(script, url) {
  const includes = normalizePatternList(script.matches);
  if (includes.length === 0) {
    return false;
  }
  const excludes = normalizePatternList(script.excludeMatches);
  if (excludes.some(pattern => urlMatchesPattern(url, pattern))) {
    return false;
  }
  return includes.some(pattern => urlMatchesPattern(url, pattern));
}

function normalizeRunAt(runAt) {
  return runAt === 'document_start' ? 'document_start' : 'document_idle';
}

function logUserScriptEvent(event) {
  const ports = getConnectedNativePorts();
  if (ports.length === 0) {
    return;
  }
  for (const port of ports) {
    try {
      port.postMessage({
        type: 'userScriptLog',
        timestamp: Date.now(),
        ...event,
      });
    } catch (error) {
      console.warn('[Aglit] Failed to send user script log:', error?.message || error);
    }
  }
}

const SHARED_SCRIPT_REQUEST_TIMEOUT_MS = 10000;
const CREATE_WEB_TOOL_TASK_REQUEST_TIMEOUT_MS = 120000;
const sharedScriptRequests = new Map();
const nativeHostDirectRequests = new Map();
let sharedScriptsHydrated = false;
let sharedScriptsHydrating = null;
let userScriptRegistrationTail = Promise.resolve();
const UPLOAD_FETCH_TIMEOUT_MS = 30000;
const ACTION_RECORDING_SCREENSHOT_MAX_TOTAL_CHARS = 500000;
const ACTION_RECORDING_SCREENSHOT_MAX_EDGE_PX = 480;
const ACTION_RECORDING_SCREENSHOT_JPEG_QUALITY = 35;
const ACTION_RECORDING_SCREENSHOT_FLUSH_TIMEOUT_MS = 1500;

function describeDebuggerException(details) {
  if (!details) {
    return 'unknown error';
  }
  const description =
    details.exception?.description ||
    (typeof details.exception?.value === 'string' ? details.exception.value : '') ||
    '';
  const text = details.text || '';
  if (description && description !== 'undefined') {
    return description;
  }
  if (text && text !== 'Uncaught') {
    return text;
  }
  return description || text || 'unknown error';
}

function buildUserScriptSource(script, stage) {
  if (!script?.code) {
    return '';
  }
  if (stage !== 'document_idle') {
    return script.code;
  }
  const shouldObserve = script.observeDom !== false;
  return `(() => {
  const scriptId = ${JSON.stringify(script.id)};
  const storeKey = '__aglitUserScripts';
  const store = window[storeKey] || (window[storeKey] = {});
  const run = async () => {
    ${script.code}
  };
  const runSafely = () => run().catch(error => ({
    __aglit_error: true,
    message: error?.message || String(error),
    stack: error?.stack || null,
  }));
  const registerObserver = () => {
    if (!${shouldObserve} || store[scriptId]?.observer) {
      return;
    }
    let pending = false;
    const schedule = () => {
      if (pending) return;
      pending = true;
      setTimeout(async () => {
        pending = false;
        await runSafely();
      }, 200);
    };
    const observer = new MutationObserver(() => schedule());
    const target = document.documentElement || document.body;
    if (target) {
      observer.observe(target, { childList: true, subtree: true, characterData: true });
      store[scriptId] = { observer, schedule };
    }
  };
  const start = async () => {
    registerObserver();
    return await runSafely();
  };
  if (document.readyState === 'complete' || document.body) {
    return start();
  }
  return new Promise(resolve => {
    const onReady = () => {
      start().then(resolve);
    };
    window.addEventListener('load', onReady, { once: true });
  });
})()`;
}

function buildUserScriptRegistration(script) {
  const runAt = normalizeRunAt(script?.runAt);
  const source = buildUserScriptSource(script, runAt);
  return {
    id: script.id,
    matches: normalizeUserScriptMatches(script.matches),
    excludeMatches: normalizeUserScriptMatches(script.excludeMatches),
    runAt,
    allFrames: true,
    world: 'USER_SCRIPT',
    js: [{ code: `${source}\n//# sourceURL=aglit-user-script:${script.name || script.id}` }],
  };
}

function registerUserScripts(scripts) {
  return new Promise((resolve, reject) => {
    chrome.userScripts.register(scripts, () => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve();
    });
  });
}

function configureUserScriptsWorld() {
  if (!supportsUserScripts() || state.userScriptsConfigured) {
    return Promise.resolve();
  }

  return new Promise(resolve => {
    chrome.userScripts.configureWorld(
      {
        csp: "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      },
      () => {
        const err = chrome.runtime.lastError;
        if (err) {
          const message = err.message || 'Failed to configure user script world';
          console.warn('[Aglit] Failed to configure user script world:', message);
          if (message.toLowerCase().includes('user scripts')) {
            markUserScriptsDisabled(
              'User scripts are disabled in Chrome. Enable "Allow user scripts" or Developer mode.'
            );
          } else {
            state.userScriptsLastError = message;
          }
        } else {
          state.userScriptsConfigured = true;
          state.userScriptsEnabled = true;
        }
        resolve();
      }
    );
  });
}

async function registerUserScriptsWithFallback(scripts) {
  try {
    await configureUserScriptsWorld();
    await registerUserScripts(scripts);
    return;
  } catch (error) {
    const message = error?.message || '';
    if (!scripts.some(script => Object.prototype.hasOwnProperty.call(script, 'world'))) {
      throw error;
    }
    if (!message.includes('world') && !message.includes('Invalid')) {
      throw error;
    }
    const stripped = scripts.map(({ world, ...rest }) => rest);
    await registerUserScripts(stripped);
  }
}

function unregisterAllUserScripts() {
  return new Promise(resolve => {
    chrome.userScripts.unregister({}, () => resolve());
  });
}

function getRegisteredUserScriptCount() {
  return new Promise(resolve => {
    chrome.userScripts.getScripts({}, scripts => {
      const err = chrome.runtime.lastError;
      if (err) {
        const message = err.message || 'Failed to read user scripts';
        console.warn('[Aglit] Failed to read user scripts:', message);
        if (message.toLowerCase().includes('user scripts')) {
          markUserScriptsDisabled(
            'User scripts are disabled in Chrome. Enable "Allow user scripts" or Developer mode.'
          );
        } else {
          state.userScriptsLastError = message;
        }
        resolve(0);
        return;
      }
      resolve(Array.isArray(scripts) ? scripts.length : 0);
    });
  });
}

async function executeScriptViaDebugger(tabId, expression, options = {}) {
  const returnByValue = options.returnByValue === true;
  // Script callers already own their action lane where required. Share the
  // debugger operation lease so fallback evaluation cannot detach a concurrent
  // capture or input operation, or race an existing idle-detach timer.
  return withDebugger(tabId, () =>
    sendDebuggerCommand(tabId, 'Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue,
      allowUnsafeEvalBlockedByCSP: true,
    })
  );
}

async function executeScriptViaDebuggerWithResult(tabId, expression) {
  try {
    const result = await executeScriptViaDebugger(tabId, expression, { returnByValue: true });
    if (result?.exceptionDetails) {
      return {
        ok: false,
        error: describeDebuggerException(result.exceptionDetails),
      };
    }
    const remote = result?.result;
    if (!remote || typeof remote.type !== 'string') {
      return {
        ok: false,
        error: 'Runtime.evaluate returned no remote object; script outcome is unknown.',
      };
    }
    if (remote.type === 'undefined') {
      return { ok: true, result: undefined };
    }
    if (Object.prototype.hasOwnProperty.call(remote, 'value')) {
      return { ok: true, result: remote.value };
    }
    if (Object.prototype.hasOwnProperty.call(remote, 'unserializableValue')) {
      return { ok: true, result: remote.unserializableValue };
    }
    return {
      ok: false,
      error: 'Runtime.evaluate returned no value by value; script outcome is unknown.',
    };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

async function executeScriptWithFallback(tabId, code, deadlineAt) {
  const shouldRetryWithDebugger = message => {
    if (!message || typeof message !== 'string') {
      return false;
    }
    const normalized = message.toLowerCase();
    return (
      normalized.includes('unsafe-eval') ||
      normalized.includes('cannot access contents of the page') ||
      normalized.includes('cannot access a chrome-extension:// url') ||
      normalized.includes('extension manifest must request permission') ||
      normalized.includes('trustedscript') ||
      normalized.includes('trusted type')
    );
  };

  try {
    const results = await executeScriptInTab(tabId, code, { deadlineAt });
    const first = Array.isArray(results) ? results[0] : null;
    if (!first || typeof first !== 'object') {
      // No completion evidence: the script may already have produced side effects.
      // Do not replay it through another execution API.
      return {
        ok: false,
        error: 'Chrome scripting returned no frame evaluation result; script outcome is unknown.',
      };
    }
    // Chrome permits an absent result property for an evaluated undefined value.
    const payload = first.result;
    if (payload && payload.__aglit_error) {
      const message = payload.message || 'Script execution failed';
      if (!shouldRetryWithDebugger(message)) {
        return { ok: false, error: message };
      }
      const debuggerResult = await executeScriptViaDebuggerWithResult(tabId, code);
      if (debuggerResult.ok) {
        return { ok: true, result: debuggerResult.result, method: 'debugger' };
      }
      return {
        ok: false,
        error: debuggerResult.error || message || 'Script execution failed',
      };
    }
    return { ok: true, result: payload, method: 'scripting' };
  } catch (error) {
    const message = error?.message || String(error);
    // A scripting deadline does not cancel Chrome's injected script. Its side
    // effects may already have run, so only pre-execution failures can fall back.
    if (!shouldRetryWithDebugger(message)) {
      return { ok: false, error: message || 'Script execution failed' };
    }
    const debuggerResult = await executeScriptViaDebuggerWithResult(tabId, code);
    if (debuggerResult.ok) {
      return { ok: true, result: debuggerResult.result, method: 'debugger' };
    }
    return {
      ok: false,
      error: debuggerResult.error || message || 'Script execution failed',
    };
  }
}

async function executeUserScriptViaDebugger(tabId, expression) {
  const wrapped = `(async () => {
    try {
      const value = await (${expression});
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        message: error?.message || String(error),
        stack: error?.stack || null,
      };
    }
  })()`;

  const result = await executeScriptViaDebugger(tabId, wrapped, { returnByValue: true });
  if (result?.exceptionDetails) {
    return { ok: false, message: describeDebuggerException(result.exceptionDetails) };
  }

  const payload = result?.result?.value;
  if (!payload || typeof payload !== 'object') {
    return { ok: false, message: 'Debugger returned no result' };
  }

  return payload;
}

async function performUserScriptRegistrationSync(scripts) {
  if (!supportsUserScripts()) {
    return;
  }
  await configureUserScriptsWorld();
  if (state.userScriptsConfigured === true) {
    state.userScriptsEnabled = true;
  }
  const enabledScripts = scripts.filter(script => script?.enabled !== false);
  const registrations = enabledScripts
    .map(buildUserScriptRegistration)
    .filter(entry => entry && entry.matches.length > 0 && entry.js?.[0]?.code);
  try {
    await unregisterAllUserScripts();
    if (registrations.length > 0) {
      await registerUserScriptsWithFallback(registrations);
    }
    const registeredCount = await getRegisteredUserScriptCount();
    state.userScriptsRegistered = registeredCount;
    if (registrations.length > 0 && registeredCount === 0) {
      state.userScriptsLastError = 'User scripts did not register';
    } else if (state.userScriptsEnabled !== false) {
      state.userScriptsLastError = null;
    }
  } catch (error) {
    const message = error?.message || String(error);
    console.warn('[Aglit] Failed to register user scripts:', message);
    state.userScriptsRegistered = 0;
    if (typeof message === 'string' && message.toLowerCase().includes('user scripts')) {
      state.userScriptsEnabled = false;
      state.userScriptsConfigured = false;
      state.userScriptsLastError =
        'User scripts are disabled in Chrome. Enable "Allow User Scripts" or Developer mode.';
    } else {
      if (state.userScriptsConfigured === true) {
        state.userScriptsEnabled = true;
      }
      state.userScriptsLastError = message;
    }
  }
}

function syncUserScriptRegistrations(scripts) {
  const scriptsSnapshot = Array.isArray(scripts) ? scripts.slice() : [];
  const run = userScriptRegistrationTail
    .catch(() => undefined)
    .then(() => performUserScriptRegistrationSync(scriptsSnapshot));
  userScriptRegistrationTail = run.catch(() => undefined);
  return run;
}

function buildSharedScriptRequestId() {
  return `ext_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
}

function sendNativeHostDirectRequest(
  type,
  payload = {},
  timeoutMs = SHARED_SCRIPT_REQUEST_TIMEOUT_MS
) {
  return new Promise(resolve => {
    const nativePort = getPrimaryNativePort();
    if (!nativePort) {
      resolve({ ok: false, error: 'native_host_unavailable' });
      return;
    }
    const requestId = buildSharedScriptRequestId();
    const timeoutId = setTimeout(() => {
      if (nativeHostDirectRequests.has(requestId)) {
        nativeHostDirectRequests.delete(requestId);
      }
      resolve({ ok: false, error: 'native_host_timeout' });
    }, timeoutMs);

    nativeHostDirectRequests.set(requestId, response => {
      clearTimeout(timeoutId);
      resolve(response || { ok: false, error: 'native_host_error' });
    });

    try {
      nativePort.postMessage({ type, requestId, ...payload });
    } catch (error) {
      clearTimeout(timeoutId);
      nativeHostDirectRequests.delete(requestId);
      resolve({ ok: false, error: error?.message || 'native_host_post_failed' });
      connectToNativeHost();
    }
  });
}

function sendSharedScriptRequest(type, payload = {}) {
  return new Promise(resolve => {
    const nativePort = getPrimaryNativePort();
    if (!nativePort) {
      resolve({ ok: false, error: 'native_host_unavailable' });
      return;
    }
    const requestId = buildSharedScriptRequestId();
    const timeoutId = setTimeout(() => {
      if (sharedScriptRequests.has(requestId)) {
        sharedScriptRequests.delete(requestId);
      }
      resolve({ ok: false, error: 'native_host_timeout' });
    }, SHARED_SCRIPT_REQUEST_TIMEOUT_MS);

    sharedScriptRequests.set(requestId, response => {
      clearTimeout(timeoutId);
      resolve(response || { ok: false, error: 'native_host_error' });
    });

    try {
      nativePort.postMessage({ type, requestId, ...payload });
    } catch (error) {
      clearTimeout(timeoutId);
      sharedScriptRequests.delete(requestId);
      resolve({ ok: false, error: error?.message || 'native_host_post_failed' });
      connectToNativeHost();
    }
  });
}

function shouldRetryFileUploadViaNativeFetch(attempts) {
  if (!Array.isArray(attempts) || attempts.length === 0) {
    return false;
  }
  return attempts.every(attempt => {
    const errorText = String(attempt?.error || '').toLowerCase();
    return attempt?.ok !== true && errorText.includes('"message":"not allowed"');
  });
}

function normalizePreparedUploadFiles(preparedFiles) {
  if (!Array.isArray(preparedFiles)) {
    return [];
  }
  return preparedFiles
    .map(file => ({
      url: typeof file?.url === 'string' ? file.url : '',
      fileName:
        typeof file?.fileName === 'string' && file.fileName.trim()
          ? file.fileName.trim()
          : 'upload.bin',
      mimeType:
        typeof file?.mimeType === 'string' && file.mimeType.trim()
          ? file.mimeType.trim()
          : 'application/octet-stream',
    }))
    .filter(file => file.url);
}

async function injectUploadFilesViaNativeFetch(tabId, selector, preparedFiles) {
  const files = normalizePreparedUploadFiles(preparedFiles);
  if (files.length === 0) {
    return { ok: false, error: 'native_upload_prepare_failed' };
  }

  const code = `async () => {
    const selector = ${JSON.stringify(selector)};
    const files = ${JSON.stringify(files)};
    const timeoutMs = ${UPLOAD_FETCH_TIMEOUT_MS};
    const input = document.querySelector(selector);
    if (!input) {
      return { ok: false, error: 'File input not found for selector: ' + selector };
    }
    if (String(input.tagName || '').toUpperCase() !== 'INPUT' || String(input.type || '').toLowerCase() !== 'file') {
      return { ok: false, error: 'Resolved element is not an input[type=file]' };
    }
    if (files.length > 1 && !input.multiple && !input.webkitdirectory) {
      return { ok: false, error: 'Input does not accept multiple files' };
    }

    const loadFile = async fileInfo => {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const response = await fetch(fileInfo.url, {
          method: 'GET',
          cache: 'no-store',
          signal: controller ? controller.signal : undefined,
        });
        if (!response.ok) {
          throw new Error('Fetch failed with status ' + response.status);
        }
        const blob = await response.blob();
        return new File([blob], fileInfo.fileName, {
          type: fileInfo.mimeType || blob.type || 'application/octet-stream',
          lastModified: Date.now(),
        });
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    };

    const dataTransfer = new DataTransfer();
    for (const fileInfo of files) {
      dataTransfer.items.add(await loadFile(fileInfo));
    }

    input.files = dataTransfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      fileCount: input.files.length,
      fileNames: Array.from(input.files).map(file => file.name),
    };
  }`;

  const result = await executeScriptWithFallback(tabId, code);
  if (!result?.ok) {
    return { ok: false, error: result?.error || 'native_fetch_injection_failed' };
  }
  if (result?.result?.ok === true) {
    return result.result;
  }
  return { ok: false, error: result?.result?.error || 'native_fetch_injection_failed' };
}

async function hydrateScriptsFromSharedStore(localScripts) {
  if (sharedScriptsHydrated || sharedScriptsHydrating) {
    return;
  }
  if (!getPrimaryNativePort()) {
    return;
  }

  sharedScriptsHydrating = (async () => {
    const response = await sendSharedScriptRequest('sharedScripts:list');
    const remoteScripts = Array.isArray(response?.scripts) ? response.scripts : [];

    if (remoteScripts.length > 0) {
      sharedScriptsHydrated = true;
      if (JSON.stringify(remoteScripts) !== JSON.stringify(localScripts || [])) {
        await updateScriptCache(remoteScripts, { skipSharedSync: true });
      }
    } else if (Array.isArray(localScripts) && localScripts.length > 0) {
      await sendSharedScriptRequest('sharedScripts:replace', { scripts: localScripts });
      sharedScriptsHydrated = true;
    } else if (response?.ok === true) {
      sharedScriptsHydrated = true;
    }
  })();

  try {
    await sharedScriptsHydrating;
  } finally {
    sharedScriptsHydrating = null;
  }
}

function readScriptsFromStorage() {
  return new Promise(resolve => {
    chrome.storage.local.get({ [SCRIPT_STORAGE_KEY]: [] }, result => {
      const scripts = Array.isArray(result[SCRIPT_STORAGE_KEY]) ? result[SCRIPT_STORAGE_KEY] : [];
      resolve(scripts);
    });
  });
}

async function ensureScriptsLoaded() {
  if (state.scriptsLoaded) {
    return state.userScripts;
  }
  const scripts = await readScriptsFromStorage();
  state.userScripts = scripts;
  state.scriptsLoaded = true;
  await syncUserScriptRegistrations(state.userScripts);
  await hydrateScriptsFromSharedStore(state.userScripts);
  return scripts;
}

function writeScriptsToStorage(scripts) {
  return new Promise(resolve => {
    chrome.storage.local.set({ [SCRIPT_STORAGE_KEY]: scripts }, () => resolve());
  });
}

async function updateScriptCache(scripts, options = {}) {
  state.userScripts = scripts;
  state.scriptsLoaded = true;
  await writeScriptsToStorage(scripts);
  await syncUserScriptRegistrations(state.userScripts);
  if (options.skipSharedSync) {
    return;
  }
  await sendSharedScriptRequest('sharedScripts:replace', { scripts });
}

function isRestrictedUrl(url) {
  if (typeof url !== 'string') {
    return true;
  }
  const normalized = url.trim().toLowerCase();
  return (
    !normalized ||
    normalized.startsWith('chrome://') ||
    normalized.startsWith('edge://') ||
    normalized.startsWith('chrome-extension://') ||
    normalized.startsWith('about:')
  );
}

function isNavigationBlockedUrl(url) {
  if (typeof url !== 'string') {
    return true;
  }
  const normalized = url.trim().toLowerCase();
  return (
    !normalized ||
    normalized.startsWith('chrome://') ||
    normalized.startsWith('edge://') ||
    normalized.startsWith('chrome-extension://')
  );
}

function isHashOnlyNavigation(currentUrl, targetUrl) {
  if (typeof currentUrl !== 'string' || typeof targetUrl !== 'string') {
    return false;
  }
  try {
    const current = new URL(currentUrl);
    const target = new URL(targetUrl);
    if (
      current.protocol !== target.protocol ||
      current.host !== target.host ||
      current.pathname !== target.pathname ||
      current.search !== target.search
    ) {
      return false;
    }
    return current.hash !== target.hash;
  } catch {
    return false;
  }
}

function buildActionRecordingId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `rec_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
}

function clampRecordingString(value, maxChars = 500) {
  if (typeof value !== 'string') {
    return value;
  }
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}...[truncated ${value.length - maxChars} chars]`;
}

function sanitizeRecordingValue(value, depth = 0) {
  if (depth > 4) {
    return null;
  }
  if (typeof value === 'string') {
    return clampRecordingString(value);
  }
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'undefined'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map(entry => sanitizeRecordingValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = sanitizeRecordingValue(entry, depth + 1);
    }
    return out;
  }
  return String(value);
}

function toIsoTimestamp(ms) {
  return new Date(ms).toISOString();
}

function getActionRecordingTrackedTabIds(recording) {
  if (!recording?.trackedTabIds || !(recording.trackedTabIds instanceof Set)) {
    return [];
  }
  return Array.from(recording.trackedTabIds.values()).filter(tabId => Number.isInteger(tabId));
}

function appendActionRecordingEvent(recording, eventInput) {
  if (!recording?.active) {
    return null;
  }
  if (recording.events.length >= recording.maxEvents) {
    return null;
  }

  const tabId = Number(eventInput?.tabId);
  if (!Number.isInteger(tabId)) {
    return null;
  }

  const now =
    typeof eventInput?.timestamp === 'number' && Number.isFinite(eventInput.timestamp)
      ? eventInput.timestamp
      : Date.now();

  const eventType =
    typeof eventInput?.eventType === 'string' && eventInput.eventType.length > 0
      ? eventInput.eventType
      : 'unknown';
  const url =
    typeof eventInput?.url === 'string' && eventInput.url.length > 0 ? eventInput.url : '';
  const title =
    typeof eventInput?.title === 'string' && eventInput.title.length > 0 ? eventInput.title : '';

  const eventRecord = {
    sequence: recording.nextSequence++,
    timestamp: now,
    timestampIso: toIsoTimestamp(now),
    eventType,
    tabId,
    url: clampRecordingString(url, 1000),
    title: clampRecordingString(title, 300),
    details: sanitizeRecordingValue(eventInput?.details || {}),
  };

  recording.events.push(eventRecord);
  return eventRecord;
}

function canCaptureActionRecordingScreenshot(recording, eventRecord) {
  if (!recording?.captureScreenshots || !eventRecord) {
    return false;
  }
  const remainingChars =
    (recording.screenshotMaxTotalChars || 0) - (recording.screenshotCharsUsed || 0);
  return remainingChars > 2048;
}

async function captureDebuggerScreenshot(tabId, params, remainingBudget) {
  const deadline = Date.now() + DEBUGGER_COMMAND_TIMEOUT_MS;
  const budget =
    remainingBudget ||
    (() => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Screenshot deadline exceeded');
      return remaining;
    });
  try {
    return await sendDebuggerCommand(tabId, 'Page.captureScreenshot', params, budget());
  } catch (error) {
    // Some Chrome versions reject view capture outright. Surface capture is still
    // scoped to this debugger target and does not activate its tab or window.
    if (
      params.fromSurface !== false ||
      !/Only screenshots from surface are allowed/i.test(error?.message || String(error))
    ) {
      throw error;
    }
    return await sendDebuggerCommand(
      tabId,
      'Page.captureScreenshot',
      { ...params, fromSurface: true },
      budget()
    );
  }
}

async function captureActionRecordingScreenshotDataUrl(tabId) {
  if (!Number.isInteger(tabId)) {
    return null;
  }

  const activeOps = debuggerActiveOperationCounts.get(tabId) || 0;
  const tabBusy =
    activeOps > 0 || debuggerActionLocks.has(tabId) || fileInputOperationLocks.has(tabId);
  if (tabBusy) {
    return null;
  }

  try {
    const result = await withTabDebuggerActionLock(tabId, () =>
      withDebugger(tabId, async () => {
        await sendDebuggerCommand(tabId, 'Page.enable');
        const metrics = await sendDebuggerCommand(tabId, 'Page.getLayoutMetrics').catch(() => null);
        const viewport = metrics?.cssLayoutViewport || null;

        const captureParams = {
          format: 'jpeg',
          quality: ACTION_RECORDING_SCREENSHOT_JPEG_QUALITY,
          fromSurface: false,
        };

        const viewportWidth = Number(viewport?.clientWidth);
        const viewportHeight = Number(viewport?.clientHeight);
        if (
          Number.isFinite(viewportWidth) &&
          viewportWidth > 2 &&
          Number.isFinite(viewportHeight) &&
          viewportHeight > 2
        ) {
          const maxEdge = Math.max(64, ACTION_RECORDING_SCREENSHOT_MAX_EDGE_PX);
          const scale = Math.max(
            0.1,
            Math.min(1, maxEdge / Math.max(viewportWidth, viewportHeight))
          );
          captureParams.clip = {
            x: 0,
            y: 0,
            width: Math.max(1, Math.floor(viewportWidth)),
            height: Math.max(1, Math.floor(viewportHeight)),
            scale,
          };
        }

        return await captureDebuggerScreenshot(tabId, captureParams);
      })
    );

    if (typeof result?.data === 'string' && result.data.length > 0) {
      return `data:image/jpeg;base64,${result.data}`;
    }
  } catch {
    // Best-effort only.
  }

  return null;
}

function queueActionRecordingScreenshot(recording, eventRecord, tabId) {
  if (!canCaptureActionRecordingScreenshot(recording, eventRecord)) {
    return;
  }

  const task = (async () => {
    const screenshotDataUrl = await captureActionRecordingScreenshotDataUrl(tabId);
    if (!screenshotDataUrl) {
      return;
    }

    const remainingChars =
      (recording.screenshotMaxTotalChars || 0) - (recording.screenshotCharsUsed || 0);
    if (screenshotDataUrl.length > remainingChars) {
      recording.captureScreenshots = false;
      return;
    }

    if (
      !eventRecord.details ||
      typeof eventRecord.details !== 'object' ||
      Array.isArray(eventRecord.details)
    ) {
      eventRecord.details = {};
    }
    eventRecord.details.backgroundScreenshotDataUrl = screenshotDataUrl;
    eventRecord.details.backgroundScreenshotCapturedAt = toIsoTimestamp(Date.now());
    recording.screenshotCharsUsed = (recording.screenshotCharsUsed || 0) + screenshotDataUrl.length;
  })();

  if (recording.pendingScreenshotTasks instanceof Set) {
    recording.pendingScreenshotTasks.add(task);
    task
      .finally(() => {
        recording.pendingScreenshotTasks.delete(task);
      })
      .catch(() => undefined);
  }
}

async function flushPendingActionRecordingScreenshots(recording) {
  if (
    !(recording?.pendingScreenshotTasks instanceof Set) ||
    recording.pendingScreenshotTasks.size === 0
  ) {
    return;
  }

  const pending = Array.from(recording.pendingScreenshotTasks.values());
  await Promise.race([
    Promise.allSettled(pending),
    new Promise(resolve => setTimeout(resolve, ACTION_RECORDING_SCREENSHOT_FLUSH_TIMEOUT_MS)),
  ]);
}

function sendTabMessage(tabId, message, timeoutMs = TAB_MESSAGE_TIMEOUT_MS) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ ok: false, error: `Tab message timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    try {
      chrome.tabs.sendMessage(tabId, message, response => {
        const err = chrome.runtime.lastError;
        if (err) {
          finish({ ok: false, error: err.message || 'Failed to message tab' });
          return;
        }
        finish(response || { ok: true });
      });
    } catch (error) {
      finish({ ok: false, error: error?.message || String(error) });
    }
  });
}

function shouldShowBrowserActionIndicator(message) {
  const messageType = message?.type;
  if (typeof messageType !== 'string' || messageType.trim().length === 0) {
    return false;
  }
  switch (messageType) {
    case 'executeScript':
      return message?.controlIndicatorMutation === true;
    case 'structuredDomAction':
      return message?.action === 'type' || message?.action === 'click';
    case 'sendDebuggerCommand':
      return /^(Input\.dispatch|Input\.insertText|Page\.navigate$|DOM\.(set|remove|focus|scrollIntoViewIfNeeded))/.test(
        message?.method || ''
      );
    case 'setFileInputFiles':
    case 'navigateTab':
    case 'dispatchMouseClick':
    case 'dispatchMouseWheel':
    case 'insertText':
    case 'dispatchKeyEvent':
      return true;
    default:
      return false;
  }
}

function normalizeTabId(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }
  return null;
}

function toDisplayName(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const collapsed = trimmed.replace(/[_-]+/g, ' ');
  const words = collapsed
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1));
  const out = words.join(' ').trim();
  return out ? out.slice(0, 64) : null;
}

function resolveIndicatorControllerName(message) {
  const directCandidates = [message?.controllerName, message?.agentName, message?.agentDisplayName];
  for (const candidate of directCandidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim().slice(0, 64);
    }
  }

  const fromId = toDisplayName(message?.agentId);
  if (fromId) {
    return fromId;
  }

  return 'Aglit';
}

function shouldSuppressBrowserActionIndicator(message) {
  return message?.suppressControlIndicator === true || message?.suppress_control_indicator === true;
}

async function resolveIndicatorTabId(message) {
  const explicitTabId = normalizeTabId(message?.tabId);
  if (explicitTabId !== null) {
    return explicitTabId;
  }

  // Do not infer from active tab: this can show indicators on unrelated user tabs
  // when callers omit tabId.
  return null;
}

async function sendBrowserActionIndicator(tabId, command, labelText) {
  if (!Number.isInteger(tabId)) {
    return;
  }

  const message = {
    type: 'aglit:browserActionIndicator',
    command,
    ...(typeof labelText === 'string' && labelText.trim().length > 0
      ? { labelText: labelText.trim().slice(0, 128) }
      : {}),
  };
  const firstAttempt = await sendTabMessage(tabId, message, 200);
  if (firstAttempt?.ok) {
    return;
  }

  // Missing stop/reset acknowledgements must not trigger another script injection.
  if (command !== 'start') return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-script.js'],
    });
  } catch {
    return;
  }

  await sendTabMessage(tabId, message, 200);
}

async function resetBrowserActionIndicators(exceptTabId = null) {
  const candidateTabIds = Array.from(state.indicatorTabIds).filter(tabId =>
    Number.isInteger(tabId)
  );
  if (candidateTabIds.length === 0) {
    return;
  }

  await Promise.all(
    candidateTabIds.map(async tabId => {
      if (Number.isInteger(exceptTabId) && tabId === exceptTabId) {
        return;
      }
      if (state.recordingIndicatorTabIds.has(tabId)) {
        return;
      }
      await sendBrowserActionIndicator(tabId, 'reset').catch(() => undefined);
      state.indicatorTabIds.delete(tabId);
    })
  );
}

async function withBrowserActionIndicator(message, handler) {
  if (!shouldShowBrowserActionIndicator(message)) {
    return await handler();
  }
  if (shouldSuppressBrowserActionIndicator(message)) {
    return await handler();
  }

  const tabId = await resolveIndicatorTabId(message);
  if (!Number.isInteger(tabId)) {
    return await handler();
  }

  const labelText = `${resolveIndicatorControllerName(message)} is controlling this tab`;
  await resetBrowserActionIndicators(tabId).catch(() => undefined);
  await sendBrowserActionIndicator(tabId, 'start', labelText).catch(() => undefined);
  state.indicatorTabIds.add(tabId);
  try {
    return await handler();
  } finally {
    await sendBrowserActionIndicator(tabId, 'stop').catch(() => undefined);
  }
}

async function ensureRecorderScriptReady(tabId) {
  const pingResult = await sendTabMessage(tabId, { type: 'ping' });
  if (pingResult?.ok) {
    return true;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-script.js'],
    });
  } catch {
    // Best effort; the page may still already have the content script loaded.
  }

  const retryPing = await sendTabMessage(tabId, { type: 'ping' });
  return retryPing?.ok === true;
}

async function startRecorderForTab(tabId, recording) {
  const ready = await ensureRecorderScriptReady(tabId);
  if (!ready) {
    return { ok: false, error: 'Content script unavailable for recording' };
  }
  return await sendTabMessage(tabId, {
    type: 'aglit:startActionRecorder',
    recordingId: recording.recordingId,
    maxEvents: recording.maxEvents,
  });
}

async function stopRecorderForTab(tabId) {
  return await sendTabMessage(tabId, { type: 'aglit:stopActionRecorder' });
}

function getRecordingIndicatorLabel(message) {
  const name = resolveIndicatorControllerName(message);
  return `${name} is recording your actions`;
}

async function ensureRecordingIndicatorForTab(tabId, labelText) {
  if (!Number.isInteger(tabId)) {
    return;
  }
  await sendBrowserActionIndicator(tabId, 'start', labelText).catch(() => undefined);
  state.recordingIndicatorTabIds.add(tabId);
  state.indicatorTabIds.add(tabId);
}

async function clearRecordingIndicatorForTab(tabId) {
  if (!Number.isInteger(tabId)) {
    return;
  }
  await sendBrowserActionIndicator(tabId, 'stop').catch(() => undefined);
  state.recordingIndicatorTabIds.delete(tabId);
  if (!state.recordingIndicatorTabIds.has(tabId)) {
    state.indicatorTabIds.delete(tabId);
  }
}

function getActionRecordingStatus() {
  const recording = state.actionRecording;
  if (!recording?.active) {
    return {
      ok: true,
      recordingActive: false,
      recordingId: null,
      recordingName: null,
      startedAt: null,
      trackedTabIds: [],
      recordedActionCount: 0,
    };
  }
  return {
    ok: true,
    recordingActive: true,
    recordingId: recording.recordingId,
    recordingName: recording.recordingName,
    startedAt: toIsoTimestamp(recording.startedAtMs),
    trackedTabIds: getActionRecordingTrackedTabIds(recording),
    recordedActionCount: recording.events.length,
    primaryTabId: recording.primaryTabId,
  };
}

async function handleStartActionRecording(message) {
  if (state.actionRecording?.active) {
    return {
      ok: false,
      error: 'A browser action recording is already active.',
      recordingId: state.actionRecording.recordingId,
    };
  }

  let targetTab = null;
  if (message?.tabId && Number.isInteger(message.tabId)) {
    targetTab = await getTabById(message.tabId).catch(() => null);
  } else {
    const attachedTabId = getMostRecentAttachedTabId();
    if (Number.isInteger(attachedTabId)) {
      targetTab = await getTabById(attachedTabId).catch(() => null);
    }
    if (!targetTab) {
      targetTab = await getActiveTab().catch(() => null);
    }
  }

  if (!targetTab || !targetTab.id) {
    return { ok: false, error: 'No tab found to start action recording.' };
  }

  const targetUrl = targetTab.url || targetTab.pendingUrl || '';
  if (isRestrictedUrl(targetUrl)) {
    return {
      ok: false,
      error: 'Cannot record actions on restricted browser pages.',
    };
  }

  const now = Date.now();
  const recordingName =
    typeof message?.recordingName === 'string' && message.recordingName.trim().length > 0
      ? message.recordingName.trim()
      : `browser-actions-${new Date(now).toISOString().replace(/[:.]/g, '-')}`;
  const maxEventsInput = Number(message?.maxEvents);
  const maxEvents = Number.isFinite(maxEventsInput)
    ? Math.max(1, Math.min(2000, Math.floor(maxEventsInput)))
    : 500;
  const recordingId =
    typeof message?.recordingId === 'string' && message.recordingId.trim().length > 0
      ? message.recordingId.trim()
      : buildActionRecordingId();

  const recording = {
    active: true,
    recordingId,
    recordingName,
    startedAtMs: now,
    maxEvents,
    nextSequence: 1,
    events: [],
    trackedTabIds: new Set([targetTab.id]),
    primaryTabId: targetTab.id,
    lastPageStateByTab: new Map([
      [
        targetTab.id,
        {
          url: String(targetTab.url || targetTab.pendingUrl || ''),
          title: String(targetTab.title || ''),
        },
      ],
    ]),
    captureScreenshots: message?.captureScreenshots !== false,
    screenshotCharsUsed: 0,
    screenshotMaxTotalChars: ACTION_RECORDING_SCREENSHOT_MAX_TOTAL_CHARS,
    pendingScreenshotTasks: new Set(),
  };

  const startResult = await startRecorderForTab(targetTab.id, recording);
  if (!startResult?.ok) {
    return {
      ok: false,
      error: startResult?.error || 'Failed to activate recorder in tab.',
    };
  }

  state.actionRecording = recording;
  const recordingLabel = getRecordingIndicatorLabel(message);
  await ensureRecordingIndicatorForTab(targetTab.id, recordingLabel);
  return {
    ok: true,
    recordingId: recording.recordingId,
    recordingName: recording.recordingName,
    startedAt: toIsoTimestamp(recording.startedAtMs),
    maxEvents: recording.maxEvents,
    trackedTabIds: getActionRecordingTrackedTabIds(recording),
    recordingActive: true,
    recordedActionCount: recording.events.length,
  };
}

async function handleStopActionRecording() {
  const recording = state.actionRecording;
  if (!recording?.active) {
    return { ok: false, error: 'No active browser action recording.' };
  }

  recording.active = false;
  const trackedTabIds = getActionRecordingTrackedTabIds(recording);
  for (const tabId of trackedTabIds) {
    await stopRecorderForTab(tabId);
    await clearRecordingIndicatorForTab(tabId);
  }
  await flushPendingActionRecordingScreenshots(recording);
  state.actionRecording = null;

  const endedAtMs = Date.now();
  return {
    ok: true,
    recordingId: recording.recordingId,
    recordingName: recording.recordingName,
    startedAt: toIsoTimestamp(recording.startedAtMs),
    endedAt: toIsoTimestamp(endedAtMs),
    durationMs: Math.max(0, endedAtMs - recording.startedAtMs),
    trackedTabIds,
    events: recording.events,
    recordingActive: false,
    recordedActionCount: recording.events.length,
  };
}

function buildRawCdpAction(eventType, details) {
  if (!details || typeof details !== 'object') {
    return null;
  }

  switch (eventType) {
    case 'click': {
      const x = Number(details.x);
      const y = Number(details.y);
      return Number.isFinite(x) && Number.isFinite(y)
        ? {
            method: 'Input.dispatchMouseEvent',
            params: {
              type: 'mousePressed+mouseReleased',
              x,
              y,
              button: typeof details.button === 'number' ? details.button : 0,
            },
          }
        : null;
    }
    case 'input':
    case 'change':
      return typeof details.value === 'string'
        ? {
            method: 'Input.insertText',
            params: {
              text: details.value,
            },
          }
        : null;
    case 'keydown_enter':
      return {
        method: 'Input.dispatchKeyEvent',
        params: {
          type: 'keyDown+keyUp',
          key: 'Enter',
          code: 'Enter',
        },
      };
    case 'scroll': {
      const x = Number(details.x);
      const y = Number(details.y);
      return Number.isFinite(x) && Number.isFinite(y)
        ? {
            method: 'Input.dispatchMouseEvent',
            params: {
              type: 'mouseWheel',
              x,
              y,
            },
          }
        : null;
    }
    default:
      return null;
  }
}

async function handleRecordActionEvent(message, sender) {
  const recording = state.actionRecording;
  if (!recording?.active) {
    return { ok: true, ignored: 'inactive' };
  }

  const senderTabId = sender?.tab?.id;
  if (!Number.isInteger(senderTabId)) {
    return { ok: true, ignored: 'sender-tab-missing' };
  }
  if (!recording.trackedTabIds.has(senderTabId)) {
    return { ok: true, ignored: 'untracked-tab' };
  }
  const messageDetails =
    message?.details && typeof message.details === 'object' ? { ...message.details } : {};
  const eventType =
    typeof message?.eventType === 'string' && message.eventType.length > 0
      ? message.eventType
      : 'unknown';
  const rawCdpAction = buildRawCdpAction(eventType, messageDetails);
  if (rawCdpAction) {
    messageDetails.rawCdpAction = rawCdpAction;
  }
  const eventRecord = appendActionRecordingEvent(recording, {
    timestamp: Date.now(),
    eventType,
    tabId: senderTabId,
    url: String(sender?.tab?.url || message?.url || ''),
    title: String(sender?.tab?.title || message?.title || ''),
    details: messageDetails,
  });
  if (!eventRecord) {
    return { ok: true, ignored: 'max-events-reached' };
  }
  queueActionRecordingScreenshot(recording, eventRecord, senderTabId);

  return {
    ok: true,
    recordedActionCount: recording.events.length,
    recordingId: recording.recordingId,
  };
}

async function handleAddActionRecordingNote(message) {
  const recording = state.actionRecording;
  if (!recording?.active) {
    return { ok: false, error: 'No active browser action recording.' };
  }
  const note =
    typeof message?.note === 'string' && message.note.trim().length > 0 ? message.note.trim() : '';
  if (!note) {
    return { ok: false, error: 'note is required' };
  }

  let tabId =
    typeof message?.tabId === 'number' && Number.isInteger(message.tabId)
      ? message.tabId
      : recording.primaryTabId;
  if (!Number.isInteger(tabId)) {
    const activeTab = await getActiveTab().catch(() => null);
    if (activeTab?.id && Number.isInteger(activeTab.id)) {
      tabId = activeTab.id;
    }
  }
  if (!Number.isInteger(tabId)) {
    return { ok: false, error: 'Unable to resolve tab for note.' };
  }

  if (!recording.trackedTabIds.has(tabId)) {
    recording.trackedTabIds.add(tabId);
    const tab = await getTabById(tabId).catch(() => null);
    recording.lastPageStateByTab.set(tabId, {
      url: String(tab?.url || tab?.pendingUrl || ''),
      title: String(tab?.title || ''),
    });
    await startRecorderForTab(tabId, recording).catch(() => undefined);
    await ensureRecordingIndicatorForTab(
      tabId,
      `${resolveIndicatorControllerName(message)} is recording your actions`
    );
  }

  const tab = await getTabById(tabId).catch(() => null);
  const eventRecord = appendActionRecordingEvent(recording, {
    timestamp: Date.now(),
    eventType: 'note',
    tabId,
    url: String(tab?.url || tab?.pendingUrl || ''),
    title: String(tab?.title || ''),
    details: {
      note,
      timelineType: 'llm_note',
      rawCdpAction: {
        method: 'Aglit.addNote',
        params: {
          note,
        },
      },
    },
  });

  if (!eventRecord) {
    return { ok: false, error: 'Recording timeline is full.' };
  }
  queueActionRecordingScreenshot(recording, eventRecord, tabId);

  return {
    ok: true,
    recordingId: recording.recordingId,
    recordedActionCount: recording.events.length,
    trackedTabIds: getActionRecordingTrackedTabIds(recording),
  };
}

async function handleCreateWebToolTask(message) {
  const userPrompt =
    typeof message?.userPrompt === 'string' && message.userPrompt.trim().length > 0
      ? message.userPrompt.trim()
      : '';
  if (!userPrompt) {
    return { ok: false, error: 'userPrompt is required' };
  }

  const recording = message?.recording;
  if (!recording || typeof recording !== 'object') {
    return { ok: false, error: 'recording payload is required' };
  }

  const response = await sendNativeHostDirectRequest(
    'extension:createWebToolTask',
    {
      userPrompt,
      recording,
    },
    CREATE_WEB_TOOL_TASK_REQUEST_TIMEOUT_MS
  );
  if (!response?.ok) {
    return { ok: false, error: response?.error || 'Failed to start create web tool task.' };
  }
  return response;
}

async function handleRecorderReady(sender) {
  const recording = state.actionRecording;
  if (!recording?.active) {
    return { ok: true, active: false };
  }
  const tabId = sender?.tab?.id;
  if (!Number.isInteger(tabId) || !recording.trackedTabIds.has(tabId)) {
    return { ok: true, active: false };
  }
  const startResult = await startRecorderForTab(tabId, recording);
  if (startResult?.ok === true) {
    await ensureRecordingIndicatorForTab(tabId, 'Aglit is recording your actions');
  }
  return {
    ok: startResult?.ok === true,
    active: startResult?.ok === true,
    recordingId: recording.recordingId,
    error: startResult?.ok === true ? undefined : startResult?.error || 'Failed to sync recorder',
  };
}

function isFileUrl(url) {
  return typeof url === 'string' && url.startsWith('file://');
}

function getFileSchemeAccessAllowed() {
  return new Promise(resolve => {
    const checker = chrome?.extension?.isAllowedFileSchemeAccess;
    if (typeof checker !== 'function') {
      resolve(null);
      return;
    }
    try {
      checker(isAllowed => resolve(Boolean(isAllowed)));
    } catch {
      resolve(null);
    }
  });
}

function setBadgeCount(tabId, count) {
  const text = count > 0 ? String(count) : '';
  chrome.action.setBadgeText({ tabId, text });
}

function waitForTabLoad(tabId, timeoutMs, options = {}) {
  const acceptTab = typeof options.acceptTab === 'function' ? options.acceptTab : () => true;
  return new Promise(resolve => {
    let settled = false;
    let lastTab = null;

    const finish = tab => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(tab || lastTab);
    };

    const onUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId !== tabId) {
        return;
      }
      if (tab) {
        lastTab = tab;
      }
      if (changeInfo.status === 'complete' && acceptTab(tab || lastTab, changeInfo)) {
        finish(tab);
      }
    };

    const timer = setTimeout(() => finish(lastTab), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);

    // If the tab already reached "complete" before we attached the listener,
    // do not wait for the full timeout.
    chrome.tabs.get(tabId, tab => {
      const err = chrome.runtime.lastError;
      if (err) {
        finish(lastTab);
        return;
      }
      if (tab) {
        lastTab = tab;
      }
      if (tab?.status === 'complete' && acceptTab(tab, { status: 'complete', url: tab.url })) {
        finish(tab);
      }
    });
  });
}

async function countScriptsForUrl(url) {
  if (isRestrictedUrl(url)) {
    return 0;
  }
  const scripts = await ensureScriptsLoaded();
  return scripts.filter(script => script?.enabled !== false && scriptMatchesUrl(script, url))
    .length;
}

async function updateBadgeForTab(tabId, url) {
  const count = await countScriptsForUrl(url);
  setBadgeCount(tabId, count);
}

function updateBadgeForActiveTab() {
  chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
    const tab = tabs?.[0];
    if (!tab || !tab.id) {
      return;
    }
    const url = tab.url || tab.pendingUrl || '';
    fireAndForget(updateBadgeForTab(tab.id, url), 'updateBadgeForTab:activeTab');
  });
}

function serializeScriptForList(script) {
  if (!script) {
    return null;
  }
  return {
    id: script.id,
    name: script.name,
    code: script.code,
    matches: normalizePatternList(script.matches),
    excludeMatches: normalizePatternList(script.excludeMatches),
    runAt: script.runAt || 'document_idle',
    observeDom: script.observeDom !== false,
    enabled: script.enabled !== false,
    requiresDebugger: script.requiresDebugger === true,
    createdByAgentId: script.createdByAgentId || null,
    createdBySessionId: script.createdBySessionId || null,
    createdAt: script.createdAt,
    updatedAt: script.updatedAt,
  };
}

function resetRunStateForScript(scriptId) {
  if (!scriptId) {
    return;
  }
  for (const runState of state.scriptRuns.values()) {
    runState.ranStart.delete(scriptId);
    runState.ranIdle.delete(scriptId);
  }
}

async function listUserScripts() {
  const scripts = await ensureScriptsLoaded();
  const hasEnabledScripts = scripts.some(script => script?.enabled !== false);
  if (
    supportsUserScripts() &&
    (state.userScriptsEnabled === false ||
      (state.userScriptsConfigured === true &&
        hasEnabledScripts &&
        state.userScriptsRegistered === 0))
  ) {
    await syncUserScriptRegistrations(state.userScripts);
  }
  const serialized = scripts.map(serializeScriptForList).filter(Boolean);
  return {
    ok: true,
    scripts: serialized,
    userScriptCount: serialized.length,
    userScriptsSupported: supportsUserScripts(),
    userScriptsEnabled: state.userScriptsEnabled,
    userScriptsRegistered: state.userScriptsRegistered,
    userScriptsConfigured: state.userScriptsConfigured,
    userScriptsLastError: state.userScriptsLastError,
    actionRecordingActive: state.actionRecording?.active === true,
    actionRecordingId: state.actionRecording?.recordingId || null,
    actionRecordingStartedAt:
      state.actionRecording?.active === true
        ? toIsoTimestamp(state.actionRecording.startedAtMs)
        : null,
    actionRecordingTrackedTabIds:
      state.actionRecording?.active === true
        ? getActionRecordingTrackedTabIds(state.actionRecording)
        : [],
    actionRecordingCount: Array.isArray(state.actionRecording?.events)
      ? state.actionRecording.events.length
      : 0,
  };
}

async function toggleUserScript(message) {
  const scriptId = message?.scriptId;
  if (!scriptId) {
    return { ok: false, error: 'scriptId is required' };
  }
  if (typeof message?.enabled !== 'boolean') {
    return { ok: false, error: 'enabled must be a boolean' };
  }

  const scripts = await ensureScriptsLoaded();
  const index = scripts.findIndex(script => script?.id === scriptId);
  if (index < 0) {
    return { ok: false, error: 'Script not found' };
  }

  const updated = {
    ...scripts[index],
    enabled: message.enabled,
    updatedAt: Date.now(),
  };

  const nextScripts = [...scripts];
  nextScripts[index] = updated;
  await updateScriptCache(nextScripts);
  resetRunStateForScript(scriptId);

  const activeTab = await getActiveTab().catch(() => null);
  const activeUrl = activeTab?.url || activeTab?.pendingUrl || '';
  if (activeTab?.id) {
    await updateBadgeForTab(activeTab.id, activeUrl);
    if (message.enabled && scriptMatchesUrl(updated, activeUrl)) {
      await runScriptsForTab(activeTab.id, activeUrl, 'document_start');
      await runScriptsForTab(activeTab.id, activeUrl, 'document_idle');
    }
  }

  return { ok: true, script: serializeScriptForList(updated) };
}

async function deleteUserScript(message) {
  const scriptId = message?.scriptId;
  if (!scriptId) {
    return { ok: false, error: 'scriptId is required' };
  }

  const scripts = await ensureScriptsLoaded();
  const nextScripts = scripts.filter(script => script?.id !== scriptId);
  if (nextScripts.length === scripts.length) {
    return { ok: false, error: 'Script not found' };
  }

  await updateScriptCache(nextScripts);
  resetRunStateForScript(scriptId);

  const activeTab = await getActiveTab().catch(() => null);
  const activeUrl = activeTab?.url || activeTab?.pendingUrl || '';
  if (activeTab?.id) {
    await updateBadgeForTab(activeTab.id, activeUrl);
  }

  return { ok: true, scriptId, userScriptCount: nextScripts.length };
}

function getRunState(tabId, url) {
  const existing = state.scriptRuns.get(tabId);
  if (!existing || existing.url !== url) {
    const fresh = { url, ranStart: new Set(), ranIdle: new Set() };
    state.scriptRuns.set(tabId, fresh);
    return fresh;
  }
  return existing;
}

async function runScriptsForTab(tabId, url, stage, options = {}) {
  if (!tabId || isRestrictedUrl(url)) {
    return;
  }
  if (shouldUseUserScripts() && !options.forceManual) {
    return;
  }
  const scripts = await ensureScriptsLoaded();
  const runState = getRunState(tabId, url);
  const ranSet = stage === 'document_start' ? runState.ranStart : runState.ranIdle;

  for (const script of scripts) {
    if (!script || script.enabled === false) {
      continue;
    }
    const runAt = script.runAt || 'document_idle';
    if (runAt !== stage) {
      continue;
    }
    if (!scriptMatchesUrl(script, url)) {
      continue;
    }
    if (ranSet.has(script.id)) {
      continue;
    }
    try {
      const wrappedSource = buildUserScriptSource(script, stage);
      const debuggerSource = wrappedSource;
      const source = `${wrappedSource}\\n//# sourceURL=aglit-user-script:${script.name || script.id}`;

      let executed = false;
      let scriptingError = null;

      if (!script.requiresDebugger) {
        try {
          const results = await executeScriptInTab(tabId, source, {
            world: 'ISOLATED',
            frameIds: [0],
          });
          const resultArray = Array.isArray(results) ? results : [];
          const mainFrameResult = resultArray.find(entry => entry?.frameId === 0) || resultArray[0];
          if (!mainFrameResult || mainFrameResult?.result?.__aglit_error) {
            scriptingError =
              mainFrameResult?.result?.message ||
              (mainFrameResult ? 'Script execution failed' : 'no frames executed');
          } else {
            executed = true;
          }
        } catch (error) {
          scriptingError = error?.message || String(error);
        }
      }

      if (!executed && script.requiresDebugger) {
        try {
          const result = await executeUserScriptViaDebugger(tabId, debuggerSource);
          if (result?.ok === false) {
            scriptingError = result.message || 'unknown error';
          } else if (result?.value?.__aglit_error) {
            scriptingError = result.value.message || 'unknown error';
          } else {
            executed = true;
          }
        } catch (error) {
          scriptingError = error?.message || String(error);
        }
      }

      if (!executed) {
        const message = scriptingError || 'Script execution failed';
        console.warn(`[Aglit] User script failed (${script.name || script.id}):`, message);
        logUserScriptEvent({
          level: 'warn',
          method: script.requiresDebugger ? 'debugger' : 'scripting',
          scriptId: script.id,
          scriptName: script.name || '',
          url,
          stage,
          error: message,
        });
        continue;
      }

      ranSet.add(script.id);
    } catch (error) {
      console.warn('[Aglit] Failed to run user script:', error?.message || error);
    }
  }
}

async function addUserScript(message) {
  const name = typeof message?.name === 'string' ? message.name.trim() : '';
  const code = typeof message?.code === 'string' ? message.code : '';
  const matches = normalizePatternList(message?.matches);
  const excludeMatches = normalizePatternList(message?.excludeMatches);
  const runAt = message?.runAt === 'document_start' ? 'document_start' : 'document_idle';
  const enabled = message?.enabled !== false;
  const observeDom = message?.observeDom !== false;
  const requiresDebugger = message?.requiresDebugger === true;
  const createdByAgentId =
    typeof message?.createdByAgentId === 'string' ? message.createdByAgentId.trim() : '';
  const createdBySessionId =
    typeof message?.createdBySessionId === 'string' ? message.createdBySessionId.trim() : '';

  if (!name) {
    return { ok: false, error: 'name is required' };
  }
  if (!code) {
    return { ok: false, error: 'code is required' };
  }
  if (matches.length === 0) {
    return { ok: false, error: 'matches must include at least one pattern' };
  }

  const script = {
    id: buildScriptId(),
    name,
    code,
    matches,
    excludeMatches,
    runAt,
    observeDom,
    enabled,
    requiresDebugger,
    createdByAgentId: createdByAgentId || null,
    createdBySessionId: createdBySessionId || null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const scripts = await ensureScriptsLoaded();
  const updated = [...scripts, script];
  await updateScriptCache(updated);

  const activeTab = await getActiveTab().catch(() => null);
  const activeUrl = activeTab?.url || activeTab?.pendingUrl || '';
  const activeTabMatches = activeUrl ? scriptMatchesUrl(script, activeUrl) : false;

  const tabs = await new Promise(resolve => {
    chrome.tabs.query({}, result => resolve(result || []));
  });

  for (const tab of tabs) {
    if (!tab?.id) {
      continue;
    }
    const url = tab.url || tab.pendingUrl || '';
    if (!url || isRestrictedUrl(url)) {
      continue;
    }
    if (!scriptMatchesUrl(script, url)) {
      continue;
    }
    if (tab.active) {
      await updateBadgeForTab(tab.id, url);
    }
    await runScriptsForTab(tab.id, url, 'document_start', { forceManual: true });
    await runScriptsForTab(tab.id, url, 'document_idle', { forceManual: true });
  }

  return {
    ok: true,
    scriptId: script.id,
    userScriptCount: updated.length,
    activeTabMatches,
  };
}

async function updateUserScript(message) {
  const scriptId = typeof message?.scriptId === 'string' ? message.scriptId.trim() : '';
  if (!scriptId) {
    return { ok: false, error: 'scriptId is required' };
  }

  const scripts = await ensureScriptsLoaded();
  const index = scripts.findIndex(script => script?.id === scriptId);
  if (index < 0) {
    return { ok: false, error: 'Script not found' };
  }

  const current = scripts[index];
  const hasName = Object.prototype.hasOwnProperty.call(message, 'name');
  const hasCode = Object.prototype.hasOwnProperty.call(message, 'code');
  const hasMatches = Object.prototype.hasOwnProperty.call(message, 'matches');
  const hasExclude = Object.prototype.hasOwnProperty.call(message, 'excludeMatches');
  const hasRunAt = Object.prototype.hasOwnProperty.call(message, 'runAt');
  const hasEnabled = Object.prototype.hasOwnProperty.call(message, 'enabled');
  const hasObserve = Object.prototype.hasOwnProperty.call(message, 'observeDom');
  const hasRequiresDebugger = Object.prototype.hasOwnProperty.call(message, 'requiresDebugger');

  if (
    !(
      hasName ||
      hasCode ||
      hasMatches ||
      hasExclude ||
      hasRunAt ||
      hasEnabled ||
      hasObserve ||
      hasRequiresDebugger
    )
  ) {
    return { ok: false, error: 'No updates provided' };
  }

  let nextName = current.name;
  if (hasName) {
    if (typeof message.name !== 'string') {
      return { ok: false, error: 'name must be a string' };
    }
    const trimmed = message.name.trim();
    if (!trimmed) {
      return { ok: false, error: 'name cannot be empty' };
    }
    nextName = trimmed;
  }

  let nextCode = current.code;
  if (hasCode) {
    if (typeof message.code !== 'string') {
      return { ok: false, error: 'code must be a string' };
    }
    if (!message.code.trim()) {
      return { ok: false, error: 'code cannot be empty' };
    }
    nextCode = message.code;
  }

  let nextMatches = Array.isArray(current.matches) ? current.matches : [];
  if (hasMatches) {
    if (!Array.isArray(message.matches)) {
      return { ok: false, error: 'matches must be an array of strings' };
    }
    nextMatches = normalizePatternList(message.matches);
    if (nextMatches.length === 0) {
      return { ok: false, error: 'matches must include at least one pattern' };
    }
  }

  let nextExclude = Array.isArray(current.excludeMatches) ? current.excludeMatches : [];
  if (hasExclude) {
    if (!Array.isArray(message.excludeMatches)) {
      return { ok: false, error: 'excludeMatches must be an array of strings' };
    }
    nextExclude = normalizePatternList(message.excludeMatches);
  }

  let nextRunAt = current.runAt === 'document_start' ? 'document_start' : 'document_idle';
  if (hasRunAt) {
    nextRunAt = message.runAt === 'document_start' ? 'document_start' : 'document_idle';
  }

  let nextEnabled = current.enabled !== false;
  if (hasEnabled) {
    if (typeof message.enabled !== 'boolean') {
      return { ok: false, error: 'enabled must be a boolean' };
    }
    nextEnabled = message.enabled;
  }

  let nextObserve = current.observeDom !== false;
  if (hasObserve) {
    if (typeof message.observeDom !== 'boolean') {
      return { ok: false, error: 'observeDom must be a boolean' };
    }
    nextObserve = message.observeDom;
  }

  let nextRequiresDebugger = current.requiresDebugger === true;
  if (hasRequiresDebugger) {
    if (typeof message.requiresDebugger !== 'boolean') {
      return { ok: false, error: 'requiresDebugger must be a boolean' };
    }
    nextRequiresDebugger = message.requiresDebugger;
  }

  const updated = {
    ...current,
    name: nextName,
    code: nextCode,
    matches: nextMatches,
    excludeMatches: nextExclude,
    runAt: nextRunAt,
    enabled: nextEnabled,
    observeDom: nextObserve,
    requiresDebugger: nextRequiresDebugger,
    updatedAt: Date.now(),
  };

  const nextScripts = [...scripts];
  nextScripts[index] = updated;
  await updateScriptCache(nextScripts);
  resetRunStateForScript(scriptId);

  const activeTab = await getActiveTab().catch(() => null);
  const activeUrl = activeTab?.url || activeTab?.pendingUrl || '';
  const activeTabMatches = activeUrl ? scriptMatchesUrl(updated, activeUrl) : false;
  if (activeTab?.id) {
    await updateBadgeForTab(activeTab.id, activeUrl);
  }

  if (updated.enabled !== false) {
    const tabs = await new Promise(resolve => {
      chrome.tabs.query({}, result => resolve(result || []));
    });

    for (const tab of tabs) {
      if (!tab?.id) {
        continue;
      }
      const url = tab.url || tab.pendingUrl || '';
      if (!url || isRestrictedUrl(url)) {
        continue;
      }
      if (!scriptMatchesUrl(updated, url)) {
        continue;
      }
      await runScriptsForTab(tab.id, url, 'document_start', { forceManual: true });
      await runScriptsForTab(tab.id, url, 'document_idle', { forceManual: true });
    }
  }

  return {
    ok: true,
    scriptId: updated.id,
    userScriptCount: nextScripts.length,
    activeTabMatches,
  };
}

function runDebuggerConnection(tabId, operation, timeoutMs) {
  const previous = debuggerConnectionPromises.get(tabId) || Promise.resolve();
  const deadlineAt = Date.now() + timeoutMs;
  const timeoutError = () => new Error(`Debugger ${operation} timed out after ${timeoutMs}ms`);
  const remainingBudget = () => Math.max(0, deadlineAt - Date.now());
  const pending = withTimeout(
    previous.catch(() => undefined),
    remainingBudget(),
    timeoutError().message
  ).then(() => {
    const connectionBudgetMs = remainingBudget();
    if (connectionBudgetMs <= 0) throw timeoutError();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = error => {
        if (settled) return false;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
        return true;
      };
      const timer = setTimeout(() => {
        finish(timeoutError());
      }, connectionBudgetMs);
      const callback = () => {
        const err = chrome.runtime.lastError;
        if (settled) {
          // Chrome callbacks can arrive after our deadline. Reflect completed
          // native state, but never settle an obsolete request a second time.
          if (!err) {
            state.debuggerReadyTabIds?.delete(tabId);
            if (operation === 'attach') {
              state.attachedTabIds.add(tabId);
              scheduleDebuggerDetach(tabId);
            } else {
              state.attachedTabIds.delete(tabId);
            }
          }
          return;
        }
        if (err) {
          const attachmentError = new Error(`Debugger ${operation} failed: ${err.message}`);
          if (
            operation === 'attach' &&
            /another debugger|already attached/i.test(err.message || '')
          ) {
            // Chrome permits sendCommand only for the extension that owns this
            // attachment. A read-only command can reconcile lost in-memory state
            // without adopting or detaching a different debugger's connection.
            void sendDebuggerCommandOnce(tabId, 'Runtime.getIsolateId', {}, timeoutMs).then(
              () => {
                state.debuggerReadyTabIds?.delete(tabId);
                state.attachedTabIds.add(tabId);
                finish();
              },
              () => finish(attachmentError)
            );
            return;
          }
          finish(attachmentError);
          return;
        }
        state.debuggerReadyTabIds?.delete(tabId);
        if (operation === 'attach') state.attachedTabIds.add(tabId);
        else state.attachedTabIds.delete(tabId);
        finish();
      };
      if (operation === 'attach') chrome.debugger.attach({ tabId }, '1.3', callback);
      else chrome.debugger.detach({ tabId }, callback);
    });
  });
  debuggerConnectionPromises.set(tabId, pending);
  const clear = () => {
    if (debuggerConnectionPromises.get(tabId) === pending) debuggerConnectionPromises.delete(tabId);
  };
  void pending.then(clear, clear);
  // The timeout rejects the underlying gate, not only the caller-facing wait.
  // Otherwise a missing Chrome callback poisons this tab's connection queue forever.
  return pending;
}

function attachDebugger(tabId, timeoutMs = DEBUGGER_CONNECTION_TIMEOUT_MS) {
  return runDebuggerConnection(tabId, 'attach', timeoutMs);
}

function detachDebugger(tabId) {
  return runDebuggerConnection(tabId, 'detach', DEBUGGER_CONNECTION_TIMEOUT_MS);
}

function sendDebuggerCommandOnce(tabId, method, params, timeoutMs = DEBUGGER_COMMAND_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new Error(`Debugger command ${method} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    chrome.debugger.sendCommand({ tabId }, method, params || {}, result => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(result);
    });
  });
}

async function sendDebuggerCommand(tabId, method, params, timeoutMs = DEBUGGER_COMMAND_TIMEOUT_MS) {
  const started = Date.now();
  try {
    return await sendDebuggerCommandOnce(tabId, method, params, timeoutMs);
  } catch (error) {
    // Chrome rejects the command before dispatch when its attachment disappeared.
    // Recover that exact failure once; never replay ambiguous timeouts/navigation errors.
    if (!/Debugger is not attached to the tab/i.test(error?.message || '')) throw error;
    state.debuggerReadyTabIds?.delete(tabId);
    state.attachedTabIds.delete(tabId);
    if (method === 'Runtime.enable' || method === 'Network.enable') throw error;
    await ensureDebugger(tabId, started + timeoutMs);
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining <= 0) throw error;
    return sendDebuggerCommandOnce(tabId, method, params, remaining);
  }
}

function clearDebuggerDetachTimer(tabId) {
  if (tabId !== undefined) {
    const timer = debuggerDetachTimers.get(tabId);
    if (timer) {
      clearTimeout(timer);
      debuggerDetachTimers.delete(tabId);
    }
  } else {
    // Clear all timers (e.g. on full reset)
    for (const timer of debuggerDetachTimers.values()) {
      clearTimeout(timer);
    }
    debuggerDetachTimers.clear();
  }
}

async function withKeyedLock(lockMap, key, fn, queueTimeoutMs) {
  const previous = lockMap.get(key) || Promise.resolve();
  let releaseCurrent;
  const current = new Promise(resolve => {
    releaseCurrent = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => current);
  lockMap.set(key, tail);
  let queueTimer;
  try {
    if (Number.isFinite(queueTimeoutMs)) {
      await Promise.race([
        previous.catch(() => undefined),
        new Promise((_, reject) => {
          queueTimer = setTimeout(
            () => reject(new Error('Debugger action queue deadline exceeded')),
            Math.max(0, queueTimeoutMs)
          );
        }),
      ]);
    } else {
      await previous.catch(() => undefined);
    }
    clearTimeout(queueTimer);
    return await fn();
  } finally {
    clearTimeout(queueTimer);
    releaseCurrent();
    // A timed-out waiter cannot let later operations overtake its predecessor.
    void tail.then(() => {
      if (lockMap.get(key) === tail) lockMap.delete(key);
    });
  }
}

async function withTabOperationLock(tabId, fn, queueTimeoutMs) {
  return withKeyedLock(debuggerOperationLocks, tabId, fn, queueTimeoutMs);
}

async function withTabDebuggerActionLock(tabId, fn, queueTimeoutMs) {
  return withKeyedLock(debuggerActionLocks, tabId, fn, queueTimeoutMs);
}

async function withFileInputOperationLock(tabId, fn) {
  return withKeyedLock(fileInputOperationLocks, tabId, async () => {
    const nextCount = (fileInputActiveOperationCounts.get(tabId) || 0) + 1;
    fileInputActiveOperationCounts.set(tabId, nextCount);
    try {
      return await fn();
    } finally {
      const currentCount = fileInputActiveOperationCounts.get(tabId) || 0;
      const remaining = Math.max(0, currentCount - 1);
      if (remaining === 0) {
        fileInputActiveOperationCounts.delete(tabId);
      } else {
        fileInputActiveOperationCounts.set(tabId, remaining);
      }
    }
  });
}

function scheduleDebuggerDetach(tabId, delayMs = DEBUGGER_IDLE_MS) {
  clearDebuggerDetachTimer(tabId);
  const timer = setTimeout(() => {
    const activeOps = debuggerActiveOperationCounts.get(tabId) || 0;
    if (activeOps > 0) {
      // Defer detach while operations are still running.
      scheduleDebuggerDetach(tabId, delayMs);
      return;
    }
    if (!state.attachedTabIds.has(tabId)) {
      return;
    }
    void (async () => {
      try {
        await detachDebugger(tabId);
      } catch {
        // Ignore detach errors if Chrome already removed the debugger.
      } finally {
        state.debuggerReadyTabIds?.delete(tabId);
        state.attachedTabIds.delete(tabId);
        debuggerDetachTimers.delete(tabId);
      }
    })();
  }, delayMs);
  debuggerDetachTimers.set(tabId, timer);
}

async function withDebugger(tabId, fn, deadlineAt) {
  const nextCount = (debuggerActiveOperationCounts.get(tabId) || 0) + 1;
  debuggerActiveOperationCounts.set(tabId, nextCount);
  clearDebuggerDetachTimer(tabId);
  try {
    await ensureDebugger(tabId, deadlineAt);
    return await fn();
  } finally {
    const currentCount = debuggerActiveOperationCounts.get(tabId) || 0;
    const remaining = Math.max(0, currentCount - 1);
    if (remaining === 0) {
      debuggerActiveOperationCounts.delete(tabId);
      // Keep the debugger attached briefly for bursty action sequences (type/click),
      // then detach after the idle timeout.
      scheduleDebuggerDetach(tabId);
    } else {
      debuggerActiveOperationCounts.set(tabId, remaining);
    }
  }
}

async function resolveViewportCenter(tabId) {
  try {
    const result = await sendDebuggerCommand(tabId, 'Runtime.evaluate', {
      expression: '({w: window.innerWidth || 0, h: window.innerHeight || 0})',
      returnByValue: true,
    });
    const value = result?.result?.value;
    if (value && typeof value.w === 'number' && typeof value.h === 'number') {
      return { x: Math.floor(value.w / 2), y: Math.floor(value.h / 2) };
    }
  } catch {
    // Ignore viewport lookup failures.
  }
  return { x: 0, y: 0 };
}

async function dispatchMouseClick(tabId, params) {
  const timing = {};
  let checkpoint = Date.now();
  const mark = name => {
    const now = Date.now();
    timing[name] = now - checkpoint;
    checkpoint = now;
  };
  const x = Number.isFinite(params?.x) ? params.x : undefined;
  const y = Number.isFinite(params?.y) ? params.y : undefined;
  const button = params?.button || 'left';
  const clickCount = Number.isFinite(params?.clickCount) ? params.clickCount : 1;
  const deadlineAt = Number.isFinite(params?.deadlineAt) ? params.deadlineAt : Date.now() + 12_000;
  const remainingBudget = () => {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw new Error('Click expired before native input dispatch');
    return remaining;
  };

  await withTabDebuggerActionLock(tabId, async () => {
    mark('queueMs');
    remainingBudget();
    await withDebugger(tabId, async () => {
      mark('attachMs');
      const coords =
        x !== undefined && y !== undefined ? { x, y } : await resolveViewportCenter(tabId);
      // Background tabs need an active renderer focus context for native input.
      // This does not select a DOM element or synthesize page events.
      await sendDebuggerCommand(tabId, 'Emulation.setFocusEmulationEnabled', {
        enabled: true,
      }, remainingBudget());
      mark('focusMs');
      const pressBudget = remainingBudget();
      try {
        await sendDebuggerCommand(
          tabId,
          'Input.dispatchMouseEvent',
          {
            type: 'mousePressed',
            button,
            clickCount,
            ...coords,
          },
          pressBudget
        );
      } finally {
        mark('pressMs');
        // A timed-out press is ambiguous. Always release that same pointer;
        // never begin a replacement click or leave a native button held down.
        await sendDebuggerCommand(
          tabId,
          'Input.dispatchMouseEvent',
          {
            type: 'mouseReleased',
            button,
            clickCount,
            ...coords,
          },
          2000
        );
      }
      mark('releaseMs');
    });
  });
  return timing;
}

async function dispatchMouseWheel(tabId, params) {
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error('Invalid wheel tab ID');
  for (const key of ['x', 'y', 'deltaX', 'deltaY']) {
    if (params?.[key] !== undefined && !Number.isFinite(params[key]))
      throw new Error(`Invalid wheel ${key}`);
  }
  if ((params?.x === undefined) !== (params?.y === undefined))
    throw new Error('Wheel coordinates require both x and y');
  const x = Number.isFinite(params?.x) ? params.x : undefined;
  const y = Number.isFinite(params?.y) ? params.y : undefined;
  const deltaX = Number.isFinite(params?.deltaX) ? params.deltaX : 0;
  const deltaY = Number.isFinite(params?.deltaY) ? params.deltaY : 0;

  await withTabDebuggerActionLock(tabId, async () => {
    await withDebugger(tabId, async () => {
      const coords =
        x !== undefined && y !== undefined ? { x, y } : await resolveViewportCenter(tabId);
      // The wheel event includes coordinates; a hover first can stall a background compositor.
      await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        deltaX,
        deltaY,
        ...coords,
      });
    });
  });
}

/**
 * Dispatch a real CDP keyboard event via Input.dispatchKeyEvent.
 * Supports keyDown, keyUp, and char event types.
 */
async function dispatchKeyEvent(tabId, params) {
  const events = params?.events === undefined ? [params] : params.events;
  if (!Array.isArray(events) || events.length < 1 || events.length > 512) {
    throw new Error('Keyboard sequence must contain 1–512 events');
  }
  let totalDelay = 0;
  const prepared = events.map(event => {
    const delay = event?.delayAfterMs ?? 0;
    if (!Number.isFinite(delay) || delay < 0 || delay > 1000)
      throw new Error('Invalid keyboard delay');
    totalDelay += delay;
    const type = event?.keyEventType || 'keyDown';
    if (!['keyDown', 'rawKeyDown', 'keyUp', 'char'].includes(type))
      throw new Error('Invalid keyboard event');
    const value = { type, modifiers: Number.isFinite(event.modifiers) ? event.modifiers : 0 };
    for (const key of ['key', 'code', 'text']) {
      if (event[key] !== undefined && (typeof event[key] !== 'string' || event[key].length > 100))
        throw new Error('Invalid keyboard text');
      if (event[key]) value[key] = event[key];
    }
    for (const key of ['windowsVirtualKeyCode', 'nativeVirtualKeyCode']) {
      if (Number.isFinite(event[key]) && event[key]) value[key] = event[key];
    }
    if (event.commands !== undefined) {
      if (
        !Array.isArray(event.commands) ||
        event.commands.some(command => !['selectAll', 'paste'].includes(command))
      )
        throw new Error('Invalid editing command');
      if (event.commands.length) value.commands = event.commands;
    }
    return { value, delay };
  });
  if (totalDelay > 20000) throw new Error('Keyboard sequence exceeds pacing budget');
  // Validate the whole batch before input. Keep one tab lock, native key events,
  // and the existing control indicator/live stream for the entire operation.
  await withTabDebuggerActionLock(tabId, async () => {
    await withDebugger(tabId, async () => {
      await sendDebuggerCommand(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true });
      for (const event of prepared) {
        await sendDebuggerCommand(tabId, 'Input.dispatchKeyEvent', event.value);
        if (event.delay > 0) await new Promise(resolve => setTimeout(resolve, event.delay));
      }
    });
  });
}

/**
 * Insert plain text through CDP Input.insertText.
 * This provides an ordered, single-step text insertion to avoid per-character IPC contention.
 */
async function insertText(tabId, text) {
  const payload = typeof text === 'string' ? text : String(text ?? '');
  await withTabDebuggerActionLock(tabId, async () => {
    await withDebugger(tabId, async () => {
      await sendDebuggerCommand(tabId, 'Input.insertText', { text: payload });
    });
  });
}

function executeScriptInTab(tabId, code, options = {}) {
  const preferredWorld = options.world || 'MAIN';
  const allFrames = options.allFrames === true;
  const frameIds = Array.isArray(options.frameIds) ? options.frameIds : null;

  const target = () => {
    if (frameIds && frameIds.length > 0) {
      return { tabId, frameIds };
    }
    if (allFrames) {
      return { tabId, allFrames: true };
    }
    return { tabId };
  };

  const runInWorld = world =>
    new Promise((resolve, reject) => {
      // Release the tab's action lane before the native caller's deadline.
      // Chrome can omit executeScript's callback when a script navigates its frame.
      const timeoutMs = Number.isFinite(options.deadlineAt)
        ? Math.min(SCRIPT_EXECUTION_TIMEOUT_MS, options.deadlineAt - Date.now() - 250)
        : SCRIPT_EXECUTION_TIMEOUT_MS;
      if (timeoutMs <= 0) {
        reject(new Error('Script expired before execution; no action was started.'));
        return;
      }
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        reject(new Error(`Script execution timed out after ${Math.ceil(timeoutMs)}ms`));
      }, timeoutMs);
      chrome.scripting.executeScript(
        {
          target: target(),
          world,
          func: injectedCode => {
            try {
              // Use indirect eval to avoid scope issues.
              // Return synchronous results before a click can unload this frame.
              // Chrome awaits returned promises for genuinely async scripts.
              return (0, eval)(injectedCode);
            } catch (error) {
              return {
                __aglit_error: true,
                message: error?.message || String(error),
                stack: error?.stack || null,
              };
            }
          },
          args: [code || ''],
        },
        results => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeout);
          const err = chrome.runtime.lastError;
          if (err) {
            reject(new Error(err.message));
            return;
          }
          resolve(results || []);
        }
      );
    });

  return runInWorld(preferredWorld).then(results => {
    const resultArray = Array.isArray(results) ? results : [];
    const hasUnsafeEval = resultArray.some(entry => {
      const message = entry?.result?.message;
      return (
        entry?.result?.__aglit_error &&
        typeof message === 'string' &&
        message.toLowerCase().includes('unsafe-eval')
      );
    });
    const hasTrustedTypes = resultArray.some(entry => {
      const message = entry?.result?.message;
      if (!(entry?.result?.__aglit_error && typeof message === 'string')) {
        return false;
      }
      const normalized = message.toLowerCase();
      return normalized.includes('trustedscript') || normalized.includes('trusted type');
    });
    if (preferredWorld === 'MAIN' && (hasUnsafeEval || hasTrustedTypes)) {
      return runInWorld('ISOLATED');
    }
    return results;
  });
}

async function ensureDebugger(tabId, deadlineAt) {
  const readyTabIds = state.debuggerReadyTabIds ||= new Set();
  const initializationFailed = error => {
    readyTabIds.delete(tabId);
    if (/Debugger is not attached to the tab/i.test(error?.message || '')) {
      state.attachedTabIds.delete(tabId);
    }
    throw error;
  };
  const budget = fallback => {
    if (!Number.isFinite(deadlineAt)) return fallback;
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw new Error('Debugger attachment deadline exceeded');
    return Math.min(fallback, remaining);
  };
  await withTabOperationLock(
    tabId,
    async () => {
      clearDebuggerDetachTimer(tabId);
      const connectionPending = debuggerConnectionPromises.get(tabId);
      if (connectionPending) {
        await withTimeout(
          connectionPending.catch(() => undefined),
          budget(DEBUGGER_CONNECTION_TIMEOUT_MS),
          'Debugger connection is still settling'
        );
      }
      if (state.attachedTabIds.has(tabId) && readyTabIds.has(tabId)) {
        return;
      }
      // Attach to this tab independently — Chrome allows multiple tabs to have debuggers
      // attached simultaneously, enabling concurrent automation across different tabs.
      readyTabIds.delete(tabId);
      if (!state.attachedTabIds.has(tabId)) {
        await attachDebugger(tabId, budget(DEBUGGER_CONNECTION_TIMEOUT_MS));
        state.attachedTabIds.add(tabId);
        state.lastAttachedTabId = tabId;
      }
      // Wake the background renderer before enabling event domains. Runtime.enable
      // can otherwise stall for seconds on a freshly attached hidden page.
      // Initialization owns the tab lock. The recovery wrapper would call this
      // function again on a lost attachment and wait on its own lock.
      await sendDebuggerCommandOnce(tabId, 'Emulation.setFocusEmulationEnabled', {
        enabled: true,
      }, budget(DEBUGGER_COMMAND_TIMEOUT_MS)).catch(initializationFailed);
      await sendDebuggerCommandOnce(
        tabId,
        'Runtime.enable',
        undefined,
        budget(DEBUGGER_COMMAND_TIMEOUT_MS)
      ).catch(error => {
        initializationFailed(new Error(
          `Debugger initialization failed (${debuggerDetachReasons.get(tabId)?.reason || 'no detach event'}): ${error.message}`
        ));
      });
      await sendDebuggerCommandOnce(
        tabId,
        'Network.enable',
        undefined,
        budget(DEBUGGER_COMMAND_TIMEOUT_MS)
      ).catch(error => {
        initializationFailed(new Error(
          `Debugger initialization failed (${debuggerDetachReasons.get(tabId)?.reason || 'no detach event'}): ${error.message}`
        ));
      });
      readyTabIds.add(tabId);
    },
    Number.isFinite(deadlineAt) ? budget(DEBUGGER_CONNECTION_TIMEOUT_MS) : undefined
  );
}

async function handleAttach(message) {
  const tab = message.tabId ? { id: message.tabId } : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }
  await ensureDebugger(tab.id);
  // An explicit attach stays on the tab. Idle detach is only for one-off actions.
  if (message?.persist !== true) {
    scheduleDebuggerDetach(tab.id);
  }
  return { ok: true, tabId: tab.id, persisted: message?.persist === true };
}

async function handleDetach(message) {
  const tabId = message.tabId ?? [...state.attachedTabIds][0];
  if (!tabId) {
    return { ok: false, error: 'No debugger attached.' };
  }
  await detachDebugger(tabId);
  state.debuggerReadyTabIds?.delete(tabId);
  state.attachedTabIds.delete(tabId);
  clearDebuggerDetachTimer(tabId);
  debuggerOperationLocks.delete(tabId);
  debuggerActionLocks.delete(tabId);
  debuggerActiveOperationCounts.delete(tabId);
  fileInputOperationLocks.delete(tabId);
  return { ok: true, tabId };
}

async function captureCreatedClickPopups(parentTabId, click) {
  const createdTabs = [];
  const onCreated = tab => {
    if (tab.openerTabId === parentTabId &&
        Number.isSafeInteger(tab.id) && Number.isSafeInteger(tab.windowId)) {
      createdTabs.push({ id: tab.id, windowId: tab.windowId, openerTabId: parentTabId });
    }
  };
  chrome.tabs.onCreated.addListener(onCreated);
  try {
    const inputTiming = await click();
    return { inputTiming, createdTabs };
  } finally {
    chrome.tabs.onCreated.removeListener(onCreated);
  }
}

async function handleExecuteScript(message) {
  const deadlineAt = Date.now() + resolveNativeMessageTimeoutMs(message);
  const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  const url = tab.url || '';
  const isRestricted = isRestrictedUrl(url);
  if (isRestricted) {
    return {
      ok: false,
      error: 'Cannot execute script on a restricted URL. Navigate to a regular web page first.',
    };
  }

  const result = await withTabDebuggerActionLock(tab.id, async () => {
    // A caller may have timed out while another action owned this tab. Never
    // start its script later: the caller cannot safely determine its outcome.
    if (Date.now() >= deadlineAt) {
      return {
        ok: false,
        error: 'Script expired while waiting for its tab; no action was started.',
      };
    }
    // A hidden renderer can leave animation-driven loading overlays pending.
    // Establish its browser-native active context before reading actionability,
    // not only after a hit test has already refused input behind that overlay.
    // Focus emulation helps hidden renderers, but its missing Chrome callback must
    // not consume the script's entire budget. Scripting is an independent channel;
    // only a pre-script timeout may continue there, never replay an injected script.
    const focusDeadlineAt = Math.min(deadlineAt, Date.now() + 1000);
    let focusWarning;
    try {
      await withDebugger(tab.id, () =>
        sendDebuggerCommand(tab.id, 'Emulation.setFocusEmulationEnabled', {
          enabled: true,
        }, Math.max(1, focusDeadlineAt - Date.now())),
        focusDeadlineAt
      );
    } catch (error) {
      if (!/timed out|still settling/i.test(error?.message || '')) throw error;
      focusWarning = error.message;
    }
    if (Date.now() >= deadlineAt) {
      return { ok: false, error: 'Script expired before execution; no action was started.' };
    }
    const scriptResult = await executeScriptWithFallback(tab.id, message.code, deadlineAt);
    return focusWarning ? { ...scriptResult, focusWarning } : scriptResult;
  });
  if (result.ok) {
    return { ok: true, tabId: tab.id, result: result.result, ...(result.focusWarning ? { focusWarning: result.focusWarning } : {}) };
  }
  return { ok: false, error: result.error || 'Script execution failed' };
}

async function handleSetFileInputFiles(message) {
  const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  const url = tab.url || '';
  const isRestricted = isRestrictedUrl(url);
  if (isRestricted) {
    return {
      ok: false,
      error: 'Cannot set file input on restricted URL. Navigate to a web page first.',
    };
  }

  const selector =
    typeof message?.selector === 'string' && message.selector.trim()
      ? message.selector.trim()
      : 'input[type="file"]';
  const filePaths = Array.isArray(message?.files)
    ? message.files
    : Array.isArray(message?.filePaths)
      ? message.filePaths
      : [];
  const normalizedPaths = filePaths
    .filter(p => typeof p === 'string' && p.trim())
    .map(p => p.trim());
  if (normalizedPaths.length === 0) {
    return { ok: false, error: 'No file paths provided.' };
  }

  try {
    await withFileInputOperationLock(tab.id, async () => {
      await withTabDebuggerActionLock(tab.id, async () => {
        await withDebugger(tab.id, async () => {
          await sendDebuggerCommand(tab.id, 'DOM.enable');
          await sendDebuggerCommand(tab.id, 'Runtime.enable');
          await sendDebuggerCommand(tab.id, 'Page.enable');

          const doc = await sendDebuggerCommand(tab.id, 'DOM.getDocument', { depth: 1 });
          const rootNodeId = doc?.root?.nodeId;
          if (!rootNodeId) {
            throw new Error('CDP DOM.getDocument did not return a root nodeId.');
          }

          const query = await sendDebuggerCommand(tab.id, 'DOM.querySelector', {
            nodeId: rootNodeId,
            selector,
          });
          const nodeId = query?.nodeId;
          if (!nodeId) {
            throw new Error(`No element found for selector: ${selector}`);
          }

          const describe = await sendDebuggerCommand(tab.id, 'DOM.describeNode', { nodeId });
          const describedNode = describe?.node || null;
          const backendNodeId = describedNode?.backendNodeId;
          const attributes = Array.isArray(describedNode?.attributes)
            ? describedNode.attributes
            : [];
          const attrMap = {};
          for (let i = 0; i < attributes.length; i += 2) {
            const key = String(attributes[i] ?? '');
            const value = String(attributes[i + 1] ?? '');
            if (key) {
              attrMap[key] = value;
            }
          }

          const nodeName = String(describedNode?.nodeName || '').toLowerCase();
          const typeAttr = String(attrMap.type || '').toLowerCase();
          if (nodeName !== 'input' || typeAttr !== 'file') {
            throw new Error(
              `Resolved selector is not a file input (nodeName=${nodeName || 'unknown'}, type=${typeAttr || 'unknown'})`
            );
          }

          const attempts = [];
          const attemptSetFileInputFiles = async (mode, params) => {
            try {
              await sendDebuggerCommand(tab.id, 'DOM.setFileInputFiles', params);
              attempts.push({ mode, ok: true });
              return true;
            } catch (error) {
              attempts.push({
                mode,
                ok: false,
                error: String(error?.message || error || 'unknown_error'),
              });
              return false;
            }
          };

          const resolveNodeIdForTrustedClick = async () => {
            if (typeof nodeId === 'number') {
              return nodeId;
            }
            if (typeof backendNodeId === 'number') {
              try {
                const pushed = await sendDebuggerCommand(
                  tab.id,
                  'DOM.pushNodesByBackendIdsToFrontend',
                  {
                    backendNodeIds: [backendNodeId],
                  }
                );
                const frontNodeId = Array.isArray(pushed?.nodeIds) ? pushed.nodeIds[0] : null;
                if (typeof frontNodeId === 'number') {
                  return frontNodeId;
                }
              } catch {
                // Fall through.
              }
            }
            if (objectId) {
              try {
                const requested = await sendDebuggerCommand(tab.id, 'DOM.requestNode', {
                  objectId,
                });
                if (typeof requested?.nodeId === 'number') {
                  return requested.nodeId;
                }
              } catch {
                // Fall through.
              }
            }
            return null;
          };

          const dispatchTrustedClick = async () => {
            const clickableNodeId = await resolveNodeIdForTrustedClick();
            if (typeof clickableNodeId !== 'number') {
              return { ok: false, reason: 'node_resolution_failed' };
            }

            try {
              await sendDebuggerCommand(tab.id, 'DOM.scrollIntoViewIfNeeded', {
                nodeId: clickableNodeId,
              });
            } catch {}
            try {
              await sendDebuggerCommand(tab.id, 'DOM.focus', { nodeId: clickableNodeId });
            } catch {}

            const model = await sendDebuggerCommand(tab.id, 'DOM.getBoxModel', {
              nodeId: clickableNodeId,
            });
            const content = model?.model?.content;
            if (!Array.isArray(content) || content.length < 8) {
              return { ok: false, reason: 'missing_box_model', nodeId: clickableNodeId };
            }

            const xs = [content[0], content[2], content[4], content[6]].filter(Number.isFinite);
            const ys = [content[1], content[3], content[5], content[7]].filter(Number.isFinite);
            if (xs.length === 0 || ys.length === 0) {
              return { ok: false, reason: 'invalid_box_model', nodeId: clickableNodeId };
            }
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            const x = Math.round((minX + maxX) / 2);
            const y = Math.round((minY + maxY) / 2);

            await sendDebuggerCommand(tab.id, 'Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x,
              y,
              button: 'left',
              clickCount: 1,
            });
            await sendDebuggerCommand(tab.id, 'Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x,
              y,
              button: 'left',
              clickCount: 1,
            });
            await sendDebuggerCommand(tab.id, 'Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x,
              y,
              button: 'left',
              clickCount: 1,
            });

            return { ok: true, nodeId: clickableNodeId, x, y };
          };

          let setSucceeded = false;
          setSucceeded =
            (await attemptSetFileInputFiles('nodeId', { nodeId, files: normalizedPaths })) ||
            setSucceeded;

          if (!setSucceeded && typeof backendNodeId === 'number') {
            setSucceeded =
              (await attemptSetFileInputFiles('backendNodeId', {
                backendNodeId,
                files: normalizedPaths,
              })) || setSucceeded;
          }

          let objectId = null;
          if (!setSucceeded) {
            const evalResult = await sendDebuggerCommand(tab.id, 'Runtime.evaluate', {
              expression: `(() => document.querySelector(${JSON.stringify(selector)}))()`,
              awaitPromise: true,
              returnByValue: false,
            });
            objectId = evalResult?.result?.objectId || null;
            if (objectId) {
              setSucceeded =
                (await attemptSetFileInputFiles('objectId', {
                  objectId,
                  files: normalizedPaths,
                })) || setSucceeded;
            }
          }

          // Some pages only permit this after a chooser-initiating click path.
          let clickProbe = null;
          if (!setSucceeded) {
            let cdpClickProbe = null;
            try {
              await sendDebuggerCommand(tab.id, 'Page.setInterceptFileChooserDialog', {
                enabled: true,
              });
            } catch {}
            try {
              try {
                cdpClickProbe = await dispatchTrustedClick();
              } catch (error) {
                cdpClickProbe = {
                  ok: false,
                  reason: String(error?.message || error || 'cdp_click_failed'),
                };
              }
              const clickResult = await sendDebuggerCommand(tab.id, 'Runtime.evaluate', {
                expression: `(() => {
              const el = document.querySelector(${JSON.stringify(selector)});
              if (!el) return { ok: false, reason: 'element_not_found' };
              try {
                el.click();
                return { ok: true };
              } catch (error) {
                return { ok: false, reason: String(error?.message || error || 'click_failed') };
              }
            })()`,
                awaitPromise: true,
                returnByValue: true,
              });
              clickProbe = {
                cdpClick: cdpClickProbe,
                domClick: clickResult?.result?.value || null,
              };
            } catch (error) {
              clickProbe = {
                ok: false,
                reason: String(error?.message || error || 'click_probe_failed'),
              };
            } finally {
              try {
                await sendDebuggerCommand(tab.id, 'Page.setInterceptFileChooserDialog', {
                  enabled: false,
                });
              } catch {}
            }

            setSucceeded =
              (await attemptSetFileInputFiles('nodeId_after_click', {
                nodeId,
                files: normalizedPaths,
              })) || setSucceeded;

            if (!setSucceeded && typeof backendNodeId === 'number') {
              setSucceeded =
                (await attemptSetFileInputFiles('backendNodeId_after_click', {
                  backendNodeId,
                  files: normalizedPaths,
                })) || setSucceeded;
            }

            if (!setSucceeded && objectId) {
              setSucceeded =
                (await attemptSetFileInputFiles('objectId_after_click', {
                  objectId,
                  files: normalizedPaths,
                })) || setSucceeded;
            }
          }

          if (objectId) {
            try {
              await sendDebuggerCommand(tab.id, 'Runtime.releaseObject', { objectId });
            } catch {}
          }

          if (!setSucceeded && shouldRetryFileUploadViaNativeFetch(attempts)) {
            const preparedUpload = await sendSharedScriptRequest('uploadFiles:prepare', {
              files: normalizedPaths,
            });
            if (preparedUpload?.ok === true && Array.isArray(preparedUpload.files)) {
              const injectedUpload = await injectUploadFilesViaNativeFetch(
                tab.id,
                selector,
                preparedUpload.files
              );
              if (injectedUpload?.ok === true) {
                setSucceeded = true;
                attempts.push({
                  mode: 'nativeFetchInjection',
                  ok: true,
                });
              } else {
                attempts.push({
                  mode: 'nativeFetchInjection',
                  ok: false,
                  error: String(injectedUpload?.error || 'native_fetch_injection_failed'),
                });
              }
            } else {
              attempts.push({
                mode: 'nativeFetchPrepare',
                ok: false,
                error: String(preparedUpload?.error || 'native_upload_prepare_failed'),
              });
            }
          }

          if (!setSucceeded) {
            throw new Error(
              JSON.stringify({
                code: 'cdp_set_file_input_failed',
                selector,
                tabId: tab.id,
                url: String(tab.url || ''),
                input: {
                  nodeId,
                  backendNodeId: typeof backendNodeId === 'number' ? backendNodeId : null,
                  nodeName,
                  type: typeAttr,
                },
                attempts,
                clickProbe,
              })
            );
          }

          // Some apps rely on events in addition to the file list being set.
          // This is small (no base64) and keeps behavior closer to a real picker.
          await sendDebuggerCommand(tab.id, 'Runtime.evaluate', {
            expression: `(() => {
                const el = document.querySelector(${JSON.stringify(selector)});
                if (!el) return { ok: false, error: 'element-not-found' };
                try {
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  el.dispatchEvent(new Event('change', { bubbles: true }));
                } catch {}
                return { ok: true };
              })()`,
            returnByValue: true,
          });
        });
      });
    });

    return {
      ok: true,
      tabId: tab.id,
      selector,
      fileCount: normalizedPaths.length,
    };
  } catch (error) {
    return { ok: false, error: error?.message || 'Failed to set file input files.' };
  }
}

async function handleEvaluateRuntime(message) {
  const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }
  const result = await withTabDebuggerActionLock(tab.id, () =>
    withDebugger(tab.id, () =>
      sendDebuggerCommand(tab.id, 'Runtime.evaluate', {
        expression: message.expression || '',
        awaitPromise: true,
        returnByValue: true,
      })
    )
  );

  return { ok: true, tabId: tab.id, result };
}

async function handleGetNetworkLogs() {
  return { ok: true, logs: state.networkLogs };
}

async function handleResetDebugger(message) {
  const tabId = Number(message?.tabId);
  if (!Number.isInteger(tabId)) {
    return { ok: false, error: 'A concrete tabId is required to reset debugger ownership.' };
  }
  if (
    (debuggerActiveOperationCounts.get(tabId) || 0) > 0 ||
    debuggerConnectionPromises.has(tabId) ||
    debuggerOperationLocks.has(tabId) ||
    (fileInputActiveOperationCounts.get(tabId) || 0) > 0
  ) {
    return { ok: false, error: 'The target tab still has an active debugger operation.' };
  }

  // Do not enqueue reset behind the same action lock we are repairing. A caller can time out
  // while waiting for an earlier debugger action, leaving the per-tab lock tail unresolved even
  // though no debugger command is active. Dropping only this idle tab's stale lock records lets
  // the next exact-target capture reacquire the debugger without activating another tab/window.
  debuggerActionLocks.delete(tabId);
  fileInputOperationLocks.delete(tabId);
  clearDebuggerDetachTimer(tabId);
  state.debuggerReadyTabIds?.delete(tabId);
  state.attachedTabIds.delete(tabId);
  await detachDebugger(tabId).catch(() => undefined);
  return { ok: true, tabId };
}

async function handleCaptureScreenshot(message) {
  const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  const screenshotWaitTimeoutMs =
    typeof message?.timeoutMs === 'number' && Number.isFinite(message.timeoutMs)
      ? Math.max(500, Math.min(Math.floor(message.timeoutMs), 10000))
      : 4000;
  const deadlineAt = Date.now() + screenshotWaitTimeoutMs;
  const remainingBudget = () => {
    const remaining = deadlineAt - Date.now();
    if (remaining <= 0) throw new Error('Screenshot deadline exceeded');
    return remaining;
  };
  const waitForTabDebuggerIdle = async (tabId, timeoutMs) => {
    const deadlineMs = Date.now() + timeoutMs;
    while (true) {
      const activeOps = debuggerActiveOperationCounts.get(tabId) || 0;
      const debuggerLock = debuggerActionLocks.get(tabId);
      const fileLock = fileInputOperationLocks.get(tabId);
      if (activeOps <= 0 && !debuggerLock && !fileLock) {
        return true;
      }

      if (Date.now() >= deadlineMs) {
        return false;
      }

      const pendingLocks = [debuggerLock, fileLock]
        .filter(Boolean)
        .map(lock => Promise.resolve(lock).catch(() => undefined));
      if (pendingLocks.length > 0) {
        await Promise.race([
          Promise.allSettled(pendingLocks),
          new Promise(resolve => setTimeout(resolve, 120)),
        ]);
      } else {
        await new Promise(resolve => setTimeout(resolve, 120));
      }
    }
  };

  const readyForCapture = await waitForTabDebuggerIdle(
    tab.id,
    Math.min(1000, screenshotWaitTimeoutMs)
  );
  if (!readyForCapture) {
    return {
      ok: false,
      error: 'Screenshot skipped because the target tab is busy with another debugger operation.',
    };
  }

  const allowFocus = message?.allowFocus === true;
  // Agent tabs run in the background. CDP `fromSurface: true` reads the GPU
  // compositor, which is empty for non-visible tabs and yields a black image.
  const fromSurface = typeof message?.fromSurface === 'boolean' ? message.fromSurface : false;
  const captureFormat = message?.format === 'png' ? 'png' : 'jpeg';
  let captureError = 'CDP screenshot returned no image';

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await withTabDebuggerActionLock(
        tab.id,
        async () => {
          remainingBudget();
          return await withDebugger(
            tab.id,
            async () => {
              await sendDebuggerCommand(tab.id, 'Page.enable', undefined, remainingBudget());
              return await captureDebuggerScreenshot(
                tab.id,
                {
                  format: captureFormat,
                  ...(captureFormat === 'jpeg' ? { quality: 82 } : {}),
                  fromSurface,
                  captureBeyondViewport: false,
                },
                remainingBudget
              );
            },
            deadlineAt
          );
        },
        remainingBudget()
      );
      if (result && result.data) {
        return { ok: true, dataUrl: `data:image/${captureFormat};base64,${result.data}` };
      }
      captureError = 'CDP screenshot returned no image';
    } catch (error) {
      captureError = error?.message || String(error);
    }

    if (attempt === 0) {
      // Cross-document navigation can invalidate Chrome's debugger attachment
      // before onDetach reaches this service worker. Reset only this retained tab,
      // then let ensureDebugger reacquire it without activating the tab or window.
      await withTabOperationLock(
        tab.id,
        async () => {
          // A live-frame retry must not detach another action while it initializes.
          if ((debuggerActiveOperationCounts.get(tab.id) || 0) > 0) return;
          clearDebuggerDetachTimer(tab.id);
          state.debuggerReadyTabIds?.delete(tab.id);
          state.attachedTabIds.delete(tab.id);
          await detachDebugger(tab.id).catch(() => undefined);
        },
        Math.max(1, deadlineAt - Date.now())
      ).catch(() => undefined);
    }
  }

  if (!allowFocus) {
    return {
      ok: false,
      error: `${captureError}; allowFocus is false, refusing to use captureVisibleTab.`,
    };
  }

  if (!tab.windowId) {
    return { ok: false, error: 'No active window found for screenshot.' };
  }

  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    return { ok: true, dataUrl };
  } catch (error) {
    return { ok: false, error: error?.message || 'Failed to capture screenshot' };
  }
}

async function handleStatus() {
  const probe = await probeUserScriptsSupport();
  const fileSchemeAccessAllowed = await getFileSchemeAccessAllowed();
  if (probe) {
    state.userScriptsSupported = probe.supported;
    if (!probe.supported) {
      if (probe.error) {
        state.userScriptsLastError = probe.error;
      }
      state.userScriptsEnabled = false;
      state.userScriptsConfigured = false;
      state.userScriptsRegistered = 0;
    } else if (
      typeof state.userScriptsLastError === 'string' &&
      state.userScriptsLastError.toLowerCase().includes('user scripts')
    ) {
      state.userScriptsLastError = null;
      if (state.userScriptsEnabled === false) {
        state.userScriptsEnabled = true;
      }
    }
  }
  if (supportsUserScripts()) {
    await ensureScriptsLoaded();
    await syncUserScriptRegistrations(state.userScripts);
  }
  return {
    ok: true,
    attachedTabId: [...state.attachedTabIds][0] ?? null, // backward compat: first attached tab
    attachedTabIds: [...state.attachedTabIds],
    networkLogCount: state.networkLogs.length,
    activeDownloads: state.downloads.size,
    protocolVersion: 2,
    capabilities: [
      'pacedKeyEvents',
      'attach',
      'sendDebuggerCommand',
      'executeScript',
      'credentialAutofill',
      'googleAppPasswordTransfer',
      'captureScreenshot',
      'reloadExtension',
    ],
    extensionId: chrome.runtime.id,
    extensionVersion: chrome.runtime.getManifest()?.version || null,
    userScriptsSupported: supportsUserScripts(),
    userScriptsEnabled: state.userScriptsEnabled,
    userScriptsRegistered: state.userScriptsRegistered,
    userScriptsConfigured: state.userScriptsConfigured,
    userScriptsLastError: state.userScriptsLastError,
    fileSchemeAccessAllowed,
    nativeMessageSerialQueueDepth,
  };
}

async function handleDownload(message) {
  const { url, fileName, streamId, saveAs } = message;

  if (!url) {
    return { ok: false, error: 'url is required' };
  }

  try {
    // Start the download using Chrome's native downloads API
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download(
        {
          url,
          filename: fileName, // Chrome will auto-determine if not provided
          saveAs: saveAs || false, // Show save dialog
        },
        id => {
          const err = chrome.runtime.lastError;
          if (err) {
            reject(new Error(err.message));
            return;
          }
          resolve(id);
        }
      );
    });

    // Track the download
    state.downloads.set(downloadId, {
      streamId,
      url,
      fileName,
      startTime: Date.now(),
      status: 'in_progress',
    });

    return { ok: true, downloadId, streamId };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function handleGetDownloadProgress(message) {
  const { downloadId } = message;

  if (!downloadId) {
    return { ok: false, error: 'downloadId is required' };
  }

  return new Promise((resolve, reject) => {
    chrome.downloads.search({ id: downloadId }, results => {
      const err = chrome.runtime.lastError;
      if (err) {
        resolve({ ok: false, error: err.message });
        return;
      }

      if (!results || results.length === 0) {
        resolve({ ok: false, error: 'Download not found' });
        return;
      }

      const download = results[0];
      const trackingInfo = state.downloads.get(downloadId);

      resolve({
        ok: true,
        downloadId,
        streamId: trackingInfo?.streamId,
        state: download.state,
        bytesReceived: download.bytesReceived,
        totalBytes: download.totalBytes,
        fileName: download.filename,
        url: download.url,
        paused: download.paused,
        canResume: download.canResume,
        error: download.error,
      });
    });
  });
}

async function handleListTabs() {
  const tabs = await chrome.tabs.query({});
  return {
    ok: true,
    tabs: tabs.map(tab => ({
      id: tab.id,
      index: tab.index,
      url: tab.url || tab.pendingUrl,
      title: tab.title,
      active: tab.active,
      windowId: tab.windowId,
    })),
  };
}

async function handleOpenTab(message) {
  const url = message?.url || 'about:blank';
  const fileSchemeAccessAllowed = isFileUrl(url) ? await getFileSchemeAccessAllowed() : undefined;
  const active = message?.active !== false;
  const newWindow = message?.newWindow === true;
  const waitForLoad = message?.waitForLoad === true;
  const windowId =
    typeof message?.windowId === 'number' && Number.isFinite(message.windowId)
      ? message.windowId
      : undefined;
  const timeoutMs =
    typeof message?.timeoutMs === 'number' && Number.isFinite(message.timeoutMs)
      ? Math.max(message.timeoutMs, 0)
      : 0;

  // Chrome on macOS may focus a newly-created window even when focused:false.
  // Refuse that operation instead of stealing focus and attempting another
  // focus-changing call to repair it afterward.
  if (newWindow && !active) {
    return {
      ok: false,
      error: 'Cannot create a background browser window without risking focus activation.',
      ...(fileSchemeAccessAllowed !== undefined ? { fileSchemeAccessAllowed } : {}),
    };
  }

  let created;
  try {
    created = newWindow
      ? await chrome.windows
          .create({
            url,
            focused: active,
          })
          .then(window => window?.tabs?.[0] || null)
      : await chrome.tabs.create({
          url,
          active,
          ...(typeof windowId === 'number' ? { windowId } : {}),
        });
  } catch (error) {
    return {
      ok: false,
      error: error?.message || 'Failed to open tab.',
      ...(fileSchemeAccessAllowed !== undefined ? { fileSchemeAccessAllowed } : {}),
    };
  }

  let finalTab = created;
  if (created?.id) {
    // Do not let the caller's automatic proof capture attach a debugger while Chrome is still
    // committing the initial navigation. That race can leave background tabs permanently blank.
    const readinessTimeoutMs =
      waitForLoad && timeoutMs > 0 ? timeoutMs : Math.min(timeoutMs || 5000, 5000);
    finalTab =
      (await waitForTabLoad(created.id, readinessTimeoutMs, {
        acceptTab: candidateTab => {
          const candidateUrl = String(candidateTab?.url || candidateTab?.pendingUrl || '').trim();
          return Boolean(candidateUrl && !candidateUrl.toLowerCase().startsWith('about:blank'));
        },
      }).catch(() => null)) || created;
  }

  return {
    ok: true,
    tabId: created?.id,
    url: finalTab?.url || finalTab?.pendingUrl || url,
    title: finalTab?.title || '',
    ...(fileSchemeAccessAllowed !== undefined ? { fileSchemeAccessAllowed } : {}),
  };
}

async function handleNavigateTab(message) {
  const targetUrl = message?.url;
  if (!targetUrl) {
    return { ok: false, error: 'url is required' };
  }
  if (isNavigationBlockedUrl(targetUrl)) {
    return { ok: false, error: 'Cannot navigate to a restricted URL.' };
  }

  const fileSchemeAccessAllowed = isFileUrl(targetUrl)
    ? await getFileSchemeAccessAllowed()
    : undefined;

  const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  try {
    const currentUrl = String(tab.url || tab.pendingUrl || '');
    const shouldWaitForLoad =
      message?.waitForLoad === true && !isHashOnlyNavigation(currentUrl, targetUrl);
    // Updating an inactive tab is background-safe on both macOS and Windows and avoids a slow
    // debugger attachment during navigation. Keep CDP for active tabs because tabs.update can
    // raise an active tab's background window on macOS.
    const navigationResult = tab.active
      ? await withTabDebuggerActionLock(tab.id, () =>
          withDebugger(tab.id, async () => {
            await sendDebuggerCommand(tab.id, 'Page.enable');
            return await sendDebuggerCommand(tab.id, 'Page.navigate', { url: targetUrl });
          })
        )
      : await chrome.tabs.update(tab.id, { url: targetUrl }).then(() => null);
    if (navigationResult?.errorText) {
      throw new Error(navigationResult.errorText);
    }

    let finalTab = await getTabById(tab.id).catch(() => null);
    if (shouldWaitForLoad) {
      const timeoutMs =
        typeof message?.timeoutMs === 'number' && Number.isFinite(message.timeoutMs)
          ? Math.max(message.timeoutMs, 0)
          : 12000;
      const loadedTab = await waitForTabLoad(tab.id, timeoutMs, {
        acceptTab: candidateTab => {
          const nextUrl = String(candidateTab?.url || candidateTab?.pendingUrl || '').trim();
          if (!nextUrl) {
            return false;
          }
          if (nextUrl === currentUrl) {
            return false;
          }
          if (nextUrl.toLowerCase().startsWith('about:blank')) {
            return false;
          }
          return true;
        },
      }).catch(() => null);
      finalTab = loadedTab || finalTab || (await getTabById(tab.id).catch(() => null));
    }

    return {
      ok: true,
      tabId: tab.id,
      url: finalTab?.url || targetUrl,
      title: finalTab?.title || '',
      ...(fileSchemeAccessAllowed !== undefined ? { fileSchemeAccessAllowed } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: error?.message || 'Failed to navigate tab.',
      ...(fileSchemeAccessAllowed !== undefined ? { fileSchemeAccessAllowed } : {}),
    };
  }
}

async function handleSetNetworkPolicy(message) {
  const tabId = Number.isFinite(message?.tabId) ? Number(message.tabId) : null;
  if (tabId === null || !Number.isInteger(tabId)) {
    return { ok: false, error: 'tabId is required' };
  }

  let tab = null;
  try {
    tab = await getTabById(tabId);
  } catch {
    // Ignore and fall through to a direct allowlist update.
  }
  if (!tab || !tab.id) {
    return { ok: false, error: 'No tab found for tabId.' };
  }

  const allowedOrigins = normalizeAllowedOrigins(message?.allowedOrigins);
  if (allowedOrigins.length === 0) {
    state.networkPolicies.delete(tabId);
    try {
      await applyNetworkPolicyRulesForTab(tabId, []);
    } catch (error) {
      console.warn(`Failed to clear network policy rules for tab ${tabId}:`, error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to clear network policy rules.',
      };
    }
    return {
      ok: true,
      tabId,
      allowedOrigins: [],
      active: false,
    };
  }

  state.networkPolicies.set(tabId, allowedOrigins);
  try {
    await applyNetworkPolicyRulesForTab(tabId, allowedOrigins);
  } catch (error) {
    console.warn(`Failed to apply network policy rules for tab ${tabId}:`, error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to apply network policy rules.',
    };
  }
  return {
    ok: true,
    tabId,
    allowedOrigins,
    active: true,
  };
}

async function handleCloseTab(message) {
  if (!message?.tabId) {
    return { ok: false, error: 'tabId is required' };
  }
  const tabId = Number(message.tabId);
  if (!Number.isInteger(tabId)) {
    return { ok: false, error: 'tabId must be an integer' };
  }
  try {
    await applyNetworkPolicyRulesForTab(tabId, []);
  } catch (error) {
    console.warn(`Failed to clear network policy rules for tab ${tabId}:`, error);
  }
  try {
    await chrome.tabs.remove(tabId);
    return { ok: true, tabId };
  } catch (error) {
    const messageText = error?.message || String(error);
    if (messageText.toLowerCase().includes('no tab with id')) {
      return { ok: true, tabId, alreadyClosed: true };
    }
    return { ok: false, error: messageText || 'Failed to close tab.' };
  }
}

async function handleSwitchTab(message) {
  if (!message?.tabId) {
    return { ok: false, error: 'tabId is required' };
  }
  const tabId = Number(message.tabId);
  if (!Number.isInteger(tabId)) {
    return { ok: false, error: 'tabId must be an integer' };
  }
  const tab = await getTabById(tabId).catch(() => null);
  if (!tab || !tab.id) {
    return { ok: false, error: `No tab with id: ${tabId}` };
  }
  const focusWindow = message?.focusWindow === true;
  if (focusWindow && tab.windowId) {
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (error) {
      return { ok: false, error: error?.message || 'Failed to focus tab window.' };
    }
  }
  try {
    await chrome.tabs.update(tabId, { active: true });
    return { ok: true, tabId };
  } catch (error) {
    return { ok: false, error: error?.message || 'Failed to activate tab.' };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Ensure native host connection on any message (MV3 service workers get suspended)
  connectToNativeHost();

  const handler = withBrowserActionIndicator(message, async () => {
    switch (message?.type) {
      case 'attach':
        return handleAttach(message);
      case 'detach':
        return handleDetach(message);
      case 'executeScript':
        return handleExecuteScript(message);

      case 'structuredDomAction': {
        const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
        if (!tab?.id) return { ok: false, error: 'Target tab not found.' };
        if (!(await ensureRecorderScriptReady(tab.id))) {
          return { ok: false, error: 'Content script unavailable for DOM action' };
        }
        const result = await sendTabMessage(tab.id, {
          ...message,
          type: 'aglit:structuredDomAction',
        });
        return { ...result, tabId: tab.id };
      }
      case 'setFileInputFiles':
        return handleSetFileInputFiles(message);
      case 'evalRuntime':
        return handleEvaluateRuntime(message);
      case 'getNetworkLogs':
        return handleGetNetworkLogs();
      case 'captureScreenshot':
        return handleCaptureScreenshot(message);
      case 'resetDebugger':
        return handleResetDebugger(message);
      case 'download':
        return handleDownload(message);
      case 'getDownloadProgress':
        return handleGetDownloadProgress(message);
      case 'listScripts':
        return listUserScripts();
      case 'toggleScript':
        return toggleUserScript(message);
      case 'updateScript':
        return updateUserScript(message);
      case 'deleteScript':
        return deleteUserScript(message);
      case 'status':
        return handleStatus();
      case 'listTabs':
        return handleListTabs();
      case 'openTab':
        return handleOpenTab(message);
      case 'setNetworkPolicy':
        return handleSetNetworkPolicy(message);
      case 'navigateTab':
        return handleNavigateTab(message);
      case 'closeTab':
        return handleCloseTab(message);
      case 'switchTab':
        return handleSwitchTab(message);
      case 'startActionRecording':
        return handleStartActionRecording(message);
      case 'stopActionRecording':
        return handleStopActionRecording();
      case 'addActionRecordingNote':
        return handleAddActionRecordingNote(message);
      case 'getActionRecordingStatus':
        return getActionRecordingStatus();
      case 'createWebToolTask':
        return handleCreateWebToolTask(message);
      case 'getNativeStatus':
        return {
          ok: true,
          connected: hasNativeHostConnection(),
          connectedHosts: getConnectedNativeHostNames(),
        };
      case 'recordActionEvent':
        return handleRecordActionEvent(message, sender);
      case 'recorderReady':
        return handleRecorderReady(sender);
      default:
        return { ok: false, error: 'Unknown message type.' };
    }
  });

  handler
    .then(response => sendResponse(response))
    .catch(error => sendResponse({ ok: false, error: error.message }));

  return true;
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source?.tabId || !state.attachedTabIds.has(source.tabId)) {
    return;
  }

  if (method === 'Network.requestWillBeSent') {
    pushNetworkLog({
      type: 'request',
      requestId: params.requestId,
      url: params.request?.url,
      method: params.request?.method,
      timestamp: Date.now(),
    });
  } else if (method === 'Network.responseReceived') {
    pushNetworkLog({
      type: 'response',
      requestId: params.requestId,
      url: params.response?.url,
      status: params.response?.status,
      mimeType: params.response?.mimeType,
      timestamp: Date.now(),
    });
  } else if (method === 'Network.loadingFinished') {
    pushNetworkLog({
      type: 'finished',
      requestId: params.requestId,
      encodedDataLength: params.encodedDataLength,
      timestamp: Date.now(),
    });
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source?.tabId) {
    state.debuggerReadyTabIds?.delete(source.tabId);
    state.attachedTabIds.delete(source.tabId);
    clearDebuggerDetachTimer(source.tabId);
    debuggerDetachReasons.set(source.tabId, { reason, at: Date.now() });
    if (debuggerDetachReasons.size > 128)
      debuggerDetachReasons.delete(debuggerDetachReasons.keys().next().value);
    // In-flight operations own their locks/counts until their finally blocks run.
    // A delayed detach event must not erase a newer operation's synchronization.
  }
});

// ─── User Script Handling ────────────────────────────────────────────────────

if (supportsUserScripts()) {
  fireAndForget(ensureScriptsLoaded(), 'ensureScriptsLoaded');
}

chrome.action.setBadgeBackgroundColor({ color: SCRIPT_BADGE_COLOR });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SCRIPT_STORAGE_KEY]) {
    return;
  }
  const nextValue = changes[SCRIPT_STORAGE_KEY].newValue;
  state.userScripts = Array.isArray(nextValue) ? nextValue : [];
  state.scriptsLoaded = true;
  fireAndForget(syncUserScriptRegistrations(state.userScripts), 'syncUserScriptRegistrations');
  updateBadgeForActiveTab();
});

chrome.tabs.onActivated.addListener(async activeInfo => {
  const tab = await getTabById(activeInfo.tabId).catch(() => null);
  if (!tab || !tab.id) {
    return;
  }
  const url = tab.url || tab.pendingUrl || '';
  fireAndForget(updateBadgeForTab(tab.id, url), 'updateBadgeForTab:onActivated');

  const recording = state.actionRecording;
  if (!recording?.active) {
    return;
  }
  if (isRestrictedUrl(url)) {
    return;
  }

  if (!recording.trackedTabIds.has(tab.id)) {
    recording.trackedTabIds.add(tab.id);
    recording.lastPageStateByTab?.set(tab.id, {
      url: String(url || ''),
      title: String(tab.title || ''),
    });
    fireAndForget(startRecorderForTab(tab.id, recording), 'startRecorderForTab:onActivated');
    fireAndForget(
      ensureRecordingIndicatorForTab(tab.id, 'Aglit is recording your actions'),
      'ensureRecordingIndicatorForTab:onActivated'
    );
    appendActionRecordingEvent(recording, {
      eventType: 'tab_activated',
      tabId: tab.id,
      url: String(url || ''),
      title: String(tab.title || ''),
      details: {
        source: 'tabs.onActivated',
      },
    });
  } else {
    fireAndForget(
      ensureRecordingIndicatorForTab(tab.id, 'Aglit is recording your actions'),
      'ensureRecordingIndicatorForTab:onActivated:existing'
    );
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tabId) {
    return;
  }

  const url = tab?.url || tab?.pendingUrl || changeInfo.url || '';
  if (changeInfo.status === 'loading') {
    state.scriptRuns.delete(tabId);
    fireAndForget(
      runScriptsForTab(tabId, url, 'document_start'),
      'runScriptsForTab:document_start'
    );
  }
  if (changeInfo.status === 'complete') {
    fireAndForget(runScriptsForTab(tabId, url, 'document_idle'), 'runScriptsForTab:document_idle');
  }
  if (tab?.active && (changeInfo.status || changeInfo.url)) {
    fireAndForget(updateBadgeForTab(tabId, url), 'updateBadgeForTab:onUpdated');
  }

  const recording = state.actionRecording;
  if (recording?.active && recording.trackedTabIds.has(tabId) && changeInfo.status === 'complete') {
    fireAndForget(startRecorderForTab(tabId, recording), 'startRecorderForTab:onUpdated');
    fireAndForget(
      ensureRecordingIndicatorForTab(tabId, 'Aglit is recording your actions'),
      'ensureRecordingIndicatorForTab:onUpdated'
    );
  }
  if (recording?.active && recording?.trackedTabIds?.has(tabId)) {
    const nextUrl = String(tab?.url || tab?.pendingUrl || changeInfo.url || '');
    const nextTitle = String(tab?.title || '');
    const previous = recording.lastPageStateByTab?.get(tabId) || { url: '', title: '' };
    const urlChanged = nextUrl.length > 0 && nextUrl !== String(previous.url || '');
    const titleChanged = nextTitle.length > 0 && nextTitle !== String(previous.title || '');
    if (urlChanged || titleChanged) {
      appendActionRecordingEvent(recording, {
        eventType: 'navigation',
        tabId,
        url: nextUrl,
        title: nextTitle,
        details: {
          status: changeInfo.status || null,
          previousUrl: String(previous.url || ''),
          previousTitle: String(previous.title || ''),
          source:
            typeof changeInfo.url === 'string'
              ? 'url-change'
              : changeInfo.status === 'complete'
                ? 'page-complete'
                : 'tab-update',
        },
      });
      recording.lastPageStateByTab?.set(tabId, { url: nextUrl, title: nextTitle });
    }
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  state.scriptRuns.delete(tabId);
  state.networkPolicies.delete(tabId);
  state.indicatorTabIds.delete(tabId);
  state.recordingIndicatorTabIds.delete(tabId);
  debuggerOperationLocks.delete(tabId);
  debuggerActionLocks.delete(tabId);
  debuggerActiveOperationCounts.delete(tabId);
  fileInputOperationLocks.delete(tabId);
  void applyNetworkPolicyRulesForTab(tabId, []).catch(error => {
    console.warn(`Failed to clear network policy rules for removed tab ${tabId}:`, error);
  });
  const recording = state.actionRecording;
  if (recording?.trackedTabIds?.has(tabId)) {
    recording.trackedTabIds.delete(tabId);
  }
  recording?.lastPageStateByTab?.delete(tabId);
});

// ─── Download Progress Tracking ───────────────────────────────────────────────

chrome.downloads.onChanged.addListener(delta => {
  const downloadId = delta.id;
  const trackingInfo = state.downloads.get(downloadId);

  if (!trackingInfo) {
    return; // Not tracking this download
  }

  const progressUpdate = {
    type: 'downloadProgress',
    downloadId,
    streamId: trackingInfo.streamId,
    delta,
  };

  // State change (in_progress, interrupted, complete)
  if (delta.state) {
    progressUpdate.state = delta.state.current;
    trackingInfo.status = delta.state.current;

    if (delta.state.current === 'complete') {
      progressUpdate.completedAt = Date.now();
      progressUpdate.duration = Date.now() - trackingInfo.startTime;
    }
  }

  // Progress update (bytes received)
  if (delta.bytesReceived) {
    progressUpdate.bytesReceived = delta.bytesReceived.current;
  }

  if (delta.totalBytes) {
    progressUpdate.totalBytes = delta.totalBytes.current;
  }

  // File path available (only on completion)
  if (delta.filename) {
    progressUpdate.fileName = delta.filename.current;
  }

  // Error
  if (delta.error) {
    progressUpdate.error = delta.error.current;
  }

  // Pause/resume state
  if (delta.paused !== undefined) {
    progressUpdate.paused = delta.paused.current;
  }

  for (const port of getConnectedNativePorts()) {
    try {
      port.postMessage(progressUpdate);
    } catch (error) {
      console.warn('[Aglit] Failed to send download progress:', error.message);
    }
  }

  // Clean up completed/failed downloads after a delay
  if (delta.state?.current === 'complete' || delta.state?.current === 'interrupted') {
    setTimeout(() => {
      state.downloads.delete(downloadId);
    }, 60000); // Keep for 1 minute after completion
  }
});

// ─── Native Messaging Support ────────────────────────────────────────────────
// Listen for messages from the desktop app via native messaging

const NATIVE_HOSTS = {
  dev: 'com.aglit.ai.chrome_bridge.dev',
  prod: 'com.aglit.ai.chrome_bridge.prod',
};
const NATIVE_HOST_KEEPALIVE_ALARM = 'aglit-native-host-keepalive';
const NATIVE_HOST_KEEPALIVE_MINUTES = 1;
const nativePortsByHostName = new Map();
const readyNativeHostNames = new Set();
const nativeHostReconnectTimers = new Map();
const nativeHostReconnectAttempts = new Map();
const NATIVE_HOST_RECONNECT_BASE_MS = 500;
const NATIVE_HOST_RECONNECT_MAX_MS = 8000;
const NATIVE_MESSAGE_RESULT_CACHE_TTL_MS = 45000;
const nativeMessageInFlightByClientRequestId = new Map();
const nativeMessageResultCacheByClientRequestId = new Map();
let offscreenKeepalivePort = null;
let offscreenSetupPromise = null;

function normalizeClientRequestId(message) {
  if (typeof message?.clientRequestId !== 'string') {
    return '';
  }
  return message.clientRequestId.trim();
}

function cloneNativeMessageResult(value) {
  if (!value || typeof value !== 'object') {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return { ...value };
  }
}

function purgeExpiredNativeMessageResultCache(now = Date.now()) {
  for (const [clientRequestId, entry] of nativeMessageResultCacheByClientRequestId.entries()) {
    if (!entry || typeof entry.expiresAt !== 'number' || entry.expiresAt <= now) {
      nativeMessageResultCacheByClientRequestId.delete(clientRequestId);
    }
  }
}

function getNativeHostCandidates() {
  const profile = globalThis.AGLIT_NATIVE_HOST_PROFILE;
  if (profile === 'dev' || profile === 'prod') {
    return [NATIVE_HOSTS[profile]];
  }
  if (profile != null) {
    throw new Error('Invalid prepared native host profile');
  }
  const manifest = chrome.runtime.getManifest();
  const isStoreBuild = typeof manifest?.update_url === 'string' && manifest.update_url.length > 0;
  return isStoreBuild ? [NATIVE_HOSTS.prod] : [NATIVE_HOSTS.dev];
}

function getConnectedNativeHostNames() {
  return getNativeHostCandidates().filter(
    hostName => nativePortsByHostName.has(hostName) && readyNativeHostNames.has(hostName)
  );
}

function getConnectedNativePorts() {
  return getConnectedNativeHostNames()
    .map(hostName => nativePortsByHostName.get(hostName))
    .filter(Boolean);
}

function getPrimaryNativePort() {
  return getConnectedNativePorts()[0] || null;
}

function hasNativeHostConnection() {
  return getPrimaryNativePort() !== null;
}

function scheduleNativeHostKeepalive() {
  try {
    chrome.alarms.create(NATIVE_HOST_KEEPALIVE_ALARM, {
      periodInMinutes: NATIVE_HOST_KEEPALIVE_MINUTES,
    });
  } catch (error) {
    console.warn('[Aglit] Failed to schedule native host keepalive:', error.message);
  }
}

async function ensureOffscreenDocument() {
  if (!chrome.offscreen?.createDocument) {
    return;
  }
  if (offscreenSetupPromise) {
    await offscreenSetupPromise;
    return;
  }
  const setupPromise = (async () => {
    try {
      if (chrome.offscreen.hasDocument) {
        const hasDoc = await chrome.offscreen.hasDocument();
        if (hasDoc) {
          return;
        }
      }
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['DOM_PARSER'],
        justification: 'Keep native messaging connection alive for the desktop app.',
      });
    } catch (error) {
      console.warn('[Aglit] Failed to create offscreen document:', error.message);
    }
  })();
  offscreenSetupPromise = setupPromise;
  try {
    await setupPromise;
  } finally {
    if (offscreenSetupPromise === setupPromise) {
      offscreenSetupPromise = null;
    }
  }
}

function scheduleNativeHostReconnect(hostName) {
  if (nativeHostReconnectTimers.has(hostName)) {
    return;
  }
  const attempts = nativeHostReconnectAttempts.get(hostName) || 0;
  const delay = Math.min(
    NATIVE_HOST_RECONNECT_MAX_MS,
    NATIVE_HOST_RECONNECT_BASE_MS * 2 ** attempts
  );
  nativeHostReconnectAttempts.set(hostName, Math.min(attempts + 1, 10));
  const timer = setTimeout(() => {
    nativeHostReconnectTimers.delete(hostName);
    connectToNativeHostName(hostName);
  }, delay);
  nativeHostReconnectTimers.set(hostName, timer);
}

function markNativeHostReady(nativeHostName) {
  if (readyNativeHostNames.has(nativeHostName)) {
    return;
  }
  readyNativeHostNames.add(nativeHostName);
  nativeHostReconnectAttempts.set(nativeHostName, 0);
  const reconnectTimer = nativeHostReconnectTimers.get(nativeHostName);
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    nativeHostReconnectTimers.delete(nativeHostName);
  }
  fireAndForget(hydrateScriptsFromSharedStore(state.userScripts), 'hydrateScriptsFromSharedStore');
}

function connectToNativeHostName(nativeHostName) {
  if (nativePortsByHostName.has(nativeHostName)) {
    return;
  }

  try {
    const nativePort = chrome.runtime.connectNative(nativeHostName);
    nativePortsByHostName.set(nativeHostName, nativePort);

    nativePort.onMessage.addListener(async message => {
      const responsePort = nativePort;
      // Older packaged hosts do not emit nativeHostReady. Any framed message proves
      // the native transport is alive, so promote it before processing that message.
      markNativeHostReady(nativeHostName);
      if (message?.type === 'nativeHostReady') {
        return;
      }
      if (message?.requestId && sharedScriptRequests.has(message.requestId)) {
        const resolver = sharedScriptRequests.get(message.requestId);
        sharedScriptRequests.delete(message.requestId);
        resolver(message);
        return;
      }
      if (message?.requestId && nativeHostDirectRequests.has(message.requestId)) {
        const resolver = nativeHostDirectRequests.get(message.requestId);
        nativeHostDirectRequests.delete(message.requestId);
        resolver(message);
        return;
      }
      try {
        const timeoutMs = resolveNativeMessageTimeoutMs(message);
        const response = await withTimeout(
          runNativeMessage(message, () => handleNativeMessage(message)),
          timeoutMs,
          `Native message "${message?.type || 'unknown'}" timed out after ${timeoutMs}ms`
        );
        const responsePayload =
          response && typeof response === 'object'
            ? { ...response }
            : { ok: true, result: response };
        // Include requestId in response for request routing
        if (message.requestId) {
          responsePayload.requestId = message.requestId;
        }
        postNativeMessage(responsePort, responsePayload);
      } catch (error) {
        const errorMessage = error?.message || String(error);
        if (errorMessage.toLowerCase().includes('timed out')) {
          console.warn('[Aglit] Native message timed out:', {
            type: message?.type || 'unknown',
            requestId: message?.requestId || null,
            error: errorMessage,
          });
        }
        postNativeMessage(responsePort, {
          ok: false,
          error: errorMessage,
          requestId: message.requestId,
        });
      }
    });

    nativePort.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError;
      if (err) {
        console.warn('[Aglit] Native host disconnected:', nativeHostName, err.message);
      }
      if (nativePortsByHostName.get(nativeHostName) === nativePort) {
        nativePortsByHostName.delete(nativeHostName);
      }
      readyNativeHostNames.delete(nativeHostName);
      if (!hasNativeHostConnection()) {
        sharedScriptRequests.clear();
        nativeHostDirectRequests.clear();
      }
      nativeMessageInFlightByClientRequestId.clear();
      nativeMessageResultCacheByClientRequestId.clear();
      scheduleNativeHostReconnect(nativeHostName);
    });

    console.log('[Aglit] Connected to native messaging host:', nativeHostName);
  } catch (error) {
    console.warn('[Aglit] Failed to connect to native host:', nativeHostName, error.message);
    nativePortsByHostName.delete(nativeHostName);
    scheduleNativeHostReconnect(nativeHostName);
  }
}

function connectToNativeHost() {
  for (const nativeHostName of getNativeHostCandidates()) {
    connectToNativeHostName(nativeHostName);
  }
}

function ensureNativeHostConnection() {
  scheduleNativeHostKeepalive();
  connectToNativeHost();
  fireAndForget(ensureOffscreenDocument(), 'ensureOffscreenDocument');
}

// Ensure the keepalive alarm + native host connection whenever the service worker boots.
ensureNativeHostConnection();
fireAndForget(resetBrowserActionIndicators(), 'resetBrowserActionIndicators:startup');

chrome.runtime.onInstalled.addListener(() => {
  ensureNativeHostConnection();
});

chrome.runtime.onStartup.addListener(() => {
  ensureNativeHostConnection();
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm?.name === NATIVE_HOST_KEEPALIVE_ALARM) {
    connectToNativeHost();
  }
});

chrome.runtime.onConnect.addListener(port => {
  if (port?.name !== 'aglit-offscreen-keepalive') {
    return;
  }
  offscreenKeepalivePort = port;
  port.onMessage.addListener(() => {
    if (!hasNativeHostConnection()) {
      connectToNativeHost();
    }
  });
  port.onDisconnect.addListener(() => {
    if (offscreenKeepalivePort === port) {
      offscreenKeepalivePort = null;
    }
    fireAndForget(ensureOffscreenDocument(), 'ensureOffscreenDocument:port-disconnect');
  });
});

async function handleNativeMessage(message) {
  const clientRequestId = normalizeClientRequestId(message);
  const messageType = typeof message?.type === 'string' ? message.type : '';
  if (!clientRequestId) {
    return await handleNativeMessageCore(message);
  }

  const now = Date.now();
  purgeExpiredNativeMessageResultCache(now);
  const cached = nativeMessageResultCacheByClientRequestId.get(clientRequestId);
  if (cached && cached.type === messageType && cached.expiresAt > now) {
    return cloneNativeMessageResult(cached.response);
  }

  const inFlight = nativeMessageInFlightByClientRequestId.get(clientRequestId);
  if (inFlight && inFlight.type === messageType) {
    return cloneNativeMessageResult(await inFlight.promise);
  }

  const executionPromise = (async () => {
    const response = await handleNativeMessageCore(message);
    nativeMessageResultCacheByClientRequestId.set(clientRequestId, {
      type: messageType,
      response: cloneNativeMessageResult(response),
      expiresAt: Date.now() + NATIVE_MESSAGE_RESULT_CACHE_TTL_MS,
    });
    return response;
  })();

  nativeMessageInFlightByClientRequestId.set(clientRequestId, {
    type: messageType,
    promise: executionPromise,
  });

  try {
    return cloneNativeMessageResult(await executionPromise);
  } finally {
    const current = nativeMessageInFlightByClientRequestId.get(clientRequestId);
    if (current?.promise === executionPromise) {
      nativeMessageInFlightByClientRequestId.delete(clientRequestId);
    }
  }
}

async function handleNativeExtensionReload(message) {
  const extensionId = chrome.runtime.id;
  const extensionVersion = chrome.runtime.getManifest()?.version || null;
  if (
    message?.expectedExtensionId !== extensionId ||
    typeof message?.expectedVersion !== 'string' ||
    !message.expectedVersion.trim()
  ) {
    return {
      ok: false,
      error: 'Extension reload requires the exact extension identity and target version.',
    };
  }
  if (extensionVersion === message.expectedVersion) {
    return { ok: true, reloadScheduled: false, extensionId, extensionVersion };
  }
  const installType = await new Promise(resolve => {
    if (!chrome.management?.getSelf) return resolve(null);
    const timer = setTimeout(() => resolve(null), 1000);
    chrome.management.getSelf(info => {
      clearTimeout(timer);
      resolve(info?.installType || null);
    });
  });
  if (!installType)
    return { ok: false, error: 'Cannot establish the extension installation type.' };
  if (installType !== 'development') {
    // Installed CRXs must download an update through Chrome's configured policy URL.
    // A runtime reload alone cannot replace the currently installed CRX bytes.
    const update = await new Promise(resolve => {
      const timer = setTimeout(() => resolve({ status: 'timeout' }), 6000);
      chrome.runtime.requestUpdateCheck((status, details) => {
        clearTimeout(timer);
        resolve({ status, version: details?.version });
      });
    });
    if (update.status !== 'update_available' || update.version !== message.expectedVersion) {
      return {
        ok: false,
        error: 'Chrome has not made the exact expected extension update available.',
        updateStatus: update.status,
      };
    }
  }
  // Acknowledge on the authenticated native channel before this worker disconnects.
  // Reload only this extension: Chrome, profiles, windows, and tabs remain running.
  setTimeout(() => chrome.runtime.reload(), 250);
  return { ok: true, reloadScheduled: true, extensionId, extensionVersion };
}

async function handleNativeMessageCore(message) {
  return await withBrowserActionIndicator(message, async () => {
    switch (message?.type) {
      case 'credentialAutofill':
        return handleCredentialAutofill(message);
      case 'googleAppPasswordTransfer':
        return handleGoogleAppPasswordTransfer(message);
      case 'attach':
        return handleAttach(message);
      case 'detach':
        return handleDetach(message);

      case 'reloadExtension':
        return handleNativeExtensionReload(message);

      case 'ping':
        return { ok: true, message: 'pong' };

      case 'executeScript':
        return handleExecuteScript(message);

      case 'setFileInputFiles': {
        const response = await handleSetFileInputFiles(message);
        return response;
      }

      case 'evalRuntime': {
        const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
        if (!tab || !tab.id) {
          return { ok: false, error: 'No active tab found.' };
        }
        const result = await withDebugger(tab.id, () =>
          sendDebuggerCommand(tab.id, 'Runtime.evaluate', {
            expression: message.expression || '',
            awaitPromise: true,
            returnByValue: true,
          })
        );
        return { ok: true, tabId: tab.id, result };
      }

      case 'getPageInfo': {
        const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
        if (!tab) {
          return { ok: false, error: 'No active tab found.' };
        }
        return { ok: true, title: tab.title, url: tab.url };
      }

      case 'status':
        return handleStatus();

      case 'download':
        return handleDownload(message);

      case 'getDownloadProgress':
        return handleGetDownloadProgress(message);

      case 'getNetworkLogs':
        return handleGetNetworkLogs();

      case 'captureScreenshot':
        return handleCaptureScreenshot(message);

      case 'resetDebugger':
        return handleResetDebugger(message);

      case 'addScript':
        return addUserScript(message);
      case 'updateScript':
        return updateUserScript(message);

      case 'dispatchMouseClick': {
        if (!(typeof message?.tabId === 'number' && Number.isFinite(message.tabId))) {
          return { ok: false, error: 'dispatchMouseClick requires tabId' };
        }
        const tab = await getTabById(message.tabId);
        if (!tab || !tab.id) {
          return { ok: false, error: 'Target tab not found.' };
        }
        try {
          const { inputTiming, createdTabs } = await captureCreatedClickPopups(
            tab.id, () => dispatchMouseClick(tab.id, message)
          );
          return { ok: true, tabId: tab.id, inputTiming, createdTabs };
        } catch (error) {
          return { ok: false, error: error?.message || 'Failed to dispatch mouse click' };
        }
      }

      case 'dispatchMouseWheel': {
        if (!(typeof message?.tabId === 'number' && Number.isFinite(message.tabId))) {
          return { ok: false, error: 'dispatchMouseWheel requires tabId' };
        }
        const tab = await getTabById(message.tabId);
        if (!tab || !tab.id) {
          return { ok: false, error: 'Target tab not found.' };
        }
        try {
          await dispatchMouseWheel(tab.id, message);
          return { ok: true, tabId: tab.id };
        } catch (error) {
          return { ok: false, error: error?.message || 'Failed to dispatch mouse wheel' };
        }
      }

      case 'dispatchKeyEvent': {
        if (!(typeof message?.tabId === 'number' && Number.isFinite(message.tabId))) {
          return { ok: false, error: 'dispatchKeyEvent requires tabId' };
        }
        const tab = await getTabById(message.tabId);
        if (!tab || !tab.id) {
          return { ok: false, error: 'Target tab not found.' };
        }
        try {
          await dispatchKeyEvent(tab.id, message);
          return { ok: true, tabId: tab.id };
        } catch (error) {
          return { ok: false, error: error?.message || 'Failed to dispatch key event' };
        }
      }

      case 'insertText': {
        if (!(typeof message?.tabId === 'number' && Number.isFinite(message.tabId))) {
          return { ok: false, error: 'insertText requires tabId' };
        }
        const tab = await getTabById(message.tabId);
        if (!tab || !tab.id) {
          return { ok: false, error: 'Target tab not found.' };
        }
        try {
          await insertText(tab.id, message.text);
          return { ok: true, tabId: tab.id };
        } catch (error) {
          return { ok: false, error: error?.message || 'Failed to insert text' };
        }
      }

      case 'sendDebuggerCommand': {
        const method = message?.method;
        const params = message?.params || {};
        if (!method || typeof method !== 'string') {
          return { ok: false, error: 'method is required for sendDebuggerCommand' };
        }
        if (!(typeof message?.tabId === 'number' && Number.isFinite(message.tabId))) {
          return { ok: false, error: 'sendDebuggerCommand requires tabId' };
        }
        const tab = await getTabById(message.tabId);
        if (!tab || !tab.id) {
          return { ok: false, error: 'Target tab not found.' };
        }
        try {
          const result = await withTabDebuggerActionLock(tab.id, () =>
            withDebugger(tab.id, async () => {
              return await sendDebuggerCommand(tab.id, method, params);
            })
          );
          return { ok: true, tabId: tab.id, result };
        } catch (error) {
          return { ok: false, error: error?.message || 'Failed to send debugger command' };
        }
      }

      case 'listTabs':
        return handleListTabs();

      case 'openTab':
        return handleOpenTab(message);
      case 'setNetworkPolicy':
        return handleSetNetworkPolicy(message);

      case 'navigateTab':
        return handleNavigateTab(message);

      case 'closeTab':
        return handleCloseTab(message);

      case 'switchTab':
        return handleSwitchTab(message);

      case 'startActionRecording':
        return handleStartActionRecording(message);

      case 'stopActionRecording':
        return handleStopActionRecording();

      case 'addActionRecordingNote':
        return handleAddActionRecordingNote(message);

      case 'getActionRecordingStatus':
        return getActionRecordingStatus();

      default:
        return { ok: false, error: 'Unknown native message type.' };
    }
  });
}

async function handleCredentialAutofill(message) {
  // This action is deliberately absent from runtime.onMessage: only the
  // authenticated native bridge can deliver credential-bearing payloads.
  try {
    if (!Number.isSafeInteger(message.tabId) || message.tabId < 1 ||
        typeof message.origin !== 'string' || typeof message.username !== 'string' ||
        typeof message.password !== 'string' || typeof message.submit !== 'boolean') return { ok: false };
    const origin = new URL(message.origin);
    if (origin.protocol !== 'https:' || origin.origin !== message.origin || origin.username || origin.password) return { ok: false };
    if (state.actionRecording || state.recordingIndicatorTabIds.has(message.tabId)) return { ok: false };
    const tab = await chrome.tabs.get(message.tabId);
    if (!tab?.url || new URL(tab.url).origin !== origin.origin) return { ok: false };
    const results = await chrome.scripting.executeScript({
      target: { tabId: message.tabId, frameIds: [0] }, world: 'ISOLATED',
      func: globalThis.AGLIT_FILL_MANAGED_LOGIN,
      args: [{ origin: message.origin, username: message.username, password: message.password, submit: message.submit }],
    });
    const result = results?.length === 1 && results[0].frameId === 0 ? results[0].result : null;
    return { ok: result?.ok === true, filledUsername: result?.filledUsername === true,
      filledPassword: result?.filledPassword === true, submitted: result?.submitted === true };
  } catch { return { ok: false }; }
}

async function handleGoogleAppPasswordTransfer(message) {
  // Only authenticated native messages reach this handler. No debugger fallback,
  // snapshots, persistence, raw-result forwarding, replay or submission.
  let value;
  try {
    if (!Number.isSafeInteger(message.sourceTabId) || message.sourceTabId < 1 ||
        !Number.isSafeInteger(message.tabId) || message.tabId < 1 || message.sourceTabId === message.tabId ||
        typeof message.username !== 'string' || typeof message.senderEmail !== 'string' ||
        state.actionRecording || [message.sourceTabId, message.tabId].some(id => state.recordingIndicatorTabIds.has(id))) return { ok: false };
    const source = await chrome.tabs.get(message.sourceTabId);
    const destination = await chrome.tabs.get(message.tabId);
    const sourceUrl = new URL(source.url);
    const accountIndex = /^\/u\/(\d+)\/apppasswords$/.exec(sourceUrl.pathname)?.[1];
    if (sourceUrl.origin !== 'https://myaccount.google.com' || !accountIndex ||
        new URL(destination.url).origin !== 'https://mail.google.com') return { ok: false };
    const payload = { username: message.username, senderEmail: message.senderEmail, accountIndex };
    const run = async (tabId, func, args) => {
      const results = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'ISOLATED', func, args: [args] });
      return results?.length === 1 && results[0].frameId === 0 ? results[0].result : null;
    };
    if ((await run(message.tabId, globalThis.AGLIT_FILL_GOOGLE_SEND_AS, { ...payload, validateOnly: true }))?.ok !== true) return { ok: false };
    value = await run(message.sourceTabId, globalThis.AGLIT_READ_GOOGLE_APP_PASSWORD, { username: message.username });
    if (typeof value !== 'string' || !/^[a-z]{16}$/.test(value)) return { ok: false };
    const result = await run(message.tabId, globalThis.AGLIT_FILL_GOOGLE_SEND_AS, { ...payload, value });
    return { ok: result?.ok === true, filledPassword: result?.ok === true, submitted: false };
  } catch { return { ok: false }; }
  finally { value = undefined; }
}

// Auto-connect on startup
connectToNativeHost();
scheduleNativeHostKeepalive();
updateBadgeForActiveTab();
