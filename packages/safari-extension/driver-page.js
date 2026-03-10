(function () {
  function ensureOutput() {
    const existing = document.getElementById('output');
    if (existing) {
      return existing;
    }

    const element = document.createElement('pre');
    element.id = 'output';
    element.style.position = 'fixed';
    element.style.right = '12px';
    element.style.bottom = '12px';
    element.style.zIndex = '2147483647';
    element.style.maxWidth = '420px';
    element.style.maxHeight = '240px';
    element.style.overflow = 'auto';
    element.style.margin = '0';
    element.style.padding = '8px';
    element.style.border = '1px solid rgba(17, 24, 39, 0.2)';
    element.style.borderRadius = '8px';
    element.style.background = 'rgba(255, 255, 255, 0.96)';
    element.style.color = '#111827';
    element.style.font = '11px/1.4 Menlo, Monaco, Consolas, monospace';
    (document.body || document.documentElement).appendChild(element);
    return element;
  }

  const output = ensureOutput();
  const DRIVER_COMMAND_SOURCE = 'aglit-safari-driver';
  const DRIVER_RESPONSE_SOURCE = 'aglit-safari-extension';

  const state = {
    ready: false,
    events: [],
    lastResult: null,
    commandResults: {},
  };

  function render() {
    output.textContent = JSON.stringify(state, null, 2);
  }

  function pruneCommandResults(maxEntries = 50) {
    const entries = Object.entries(state.commandResults);
    if (entries.length <= maxEntries) {
      return;
    }

    entries
      .sort((left, right) => {
        const leftAt = left[1]?.completedAt || left[1]?.startedAt || '';
        const rightAt = right[1]?.completedAt || right[1]?.startedAt || '';
        return leftAt.localeCompare(rightAt);
      })
      .slice(0, entries.length - maxEntries)
      .forEach(([requestId]) => {
        delete state.commandResults[requestId];
      });
  }

  function waitForDriverReady(timeoutMs) {
    return new Promise((resolve, reject) => {
      if (state.ready) {
        resolve(true);
        return;
      }

      const timeoutId = setTimeout(() => {
        clearInterval(pingIntervalId);
        window.removeEventListener('message', onReady);
        reject(new Error('Timed out waiting for the Safari content script to become ready'));
      }, timeoutMs);
      const pingIntervalId = window.setInterval(() => {
        window.postMessage(
          {
            source: DRIVER_COMMAND_SOURCE,
            type: 'driver-ready-check',
          },
          '*'
        );
      }, 250);

      function onReady(event) {
        if (
          event.source !== window ||
          event.data?.source !== DRIVER_RESPONSE_SOURCE ||
          event.data?.type !== 'driver-ready'
        ) {
          return;
        }
        clearTimeout(timeoutId);
        clearInterval(pingIntervalId);
        window.removeEventListener('message', onReady);
        resolve(true);
      }

      window.addEventListener('message', onReady);
      window.postMessage(
        {
          source: DRIVER_COMMAND_SOURCE,
          type: 'driver-ready-check',
        },
        '*'
      );
    });
  }

  function startCommand(command) {
    const requestId = `cmd_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
    state.commandResults[requestId] = {
      done: false,
      startedAt: new Date().toISOString(),
      command,
    };
    pruneCommandResults();
    render();

    window.postMessage(
      {
        source: DRIVER_COMMAND_SOURCE,
        ...command,
        requestId,
      },
      '*'
    );

    return requestId;
  }

  function waitForCommandResult(requestId, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();

      function check() {
        const entry = state.commandResults[requestId];
        if (entry?.done) {
          resolve(entry.result);
          return;
        }
        if (Date.now() - startedAt >= timeoutMs) {
          reject(
            new Error(`Timed out waiting for response to ${entry?.command?.type || requestId}`)
          );
          return;
        }
        window.setTimeout(check, 100);
      }

      check();
    });
  }

  async function runCommand(command, timeoutMs = 15000) {
    const requestId = startCommand(command);
    return await waitForCommandResult(requestId, timeoutMs);
  }

  function getCommandResult(requestId) {
    return state.commandResults[requestId] || null;
  }

  window.addEventListener('message', event => {
    if (
      event.source !== window ||
      event.data?.source !== DRIVER_RESPONSE_SOURCE ||
      event.data?.type !== 'driver-ready'
    ) {
      return;
    }

    state.ready = true;
    state.events.push({
      type: 'driver-ready',
      at: new Date().toISOString(),
      detail: event.data || {},
    });
    render();
  });

  window.addEventListener('message', event => {
    const data = event.data;
    if (
      event.source !== window ||
      data?.source !== DRIVER_RESPONSE_SOURCE ||
      data?.type === 'driver-ready' ||
      typeof data?.requestId !== 'string'
    ) {
      return;
    }

    state.lastResult = data.result;
    state.events.push({
      type: data?.requestType || data?.result?.commandType || 'command-result',
      at: new Date().toISOString(),
      requestId: data.requestId,
      result: data.result,
    });
    state.commandResults[data.requestId] = {
      done: true,
      startedAt: state.commandResults[data.requestId]?.startedAt || new Date().toISOString(),
      completedAt: new Date().toISOString(),
      command: state.commandResults[data.requestId]?.command || null,
      result: data.result,
    };
    pruneCommandResults();
    render();
  });

  window.__aglitSafariDriver = {
    waitForDriverReady,
    startCommand,
    waitForCommandResult,
    runCommand,
    getCommandResult,
    getState() {
      return state;
    },
  };

  render();
})();
