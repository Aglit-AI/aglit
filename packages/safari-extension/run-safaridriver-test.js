#!/usr/bin/env node

const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const RESULTS_DIR = path.join(__dirname, '..', '..', '.generated', 'safari-extension-results');
const LATEST_RESULTS_PATH = path.join(RESULTS_DIR, 'latest.json');
const MAX_SESSION_CREATE_ATTEMPTS = 3;
const DRIVER_PAGE_SCRIPT = fs.readFileSync(path.join(__dirname, 'driver-page.js'), 'utf8');
const DRIVER_ENTRY_URL = 'https://example.com/';
const SAFARI_WEB_EXTENSIONS_DIR = path.join(
  process.env.HOME || '',
  'Library',
  'Containers',
  'com.apple.Safari',
  'Data',
  'Library',
  'WebKit',
  'WebExtensions',
  'Default'
);
const SAFARI_EXTENSION_STATE_DIR_CANDIDATES = [
  'ai.agli.Aglit-Safari.Extension (8DVJD3J343)',
  'ai.agli.Aglit-Safari.Extension (UNSIGNED)',
];

async function readJsonLine(stream, label) {
  return await new Promise((resolve, reject) => {
    let buffer = '';
    const onData = chunk => {
      buffer += String(chunk);
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
          continue;
        }
        try {
          resolve(JSON.parse(trimmed));
          cleanup();
          return;
        } catch (_error) {
          // Ignore non-JSON noise until we get the server ready line.
        }
      }
    };
    const onExit = code => {
      cleanup();
      reject(new Error(`${label} exited before emitting a ready line (code ${code ?? 'unknown'})`));
    };
    const cleanup = () => {
      stream.off('data', onData);
    };
    stream.on('data', onData);
    stream.once('end', () => onExit('end'));
  });
}

function ensureResultsDir() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
}

function writeResultsSnapshot(results) {
  ensureResultsDir();
  fs.writeFileSync(LATEST_RESULTS_PATH, JSON.stringify(results, null, 2));
}

function appendNote(results, note) {
  results.notes.push(note);
  writeResultsSnapshot(results);
}

async function waitForHttp(url, timeoutMs = 10000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return true;
      }
    } catch (_error) {
      // Retry until timeout.
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function getSafariExtensionStatePlist() {
  for (const candidate of SAFARI_EXTENSION_STATE_DIR_CANDIDATES) {
    const candidatePath = path.join(SAFARI_WEB_EXTENSIONS_DIR, candidate, 'State.plist');
    if (fs.existsSync(candidatePath)) {
      return candidatePath;
    }
  }

  if (fs.existsSync(SAFARI_WEB_EXTENSIONS_DIR)) {
    const dynamicMatch = fs
      .readdirSync(SAFARI_WEB_EXTENSIONS_DIR, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(SAFARI_WEB_EXTENSIONS_DIR, entry.name, 'State.plist'))
      .find(candidatePath => fs.existsSync(candidatePath));
    if (dynamicMatch) {
      return dynamicMatch;
    }
  }

  throw new Error(
    `Failed to locate a Safari extension state plist under ${SAFARI_WEB_EXTENSIONS_DIR}`
  );
}

function getSafariExtensionBaseUrl() {
  const safariExtensionStatePlist = getSafariExtensionStatePlist();
  try {
    const value = execFileSync(
      '/usr/bin/plutil',
      ['-extract', 'LastSeenBaseURL', 'raw', safariExtensionStatePlist],
      {
        encoding: 'utf8',
      }
    ).trim();
    if (!value) {
      throw new Error('LastSeenBaseURL was empty');
    }
    return value.endsWith('/') ? value : `${value}/`;
  } catch (error) {
    throw new Error(
      `Failed to resolve Safari extension base URL from ${safariExtensionStatePlist}: ${
        error?.message || String(error)
      }`
    );
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function killStaleSafaridriverProcesses() {
  await new Promise(resolve => {
    const child = spawn(
      '/bin/zsh',
      ['-lc', "pkill -f 'safaridriver --diagnose|safaridriver -p|/usr/bin/safaridriver' || true"],
      {
        stdio: 'ignore',
      }
    );
    child.once('exit', () => resolve());
  });
}

function createWebDriverClient(baseUrl) {
  let sessionId = null;

  async function request(method, pathname, body, timeoutMs = 20000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: body == null ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timeoutId);
      if (error?.name === 'AbortError') {
        throw new Error(`${method} ${pathname} timed out after ${timeoutMs}ms`);
      }
      throw error;
    }
    clearTimeout(timeoutId);
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(`${method} ${pathname} failed: ${JSON.stringify(payload)}`);
    }
    return payload.value;
  }

  async function requestWithLog(label, method, pathname, body, timeoutMs) {
    console.error(`[safari-extension] ${label}`);
    return await request(method, pathname, body, timeoutMs);
  }

  return {
    async createSession() {
      const value = await requestWithLog(
        'create session',
        'POST',
        '/session',
        {
          capabilities: {
            alwaysMatch: {
              browserName: 'safari',
            },
          },
        },
        30000
      );
      sessionId = value.sessionId || value['sessionId'] || null;
      if (!sessionId) {
        throw new Error(`safaridriver returned no sessionId: ${JSON.stringify(value)}`);
      }
      return sessionId;
    },
    async deleteSession() {
      if (!sessionId) {
        return;
      }
      await requestWithLog('delete session', 'DELETE', `/session/${sessionId}`);
      sessionId = null;
    },
    async navigate(url) {
      return await requestWithLog('navigate', 'POST', `/session/${sessionId}/url`, { url }, 30000);
    },
    async executeScript(script, args = []) {
      return await requestWithLog(
        'execute sync script',
        'POST',
        `/session/${sessionId}/execute/sync`,
        {
          script,
          args,
        },
        20000
      );
    },
    async executeAsyncScript(script, args = []) {
      return await requestWithLog(
        'execute async script',
        'POST',
        `/session/${sessionId}/execute/async`,
        {
          script,
          args,
        },
        30000
      );
    },
    async getWindowHandles() {
      return await requestWithLog(
        'get window handles',
        'GET',
        `/session/${sessionId}/window/handles`
      );
    },
    async getCurrentUrl() {
      return await requestWithLog('get current url', 'GET', `/session/${sessionId}/url`);
    },
  };
}

function spawnLogged(command, args, options = {}) {
  const child = spawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });

  let stderr = '';
  child.stderr.on('data', chunk => {
    stderr += String(chunk);
  });

  return { child, getStderr: () => stderr };
}

async function startDriverProcess(driverPort) {
  const driverProc = spawnLogged(
    '/usr/bin/safaridriver',
    ['--diagnose', '-p', String(driverPort)],
    {
      cwd: __dirname,
    }
  );
  await waitForHttp(`http://127.0.0.1:${driverPort}/status`, 15000);
  return driverProc;
}

async function main() {
  ensureResultsDir();
  const extensionBaseUrl = getSafariExtensionBaseUrl();

  const driverPort = Number.parseInt(process.env.AGLIT_SAFARIDRIVER_PORT || '48222', 10);
  let driverProc = null;
  let client = null;

  const results = {
    startedAt: new Date().toISOString(),
    extensionBaseUrl,
    driverEntryUrl: DRIVER_ENTRY_URL,
    driverPort,
    extensionBridgeReady: false,
    commands: {},
    notes: [],
  };
  writeResultsSnapshot(results);

  async function safeRunCommand(command) {
    const requestId = await client.executeScript(
      `
        const command = arguments[0];
        return window.__aglitSafariDriver.startCommand(command);
      `,
      [command]
    );

    const startedAt = Date.now();
    const timeoutMs = 25000;
    while (Date.now() - startedAt < timeoutMs) {
      const commandState = await client.executeScript(
        `
          const requestId = arguments[0];
          return window.__aglitSafariDriver.getCommandResult(requestId);
        `,
        [requestId]
      );

      if (commandState?.done) {
        return {
          ok: true,
          result: commandState.result,
        };
      }

      await delay(250);
    }

    throw new Error(`Timed out waiting for response to ${command.type}`);
  }

  async function persistStep(label, fn) {
    try {
      const value = await fn();
      results.steps = results.steps || {};
      results.steps[label] = {
        ok: true,
        completedAt: new Date().toISOString(),
      };
      writeResultsSnapshot(results);
      return value;
    } catch (error) {
      results.steps = results.steps || {};
      results.steps[label] = {
        ok: false,
        completedAt: new Date().toISOString(),
        error: error?.message || String(error),
      };
      writeResultsSnapshot(results);
      throw error;
    }
  }

  try {
    let sessionCreated = false;
    for (let attempt = 1; attempt <= MAX_SESSION_CREATE_ATTEMPTS; attempt += 1) {
      try {
        await killStaleSafaridriverProcesses();
        driverProc = await startDriverProcess(driverPort);
        client = createWebDriverClient(`http://127.0.0.1:${driverPort}`);
        await persistStep(`createSessionAttempt${attempt}`, () => client.createSession());
        sessionCreated = true;
        results.sessionCreateAttempt = attempt;
        writeResultsSnapshot(results);
        break;
      } catch (error) {
        appendNote(
          results,
          `Session create attempt ${attempt} failed: ${error?.message || String(error)}`
        );
        if (driverProc) {
          driverProc.child.kill('SIGTERM');
          driverProc = null;
        }
        if (attempt === MAX_SESSION_CREATE_ATTEMPTS) {
          throw error;
        }
        await killStaleSafaridriverProcesses();
        await delay(1500);
      }
    }
    if (!sessionCreated) {
      throw new Error('Failed to create Safari WebDriver session');
    }
    console.error('[safari-extension] session created');
    await persistStep('navigateToDriverPage', () => client.navigate(DRIVER_ENTRY_URL));
    console.error('[safari-extension] navigated to driver page');

    results.initialUrl = await persistStep('getInitialUrl', () => client.getCurrentUrl());
    results.windowHandlesBefore = await persistStep('getInitialWindowHandles', () =>
      client.getWindowHandles()
    );
    writeResultsSnapshot(results);
    await persistStep('injectDriverScript', () =>
      client.executeScript(
        `
          const source = arguments[0];
          globalThis.eval(source);
          return {
            ok: true,
            href: window.location.href,
            title: document.title,
          };
        `,
        [DRIVER_PAGE_SCRIPT]
      )
    );
    console.error('[safari-extension] driver script injected');

    try {
      const bridgeState = await persistStep('waitForExtensionBridge', async () => {
        const response = await client.executeAsyncScript(
          `
            const done = arguments[arguments.length - 1];
            const driver = window.__aglitSafariDriver;
            if (!driver) {
              done({ ok: false, error: 'Safari driver was not injected into the page' });
              return;
            }
            driver
              .waitForDriverReady(8000)
              .then(() => {
                done({
                  ok: true,
                  state: driver.getState(),
                });
              })
              .catch(error => {
                done({
                  ok: false,
                  error: error?.message || String(error),
                });
              });
          `
        );
        if (!response?.ok) {
          throw new Error(response?.error || 'Safari bridge did not become ready');
        }
        return response;
      });
      results.extensionBridgeReady = true;
      results.extensionBridgeState = bridgeState?.state || null;
      writeResultsSnapshot(results);
      console.error('[safari-extension] extension bridge ready');
    } catch (error) {
      results.extensionBridgeReady = false;
      appendNote(
        results,
        'The HTTPS driver page loaded, but the Safari content-script bridge did not become ready.'
      );
      throw error;
    }

    async function safeStepCommand(label, command, options = {}) {
      const maxAttempts = options.maxAttempts || 2;
      let lastError = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const value = await persistStep(attempt === 1 ? label : `${label}Retry${attempt}`, () =>
            safeRunCommand(command)
          );
          const enrichedValue = {
            ...value,
            attempt,
          };
          results.commands[label] = enrichedValue;
          writeResultsSnapshot(results);
          return enrichedValue;
        } catch (error) {
          lastError = error;
          appendNote(
            results,
            `${label} attempt ${attempt} failed: ${error?.message || String(error)}`
          );
          if (attempt < maxAttempts) {
            await delay(500);
          }
        }
      }

      const failure = {
        ok: false,
        error: lastError?.message || String(lastError),
        failedAt: label,
        attempt: maxAttempts,
      };
      results.commands[label] = failure;
      writeResultsSnapshot(results);
      return failure;
    }

    results.commands.ping = await safeStepCommand('ping', { type: 'ping' });
    console.error('[safari-extension] ping complete');
    results.commands.nativePing = await safeStepCommand('nativePing', { type: 'nativePing' });
    console.error('[safari-extension] native ping complete');
    results.commands.extensionState = await safeStepCommand('extensionState', { type: 'getState' });
    console.error('[safari-extension] extension state read');

    const backgroundUrl = `${extensionBaseUrl}controlled-extension-page.html?source=background-tab`;
    results.commands.foregroundJavascript = await safeStepCommand('foregroundJavascript', {
      type: 'executeScript',
      expression:
        '({ readyState: document.readyState, title: document.title, marker: "foreground-js-ok" })',
    });
    console.error('[safari-extension] foreground javascript complete');

    results.commands.backgroundJavascript = await safeStepCommand('backgroundJavascript', {
      type: 'executeScript',
      target: 'background',
      url: backgroundUrl,
      expression:
        '({ title: document.title, href: location.href, readyState: document.readyState, marker: "background-js-ok" })',
    });
    console.error('[safari-extension] background javascript complete');

    results.commands.captureVisibleTab = await safeStepCommand('captureVisibleTab', {
      type: 'captureVisibleTab',
    });
    console.error('[safari-extension] capture visible tab complete');

    results.commands.createBackgroundTab = await safeStepCommand('createBackgroundTab', {
      type: 'createBackgroundTab',
      url: backgroundUrl,
    });
    console.error('[safari-extension] background tab create complete');
    results.windowHandlesAfterCreate = await persistStep('getWindowHandlesAfterCreate', () =>
      client.getWindowHandles()
    );
    results.foregroundFocusAfterCreate = await persistStep('getForegroundFocusAfterCreate', () =>
      client.executeScript(
        'return { hasFocus: document.hasFocus(), visibilityState: document.visibilityState, href: location.href };'
      )
    );
    writeResultsSnapshot(results);

    results.commands.runInteractionTest = await safeStepCommand('runInteractionTest', {
      type: 'runInteractionTest',
      target: 'background',
      url: backgroundUrl,
    });
    console.error('[safari-extension] interaction test complete');

    results.commands.runNetworkTest = await safeStepCommand('runNetworkTest', {
      type: 'runNetworkTest',
      url: backgroundUrl,
    });
    console.error('[safari-extension] network test complete');

    results.commands.finalExtensionState = await safeStepCommand('finalExtensionState', {
      type: 'getState',
    });
  } finally {
    if (client) {
      await client.deleteSession().catch(() => {});
    }
    if (driverProc) {
      driverProc.child.kill('SIGTERM');
    }
  }

  results.completedAt = new Date().toISOString();
  writeResultsSnapshot(results);
  console.log(JSON.stringify(results, null, 2));
}

main().catch(error => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error?.message || String(error),
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
