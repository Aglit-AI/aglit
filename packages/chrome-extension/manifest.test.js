const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

describe('Chrome extension manifest', () => {
  const extensionRoot = __dirname;
  const manifestPath = path.join(extensionRoot, 'manifest.json');
  const requiredFiles = ['background.js', 'popup.html', 'popup.js', 'content-script.js'];

  it('has required files', () => {
    const missing = requiredFiles.filter(file => !fs.existsSync(path.join(extensionRoot, file)));
    expect(missing).toEqual([]);
  });

  it('uses manifest v3 with required fields', () => {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(typeof manifest.name).toBe('string');
    expect(manifest.name.length).toBeGreaterThan(0);
    expect(typeof manifest.version).toBe('string');
    expect(manifest.version.length).toBeGreaterThan(0);
  });

  it('keeps screenshot forwarding alive for the requested capture budget', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const start = background.indexOf('function clampNativeMessageTimeout');
    const end = background.indexOf('function postNativeMessage', start);
    const resolveNativeMessageTimeoutMs = Function(
      'NATIVE_MESSAGE_TIMEOUT_DEFAULT_MS',
      'NATIVE_MESSAGE_TIMEOUT_MAX_MS',
      `${background.slice(start, end)}; return resolveNativeMessageTimeoutMs;`
    )(8000, 120000);

    expect(resolveNativeMessageTimeoutMs({ type: 'captureScreenshot', timeoutMs: 10000 })).toBe(
      11000
    );
    expect(resolveNativeMessageTimeoutMs({ type: 'captureScreenshot' })).toBe(8000);
  });

  it('confirms native host readiness before treating a port as connected', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const nativeHost = fs.readFileSync(path.join(extensionRoot, 'chrome-native-host.js'), 'utf8');
    const desktopNativeHost = fs.readFileSync(
      path.join(
        extensionRoot,
        '..',
        'desktop-app',
        'api',
        'src',
        'services',
        'core',
        'browser',
        'chrome-native-host.js'
      ),
      'utf8'
    );

    expect(nativeHost).toContain("sendMessage({ type: 'nativeHostReady', port });");
    expect(desktopNativeHost).toContain("sendMessage({ type: 'nativeHostReady', port });");
    expect(background).toContain("if (message?.type === 'nativeHostReady')");
    expect(background).toContain(
      'nativePortsByHostName.has(hostName) && readyNativeHostNames.has(hostName)'
    );

    const readyStart = background.indexOf('function markNativeHostReady');
    const readyEnd = background.indexOf('function connectToNativeHostName', readyStart);
    const readyLifecycle = background.slice(readyStart, readyEnd);
    expect(readyLifecycle).toContain('nativeHostReconnectAttempts.set(nativeHostName, 0)');

    const connectStart = background.indexOf('function connectToNativeHostName');
    const connectEnd = background.indexOf('function connectToNativeHost()', connectStart);
    const connectLifecycle = background.slice(connectStart, connectEnd);
    const readyHandler = connectLifecycle.indexOf("if (message?.type === 'nativeHostReady')");
    const markReady = connectLifecycle.indexOf('markNativeHostReady(nativeHostName)');
    expect(markReady).toBeGreaterThan(-1);
    expect(markReady).toBeLessThan(readyHandler);
  });

  it('keeps native reconnect hydration idempotent and serializes user-script registration', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const hydrateStart = background.indexOf('async function hydrateScriptsFromSharedStore');
    const hydrateEnd = background.indexOf('function readScriptsFromStorage', hydrateStart);
    const hydration = background.slice(hydrateStart, hydrateEnd);

    expect(background).toContain('let userScriptRegistrationTail = Promise.resolve()');
    expect(background).toContain('function syncUserScriptRegistrations(scripts)');
    expect(background).toContain('userScriptRegistrationTail = run.catch(() => undefined)');
    expect(hydration).toContain(
      'if (JSON.stringify(remoteScripts) !== JSON.stringify(localScripts || []))'
    );
    expect(hydration.indexOf('sharedScriptsHydrated = true')).toBeLessThan(
      hydration.indexOf('await updateScriptCache(remoteScripts')
    );
  });

  it('uses debugger execution for an explicitly targeted extension tab', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const fallbackStart = background.indexOf('async function executeScriptWithFallback');
    const fallbackEnd = background.indexOf(
      'async function executeUserScriptViaDebugger',
      fallbackStart
    );
    const fallback = background.slice(fallbackStart, fallbackEnd);

    expect(fallback).toContain("normalized.includes('cannot access a chrome-extension:// url')");
    expect(fallback).toContain('executeScriptViaDebuggerWithResult(tabId, code)');
  });

  it('uses background-safe tab navigation and reserves CDP for active tabs', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const navigateStart = background.indexOf('async function handleNavigateTab');
    const navigateEnd = background.indexOf('async function handleSetNetworkPolicy', navigateStart);
    const navigateHandler = background.slice(navigateStart, navigateEnd);

    expect(navigateHandler).toContain('const navigationResult = tab.active');
    expect(navigateHandler).toContain("sendDebuggerCommand(tab.id, 'Page.navigate'");
    expect(navigateHandler).toContain('chrome.tabs.update(tab.id, { url: targetUrl })');
  });

  it('waits for background tab navigation before proof capture can attach', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const openStart = background.indexOf('async function handleOpenTab');
    const openEnd = background.indexOf('async function handleNavigateTab', openStart);
    const openHandler = background.slice(openStart, openEnd);

    expect(openHandler).toContain('await waitForTabLoad(created.id, readinessTimeoutMs');
    expect(openHandler).toContain('candidateTab?.url || candidateTab?.pendingUrl');
  });

  it('bounds background-tab screenshots and resets a poisoned debugger attachment', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const captureStart = background.indexOf('async function handleCaptureScreenshot');
    const captureEnd = background.indexOf('async function handleNavigateTab', captureStart);
    const captureHandler = background.slice(captureStart, captureEnd);

    expect(background).toContain(
      'function sendDebuggerCommand(tabId, method, params, timeoutMs = DEBUGGER_COMMAND_TIMEOUT_MS)'
    );
    expect(captureHandler).toContain('const deadlineAt = Date.now() + screenshotWaitTimeoutMs');
    expect(captureHandler).toContain('remainingBudget');
    expect(captureHandler).toContain('captureBeyondViewport: false');
    expect(captureHandler).not.toContain('executeScriptWithFallback');
    expect(captureHandler).toContain(
      "typeof message?.fromSurface === 'boolean' ? message.fromSurface : false"
    );
    expect(captureHandler).not.toContain('isLikelyBlackJpegBase64');
    expect(captureHandler).toContain("format: 'jpeg'");
    expect(captureHandler).toContain('waitForTabDebuggerIdle');
    expect(captureHandler).toContain(
      'const activeOps = debuggerActiveOperationCounts.get(tabId) || 0'
    );
    expect(captureHandler).toContain('state.attachedTabIds.delete(tab.id)');
    expect(captureHandler).toContain('detachDebugger(tab.id).catch(() => undefined)');
  });

  it('bounds content-script messages so a suspended tab cannot stall browser commands', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const sendStart = background.indexOf('function sendTabMessage');
    const sendEnd = background.indexOf('function shouldShowBrowserActionIndicator', sendStart);
    const sendHandler = background.slice(sendStart, sendEnd);

    expect(background).toContain('const TAB_MESSAGE_TIMEOUT_MS = 1500');
    expect(sendHandler).toContain('setTimeout');
    expect(sendHandler).toContain('Tab message timed out');
    expect(sendHandler).toContain('clearTimeout(timer)');
  });

  it('shows the control indicator only for page mutations', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const start = background.indexOf('function shouldShowBrowserActionIndicator');
    const end = background.indexOf('function normalizeTabId', start);
    const shouldShow = Function(
      `${background.slice(start, end)}; return shouldShowBrowserActionIndicator;`
    )();

    for (const type of ['dispatchMouseClick', 'dispatchMouseWheel', 'insertText', 'navigateTab']) {
      expect(shouldShow({ type, tabId: 12 })).toBe(true);
    }
    expect(shouldShow({ type: 'executeScript', tabId: 12 })).toBe(false);
    expect(shouldShow({ type: 'executeScript', tabId: 12, controlIndicatorMutation: true })).toBe(
      true
    );
    expect(shouldShow({ type: 'structuredDomAction', action: 'query', tabId: 12 })).toBe(false);
    expect(shouldShow({ type: 'structuredDomAction', action: 'type', tabId: 12 })).toBe(true);
    expect(shouldShow({ type: 'sendDebuggerCommand', method: 'DOM.getDocument', tabId: 12 })).toBe(
      false
    );
    expect(
      shouldShow({ type: 'sendDebuggerCommand', method: 'Input.dispatchMouseEvent', tabId: 12 })
    ).toBe(true);
    expect(shouldShow({ type: 'switchTab', tabId: 12 })).toBe(false);
  });

  it('dispatches a targeted wheel through the CDP mouse event method', async () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const start = background.indexOf('async function dispatchMouseWheel');
    const end = background.indexOf('async function dispatchKeyEvent', start);
    const wheelSource = background.slice(start, end);
    const commands = [];
    const dispatchMouseWheel = Function(
      'withTabDebuggerActionLock',
      'withDebugger',
      'sendDebuggerCommand',
      'resolveViewportCenter',
      `${wheelSource}; return dispatchMouseWheel;`
    )(
      async (_tabId, action) => action(),
      async (_tabId, action) => action(),
      async (tabId, method, params) => commands.push({ tabId, method, params }),
      async () => ({ x: 0, y: 0 })
    );

    await dispatchMouseWheel(42, { x: 320, y: 540, deltaX: 600, deltaY: 0 });

    expect(commands).toEqual([
      {
        tabId: 42,
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseMoved', x: 320, y: 540 },
      },
      {
        tabId: 42,
        method: 'Input.dispatchMouseEvent',
        params: { type: 'mouseWheel', deltaX: 600, deltaY: 0, x: 320, y: 540 },
      },
    ]);
  });

  it('keeps mutation and suppression metadata across both native host bridges', () => {
    const hostPaths = [
      path.join(extensionRoot, 'chrome-native-host.js'),
      path.join(
        extensionRoot,
        '..',
        'desktop-app',
        'api',
        'src',
        'services',
        'core',
        'browser',
        'chrome-native-host.js'
      ),
    ];
    for (const hostPath of hostPaths) {
      const host = fs.readFileSync(hostPath, 'utf8');
      expect(host).toContain('controlIndicatorMutation: message.controlIndicatorMutation === true');
      expect(host).toContain('suppressControlIndicator: true');
      expect(host).toContain('...indicatorMetadata,');
    }
  });

  it('clears only the previous tab indicator when a mutation moves to another tab', async () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const content = fs.readFileSync(path.join(extensionRoot, 'content-script.js'), 'utf8');
    const resetSource = background.slice(
      background.indexOf('async function resetBrowserActionIndicators'),
      background.indexOf('async function withBrowserActionIndicator')
    );
    const state = {
      indicatorTabIds: new Set([11, 12]),
      recordingIndicatorTabIds: new Set(),
    };
    const messages = [];
    const reset = Function(
      'state',
      'sendBrowserActionIndicator',
      `${resetSource}; return resetBrowserActionIndicators;`
    )(state, async (tabId, command) => messages.push({ tabId, command }));
    await reset(12);
    expect(messages).toEqual([{ tabId: 11, command: 'reset' }]);
    expect([...state.indicatorTabIds]).toEqual([12]);

    const indicator = background.slice(
      background.indexOf('async function withBrowserActionIndicator'),
      background.indexOf('async function ensureRecorderScriptReady')
    );
    expect(indicator).toContain('state.indicatorTabIds.add(tabId)');
    expect(indicator).not.toContain(
      "await sendBrowserActionIndicator(tabId, 'stop').catch(() => undefined);\n    state.indicatorTabIds.delete(tabId)"
    );
    expect(content).toContain("syncActionIndicatorVisibility(normalized === 'reset')");
  });

  it('bounds debugger attach and detach so per-tab locks are always released', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const attachStart = background.indexOf('function runDebuggerConnection');
    const commandStart = background.indexOf('function sendDebuggerCommand', attachStart);
    const connectionHandlers = background.slice(attachStart, commandStart);

    expect(background).toContain('const DEBUGGER_CONNECTION_TIMEOUT_MS = 5000');
    expect(connectionHandlers).toContain('const timer = setTimeout');
    expect(connectionHandlers).toContain('Debugger ${operation} timed out');
    expect(connectionHandlers).toContain('return pending');
    expect(connectionHandlers).toContain("runDebuggerConnection(tabId, 'attach', timeoutMs)");
    expect(connectionHandlers).toContain(
      "runDebuggerConnection(tabId, 'detach', DEBUGGER_CONNECTION_TIMEOUT_MS)"
    );
  });

  it('keeps repeated retained-tab query and typing off the debugger after navigation recovery', () => {
    const background = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
    const content = fs.readFileSync(path.join(extensionRoot, 'content-script.js'), 'utf8');
    const actionStart = background.indexOf(
      "case 'structuredDomAction'",
      background.indexOf('chrome.runtime.onMessage.addListener')
    );
    const actionEnd = background.indexOf("case 'setFileInputFiles'", actionStart);
    const actionHandler = background.slice(actionStart, actionEnd);

    expect(actionStart).toBeGreaterThan(-1);
    expect(actionHandler).toContain("type: 'aglit:structuredDomAction'");
    expect(actionHandler).not.toContain('withDebugger');
    expect(content).toContain("message?.type === 'aglit:structuredDomAction'");
    expect(content).toContain("message?.action === 'query'");
    expect(content).toContain("message?.action === 'type'");
  });

  it('emits a framed readiness message after the native host starts listening', async () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-host-test-'));
    const child = spawn(process.execPath, [path.join(extensionRoot, 'chrome-native-host.js')], {
      env: { ...process.env, AGLIT_USER_DATA_PATH: userDataPath },
      stdio: ['pipe', 'pipe', 'ignore'],
    });

    try {
      const message = await new Promise((resolve, reject) => {
        let output = Buffer.alloc(0);
        const timeout = setTimeout(
          () => reject(new Error('Native host readiness timed out')),
          5000
        );
        child.stdout.on('data', chunk => {
          output = Buffer.concat([output, chunk]);
          if (output.length < 4) return;
          const length = output.readUInt32LE(0);
          if (output.length < length + 4) return;
          clearTimeout(timeout);
          resolve(JSON.parse(output.subarray(4, length + 4).toString('utf8')));
        });
        child.once('error', error => {
          clearTimeout(timeout);
          reject(error);
        });
      });

      expect(message).toEqual({ type: 'nativeHostReady', port: expect.any(Number) });
      expect(
        fs.readFileSync(path.join(userDataPath, 'logs', 'chrome-native-host.port'), 'utf8')
      ).toBe(String(message.port));

      const unauthenticated = await fetch(`http://127.0.0.1:${message.port}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'navigateTab', url: 'https://example.com/' }),
      });
      expect(unauthenticated.status).toBe(401);
      expect(await unauthenticated.json()).toEqual({ ok: false, error: 'Unauthorized' });
      expect(unauthenticated.headers.get('access-control-allow-origin')).toBeNull();

      const preflight = await fetch(`http://127.0.0.1:${message.port}/`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://malicious.example',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,x-aglit-extension-secret',
        },
      });
      expect(preflight.status).toBe(403);
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      if (child.exitCode === null) {
        const exited = new Promise(resolve => child.once('exit', resolve));
        child.kill('SIGTERM');
        await exited;
      }
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });
});
