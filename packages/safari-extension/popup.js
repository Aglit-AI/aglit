const extensionApi = globalThis.browser ?? globalThis.chrome;

const createTabButton = document.getElementById('createTabButton');
const interactionButton = document.getElementById('interactionButton');
const networkButton = document.getElementById('networkButton');
const clearLogsButton = document.getElementById('clearLogsButton');
const refreshButton = document.getElementById('refreshButton');
const statusOutput = document.getElementById('statusOutput');

function sendMessage(message) {
  return new Promise(resolve => {
    try {
      const maybePromise = extensionApi.runtime.sendMessage(message, response => {
        const lastError = extensionApi?.runtime?.lastError;
        if (lastError) {
          resolve({ ok: false, error: lastError.message || String(lastError) });
          return;
        }
        resolve(response);
      });

      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve).catch(error => {
          resolve({ ok: false, error: error?.message || String(error) });
        });
      }
    } catch (error) {
      resolve({ ok: false, error: error?.message || String(error) });
    }
  });
}

function render(payload) {
  statusOutput.textContent = JSON.stringify(payload, null, 2);
}

async function refreshState() {
  render(await sendMessage({ type: 'getState' }));
}

async function runAction(type) {
  statusOutput.textContent = `Running ${type}...`;
  const result = await sendMessage({ type });
  render(result);
}

createTabButton.addEventListener('click', () => {
  void runAction('createBackgroundTab');
});

interactionButton.addEventListener('click', () => {
  void runAction('runInteractionTest');
});

networkButton.addEventListener('click', () => {
  void runAction('runNetworkTest');
});

clearLogsButton.addEventListener('click', async () => {
  await sendMessage({ type: 'clearNetworkLogs' });
  await refreshState();
});

refreshButton.addEventListener('click', () => {
  void refreshState();
});

void refreshState();
