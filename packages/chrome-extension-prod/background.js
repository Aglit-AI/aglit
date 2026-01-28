const state = {
  attachedTabId: null,
  networkLogs: [],
  maxNetworkLogs: 500,
};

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

function attachDebugger(tabId) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve();
    });
  });
}

function detachDebugger(tabId) {
  return new Promise((resolve, reject) => {
    chrome.debugger.detach({ tabId }, () => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve();
    });
  });
}

function sendDebuggerCommand(tabId, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params || {}, result => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(result);
    });
  });
}

function executeScriptInTab(tabId, code) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(
      {
        target: { tabId },
        world: 'MAIN',
        func: injectedCode => {
          // Use indirect eval to avoid scope issues.
          return (0, eval)(injectedCode);
        },
        args: [code || ''],
      },
      results => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve(results || []);
      }
    );
  });
}

async function ensureDebugger(tabId) {
  if (state.attachedTabId === tabId) {
    return;
  }

  if (state.attachedTabId !== null && state.attachedTabId !== tabId) {
    try {
      await detachDebugger(state.attachedTabId);
    } catch {
      // Ignore detach errors if Chrome already removed the debugger.
    }
  }

  await attachDebugger(tabId);
  state.attachedTabId = tabId;
  await sendDebuggerCommand(tabId, 'Runtime.enable');
  await sendDebuggerCommand(tabId, 'Network.enable');
}

async function handleAttach(message) {
  const tab = message.tabId ? { id: message.tabId } : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }
  await ensureDebugger(tab.id);
  return { ok: true, tabId: tab.id };
}

async function handleDetach(message) {
  const tabId = message.tabId ?? state.attachedTabId;
  if (!tabId) {
    return { ok: false, error: 'No debugger attached.' };
  }
  await detachDebugger(tabId);
  if (state.attachedTabId === tabId) {
    state.attachedTabId = null;
  }
  return { ok: true, tabId };
}

async function handleExecuteScript(message) {
  const tab = await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  const results = await executeScriptInTab(tab.id, message.code);

  const first = Array.isArray(results) ? results[0] : null;
  return { ok: true, tabId: tab.id, result: first ? first.result : null };
}

async function handleEvaluateRuntime(message) {
  const tab = await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  await ensureDebugger(tab.id);
  const result = await sendDebuggerCommand(tab.id, 'Runtime.evaluate', {
    expression: message.expression || '',
    awaitPromise: true,
    returnByValue: true,
  });

  return { ok: true, tabId: tab.id, result };
}

async function handleGetNetworkLogs() {
  return { ok: true, logs: state.networkLogs };
}

async function handleStatus() {
  return {
    ok: true,
    attachedTabId: state.attachedTabId,
    networkLogCount: state.networkLogs.length,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = (async () => {
    switch (message?.type) {
      case 'attach':
        return handleAttach(message);
      case 'detach':
        return handleDetach(message);
      case 'executeScript':
        return handleExecuteScript(message);
      case 'evalRuntime':
        return handleEvaluateRuntime(message);
      case 'getNetworkLogs':
        return handleGetNetworkLogs();
      case 'status':
        return handleStatus();
      default:
        return { ok: false, error: 'Unknown message type.' };
    }
  })();

  handler
    .then(response => sendResponse(response))
    .catch(error => sendResponse({ ok: false, error: error.message }));

  return true;
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source?.tabId || source.tabId !== state.attachedTabId) {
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

chrome.debugger.onDetach.addListener(source => {
  if (state.attachedTabId === source.tabId) {
    state.attachedTabId = null;
  }
});

// ─── Native Messaging Support ────────────────────────────────────────────────
// Listen for messages from the desktop app via native messaging

let nativePort = null;

function connectToNativeHost() {
  if (nativePort) {
    return;
  }

  try {
    nativePort = chrome.runtime.connectNative('com.aglit.ai.chrome_bridge');

    nativePort.onMessage.addListener(async message => {
      try {
        const response = await handleNativeMessage(message);
        nativePort.postMessage(response);
      } catch (error) {
        nativePort.postMessage({ ok: false, error: error.message });
      }
    });

    nativePort.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError;
      if (err) {
        console.warn('[Aglit] Native host disconnected:', err.message);
      }
      nativePort = null;
    });

    console.log('[Aglit] Connected to native messaging host');
  } catch (error) {
    console.warn('[Aglit] Failed to connect to native host:', error.message);
    nativePort = null;
  }
}

async function handleNativeMessage(message) {
  switch (message?.type) {
    case 'ping':
      return { ok: true, message: 'pong' };

    case 'executeScript': {
      const tab = await getActiveTab();
      if (!tab || !tab.id) {
        return { ok: false, error: 'No active tab found.' };
      }
      const results = await executeScriptInTab(tab.id, message.code);
      const first = Array.isArray(results) ? results[0] : null;
      return { ok: true, tabId: tab.id, result: first ? first.result : null };
    }

    case 'evalRuntime': {
      const tab = await getActiveTab();
      if (!tab || !tab.id) {
        return { ok: false, error: 'No active tab found.' };
      }
      await ensureDebugger(tab.id);
      const result = await sendDebuggerCommand(tab.id, 'Runtime.evaluate', {
        expression: message.expression || '',
        awaitPromise: true,
        returnByValue: true,
      });
      return { ok: true, tabId: tab.id, result };
    }

    case 'getPageInfo': {
      const tab = await getActiveTab();
      if (!tab) {
        return { ok: false, error: 'No active tab found.' };
      }
      return { ok: true, title: tab.title, url: tab.url };
    }

    default:
      return { ok: false, error: 'Unknown native message type.' };
  }
}

// Auto-connect on startup
connectToNativeHost();
