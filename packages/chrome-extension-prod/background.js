const state = {
  attachedTabId: null,
  networkLogs: [],
  maxNetworkLogs: 500,
  downloads: new Map(), // Map<downloadId, {streamId, url, fileName, startTime, status}>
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
  const x = Number.isFinite(params?.x) ? params.x : undefined;
  const y = Number.isFinite(params?.y) ? params.y : undefined;
  const button = params?.button || 'left';
  const clickCount = Number.isFinite(params?.clickCount) ? params.clickCount : 1;
  const coords = x !== undefined && y !== undefined ? { x, y } : await resolveViewportCenter(tabId);

  await ensureDebugger(tabId);
  await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    button,
    clickCount,
    ...coords,
  });
  await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    button,
    clickCount,
    ...coords,
  });
  await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    button,
    clickCount,
    ...coords,
  });
}

async function dispatchMouseWheel(tabId, params) {
  const x = Number.isFinite(params?.x) ? params.x : undefined;
  const y = Number.isFinite(params?.y) ? params.y : undefined;
  const deltaX = Number.isFinite(params?.deltaX) ? params.deltaX : 0;
  const deltaY = Number.isFinite(params?.deltaY) ? params.deltaY : 0;
  const coords = x !== undefined && y !== undefined ? { x, y } : await resolveViewportCenter(tabId);

  await ensureDebugger(tabId);
  await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    ...coords,
  });
  await sendDebuggerCommand(tabId, 'Input.dispatchMouseWheel', {
    deltaX,
    deltaY,
    ...coords,
  });
}

function executeScriptInTab(tabId, code) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(
      {
        target: { tabId },
        world: 'MAIN',
        func: async injectedCode => {
          try {
            // Use indirect eval to avoid scope issues.
            const value = (0, eval)(injectedCode);
            return await Promise.resolve(value);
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
  let tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  const url = tab.url || '';
  const isRestricted =
    url.startsWith('chrome://') ||
    url.startsWith('edge://') ||
    url.startsWith('chrome-extension://') ||
    url === '' ||
    url === 'about:blank';
  if (isRestricted) {
    const created = await chrome.tabs.create({ url: 'https://example.com/', active: true });
    if (created?.id) {
      tab = created;
    } else {
      return { ok: false, error: 'Cannot access a chrome:// URL and failed to create new tab.' };
    }
  }

  const results = await executeScriptInTab(tab.id, message.code);

  const first = Array.isArray(results) ? results[0] : null;
  const payload = first ? first.result : null;
  if (payload && payload.__aglit_error) {
    return { ok: false, error: payload.message || 'Script execution failed' };
  }
  return { ok: true, tabId: tab.id, result: payload };
}

async function handleEvaluateRuntime(message) {
  const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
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

async function handleCaptureScreenshot(message) {
  const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
  if (!tab || !tab.id) {
    return { ok: false, error: 'No active tab found.' };
  }

  try {
    await ensureDebugger(tab.id);
    await sendDebuggerCommand(tab.id, 'Page.enable');
    const result = await sendDebuggerCommand(tab.id, 'Page.captureScreenshot', { format: 'png' });
    if (result && result.data) {
      return { ok: true, dataUrl: `data:image/png;base64,${result.data}` };
    }
  } catch (error) {
    // Fall back to visible tab capture for cases where CDP screenshot isn't available.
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
  return {
    ok: true,
    attachedTabId: state.attachedTabId,
    networkLogCount: state.networkLogs.length,
    activeDownloads: state.downloads.size,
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
      url: tab.url,
      title: tab.title,
      active: tab.active,
      windowId: tab.windowId,
    })),
  };
}

async function handleOpenTab(message) {
  const created = await chrome.tabs.create({
    url: message?.url || 'about:blank',
    active: true,
  });
  return { ok: true, tabId: created?.id };
}

async function handleCloseTab(message) {
  if (!message?.tabId) {
    return { ok: false, error: 'tabId is required' };
  }
  await chrome.tabs.remove(message.tabId);
  return { ok: true };
}

async function handleSwitchTab(message) {
  if (!message?.tabId) {
    return { ok: false, error: 'tabId is required' };
  }
  const tab = await chrome.tabs.get(message.tabId);
  if (tab?.windowId) {
    await chrome.windows.update(tab.windowId, { focused: true });
  }
  await chrome.tabs.update(message.tabId, { active: true });
  return { ok: true, tabId: message.tabId };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Ensure native host connection on any message (MV3 service workers get suspended)
  connectToNativeHost();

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
      case 'captureScreenshot':
        return handleCaptureScreenshot(message);
      case 'download':
        return handleDownload(message);
      case 'getDownloadProgress':
        return handleGetDownloadProgress(message);
      case 'status':
        return handleStatus();
      case 'listTabs':
        return handleListTabs();
      case 'openTab':
        return handleOpenTab(message);
      case 'closeTab':
        return handleCloseTab(message);
      case 'switchTab':
        return handleSwitchTab(message);
      case 'getNativeStatus':
        return { ok: true, connected: nativePort !== null };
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

// ─── Download Progress Tracking ───────────────────────────────────────────────

chrome.downloads.onChanged.addListener(delta => {
  const downloadId = delta.id;
  const trackingInfo = state.downloads.get(downloadId);

  if (!trackingInfo) {
    return; // Not tracking this download
  }

  // Send progress updates via native messaging
  if (nativePort) {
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

    try {
      nativePort.postMessage(progressUpdate);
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
        // Include requestId in response for request routing
        if (message.requestId) {
          response.requestId = message.requestId;
        }
        nativePort.postMessage(response);
      } catch (error) {
        nativePort.postMessage({
          ok: false,
          error: error.message,
          requestId: message.requestId,
        });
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
      let tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
      if (!tab || !tab.id) {
        return { ok: false, error: 'No active tab found.' };
      }
      const url = tab.url || '';
      const isRestricted =
        url.startsWith('chrome://') ||
        url.startsWith('edge://') ||
        url.startsWith('chrome-extension://') ||
        url === '' ||
        url === 'about:blank';
      if (isRestricted) {
        const created = await chrome.tabs.create({ url: 'https://example.com/', active: true });
        if (created?.id) {
          tab = created;
        } else {
          return {
            ok: false,
            error: 'Cannot access a chrome:// URL and failed to create new tab.',
          };
        }
      }
      const results = await executeScriptInTab(tab.id, message.code);
      const first = Array.isArray(results) ? results[0] : null;
      return { ok: true, tabId: tab.id, result: first ? first.result : null };
    }

    case 'evalRuntime': {
      const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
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
      const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
      if (!tab) {
        return { ok: false, error: 'No active tab found.' };
      }
      return { ok: true, title: tab.title, url: tab.url };
    }

    case 'download':
      return handleDownload(message);

    case 'getDownloadProgress':
      return handleGetDownloadProgress(message);

    case 'getNetworkLogs':
      return handleGetNetworkLogs();

    case 'captureScreenshot':
      return handleCaptureScreenshot(message);

    case 'dispatchMouseClick': {
      const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
      if (!tab || !tab.id) {
        return { ok: false, error: 'No active tab found.' };
      }
      try {
        await dispatchMouseClick(tab.id, message);
        return { ok: true, tabId: tab.id };
      } catch (error) {
        return { ok: false, error: error?.message || 'Failed to dispatch mouse click' };
      }
    }

    case 'dispatchMouseWheel': {
      const tab = message?.tabId ? await getTabById(message.tabId) : await getActiveTab();
      if (!tab || !tab.id) {
        return { ok: false, error: 'No active tab found.' };
      }
      try {
        await dispatchMouseWheel(tab.id, message);
        return { ok: true, tabId: tab.id };
      } catch (error) {
        return { ok: false, error: error?.message || 'Failed to dispatch mouse wheel' };
      }
    }

    case 'listTabs':
      return handleListTabs();

    case 'openTab':
      return handleOpenTab(message);

    case 'closeTab':
      return handleCloseTab(message);

    case 'switchTab':
      return handleSwitchTab(message);

    default:
      return { ok: false, error: 'Unknown native message type.' };
  }
}

// Auto-connect on startup
connectToNativeHost();
