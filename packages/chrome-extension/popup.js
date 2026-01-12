const statusEl = document.getElementById('status');
const outputEl = document.getElementById('output');
const codeEl = document.getElementById('code');
const attachBtn = document.getElementById('attach');
const detachBtn = document.getElementById('detach');
const runBtn = document.getElementById('run');
const runDebuggerBtn = document.getElementById('runDebugger');
const logsBtn = document.getElementById('logs');

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  });
}

function renderOutput(payload) {
  if (payload === null || payload === undefined) {
    outputEl.textContent = 'null';
    return;
  }

  if (typeof payload === 'string') {
    outputEl.textContent = payload;
    return;
  }

  try {
    outputEl.textContent = JSON.stringify(payload, null, 2);
  } catch {
    outputEl.textContent = String(payload);
  }
}

async function refreshStatus() {
  try {
    const status = await sendMessage({ type: 'status' });
    if (!status.ok) {
      statusEl.textContent = `Status error: ${status.error}`;
      return;
    }
    statusEl.textContent = status.attachedTabId
      ? `Debugger attached to tab ${status.attachedTabId} | Logs: ${status.networkLogCount}`
      : 'Debugger not attached.';
  } catch (error) {
    statusEl.textContent = `Status error: ${error.message}`;
  }
}

attachBtn.addEventListener('click', async () => {
  renderOutput('');
  try {
    const response = await sendMessage({ type: 'attach' });
    if (!response.ok) {
      renderOutput(`Attach failed: ${response.error}`);
      return;
    }
    renderOutput(`Debugger attached to tab ${response.tabId}`);
  } catch (error) {
    renderOutput(`Attach error: ${error.message}`);
  } finally {
    refreshStatus();
  }
});

detachBtn.addEventListener('click', async () => {
  renderOutput('');
  try {
    const response = await sendMessage({ type: 'detach' });
    if (!response.ok) {
      renderOutput(`Detach failed: ${response.error}`);
      return;
    }
    renderOutput(`Debugger detached from tab ${response.tabId}`);
  } catch (error) {
    renderOutput(`Detach error: ${error.message}`);
  } finally {
    refreshStatus();
  }
});

runBtn.addEventListener('click', async () => {
  renderOutput('');
  try {
    const response = await sendMessage({
      type: 'executeScript',
      code: codeEl.value,
    });
    if (!response.ok) {
      renderOutput(`Run failed: ${response.error}`);
      return;
    }
    renderOutput(response.result);
  } catch (error) {
    renderOutput(`Run error: ${error.message}`);
  }
});

runDebuggerBtn.addEventListener('click', async () => {
  renderOutput('');
  try {
    const response = await sendMessage({
      type: 'evalRuntime',
      expression: codeEl.value,
    });
    if (!response.ok) {
      renderOutput(`Runtime eval failed: ${response.error}`);
      return;
    }
    renderOutput(response.result);
  } catch (error) {
    renderOutput(`Runtime eval error: ${error.message}`);
  }
});

logsBtn.addEventListener('click', async () => {
  renderOutput('');
  try {
    const response = await sendMessage({ type: 'getNetworkLogs' });
    if (!response.ok) {
      renderOutput(`Log fetch failed: ${response.error}`);
      return;
    }
    renderOutput({
      count: response.logs.length,
      last10: response.logs.slice(-10),
    });
  } catch (error) {
    renderOutput(`Log fetch error: ${error.message}`);
  }
});

refreshStatus();
