(function () {
  const extensionApi = globalThis.browser ?? globalThis.chrome;
  const output = document.getElementById('output');

  const state = {
    ready: true,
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

  function finishCommand(requestId, result) {
    state.lastResult = result;
    state.events.push({
      type:
        result?.commandType || state.commandResults[requestId]?.command?.type || 'command-result',
      at: new Date().toISOString(),
      requestId,
      result,
    });
    state.commandResults[requestId] = {
      done: true,
      startedAt: state.commandResults[requestId]?.startedAt || new Date().toISOString(),
      completedAt: new Date().toISOString(),
      command: state.commandResults[requestId]?.command || null,
      result,
    };
    pruneCommandResults();
    render();
  }

  function startCommand(command) {
    const requestId = `cmd_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
    let settled = false;
    state.commandResults[requestId] = {
      done: false,
      startedAt: new Date().toISOString(),
      command,
    };
    pruneCommandResults();
    render();

    try {
      const settle = result => {
        if (settled) {
          return;
        }
        settled = true;
        finishCommand(requestId, result);
      };

      const maybePromise = extensionApi.runtime.sendMessage(command, response => {
        const lastError = extensionApi.runtime?.lastError;
        if (lastError) {
          settle({
            ok: false,
            error: lastError.message || String(lastError),
          });
          return;
        }
        settle(response);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise
          .then(result => settle(result))
          .catch(error =>
            settle({
              ok: false,
              error: error?.message || String(error),
            })
          );
      }
    } catch (error) {
      finishCommand(requestId, {
        ok: false,
        error: error?.message || String(error),
      });
    }

    return requestId;
  }

  function getCommandResult(requestId) {
    return state.commandResults[requestId] || null;
  }

  async function runCommand(command, timeoutMs = 15000) {
    const requestId = startCommand(command);
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      const entry = getCommandResult(requestId);
      if (entry?.done) {
        return entry.result;
      }
      await new Promise(resolve => window.setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for response to ${command.type}`);
  }

  window.__aglitSafariDriver = {
    startCommand,
    getCommandResult,
    runCommand,
    getState() {
      return state;
    },
  };

  state.events.push({
    type: 'driver-ready',
    at: new Date().toISOString(),
    detail: {
      href: window.location.href,
    },
  });
  render();
})();
