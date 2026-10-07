const { spawn } = require('child_process');
const { AppiumMcpClient } = require('./appium-mcp-client');
const { createDeadline } = require('./iphone-bridge-reliability');

const APPIUM_PROXY_BASE_PORT = Number.parseInt(
  process.env.AGLIT_IOS_APPIUM_PROXY_BASE_PORT || '18100',
  10
);
const APPIUM_BOOT_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_APPIUM_BOOT_TIMEOUT_MS || '45000',
  10
);
const APPIUM_SERVER_URL =
  process.env.AGLIT_IOS_APPIUM_SERVER_URL || 'http://127.0.0.1:9100';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const contentText = result =>
  Array.isArray(result?.content)
    ? result.content
        .filter(item => item?.type === 'text' && typeof item.text === 'string')
        .map(item => item.text)
        .join('\n')
    : '';

const resultError = result => {
  if (!result?.isError) return null;
  return contentText(result) || 'Appium MCP action failed';
};

const parsePageSource = result => {
  const text = contentText(result);
  const fenced = text.match(/```xml\s*([\s\S]*?)```/i);
  return fenced ? fenced[1].trim() : text;
};

const parseSessionId = result => {
  const text = contentText(result);
  return text.match(/session created successfully with ID:\s*([^\s]+)/i)?.[1] || null;
};

const parseElementUuid = result => {
  const text = contentText(result);
  return (
    text.match(/element(?: UUID| id)?\s*[:=]\s*([A-Za-z0-9._:-]+)/i)?.[1] ||
    text.match(/\b([0-9a-f]{8}-[0-9a-f-]{27,})\b/i)?.[1] ||
    null
  );
};

const parseActiveBundleId = source =>
  String(source || '').match(/XCUIElementTypeApplication[^>]*\sbundleId="([^"]+)"/)?.[1] || null;

const isRecoverableSessionError = error =>
  /fetch failed|ECONNRESET|ECONNREFUSED|socket|connection (?:closed|reset)|invalid session|session (?:does not exist|not found)|could not proxy command|timed out|timeout|aborted/i.test(
    error?.message || String(error)
  );

const deterministicProxyPort = udid => {
  let hash = 0;
  for (const character of String(udid)) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return APPIUM_PROXY_BASE_PORT + (hash % 500);
};

class AppiumIphoneBackend {
  constructor(options) {
    this.now = options.now || Date.now;
    this.bootstrapWda = options.bootstrapWda;
    this.fetch = options.fetch || fetch;
    this.sessions = new Map();
    this.startPromises = new Map();
    this.proxyProcesses = new Map();
    this.lastRecoveries = new Map();
    this.lastCommands = new Map();
    this.activeCommands = new Map();
    this.readiness = new Map();
    this.readinessPromises = new Map();
    this.transportRepairs = new Map();
    this.client =
      options.client || new AppiumMcpClient({ requestTimeoutMs: APPIUM_BOOT_TIMEOUT_MS });
    this.keepAliveTimer = setInterval(() => void this.keepAliveIdleSessions(), 10_000);
    this.keepAliveTimer.unref?.();
  }

  async requestAppium(session, method, pathname, body, timeoutMs = 15_000) {
    const response = await this.fetch(`${APPIUM_SERVER_URL}${pathname}`, {
      method,
      signal: AbortSignal.timeout(timeoutMs),
      ...(body === undefined
        ? {}
        : {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      // Preserve the HTTP status below when Appium closes an error response without JSON.
    }
    const appiumError = payload?.value?.error;
    if (!response.ok || appiumError) {
      throw new Error(
        payload?.value?.message ||
          payload?.message ||
          appiumError ||
          `Appium request failed (${response.status})`
      );
    }
    return payload?.value ?? payload;
  }

  async getWindowSize(udid) {
    const size = await this.execute(udid, { action: 'windowSize' });
    if (!Number.isFinite(size?.width) || size.width <= 0 ||
        !Number.isFinite(size?.height) || size.height <= 0) {
      throw new Error('Appium did not return valid iPhone point dimensions');
    }
    return { width: size.width, height: size.height };
  }

  async dispatchWebValue(session, selectorStrategy, selector, text) {
    const encodedSessionId = encodeURIComponent(session.sessionId);
    return await this.requestAppium(
      session,
      'POST',
      `/session/${encodedSessionId}/execute/sync`,
      {
        script: `
          const [strategy, selector, text] = arguments;
          const element =
            strategy === 'xpath'
              ? document.evaluate(
                  selector,
                  document,
                  null,
                  XPathResult.FIRST_ORDERED_NODE_TYPE,
                  null
                ).singleNodeValue
              : document.querySelector(selector);
          if (!element) {
            throw new Error('WebView input target was not found');
          }
          element.focus();
          const beforeInput = new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            composed: true,
            data: text,
            inputType: 'insertText',
          });
          if (!element.dispatchEvent(beforeInput)) {
            throw new Error('WebView input was cancelled');
          }
          if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
            const prototype =
              element instanceof HTMLTextAreaElement
                ? HTMLTextAreaElement.prototype
                : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
            if (!setter) throw new Error('WebView input setter is unavailable');
            setter.call(element, text);
          } else if (element.isContentEditable) {
            element.textContent = text;
          } else {
            throw new Error('WebView input target is not editable');
          }
          element.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              composed: true,
              data: text,
              inputType: 'insertText',
            })
          );
          element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          if (element.isContentEditable) {
            const range = document.createRange();
            range.selectNodeContents(element);
            range.collapse(false);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          } else {
            element.setSelectionRange?.(text.length, text.length);
          }
          return {
            value: element.isContentEditable ? element.textContent : element.value,
          };
        `,
        args: [selectorStrategy, selector, text],
      }
    );
  }

  resolveTapPoint(payload) {
    const x = Number(payload.x);
    const y = Number(payload.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('tap requires numeric WDA point coordinates');
    }
    return { x: Math.round(x), y: Math.round(y) };
  }

  async performTouchTap(session, point, callTool = this.client.callTool.bind(this.client)) {
    const x = Math.round(point.x);
    const y = Math.round(point.y);
    return await callTool('appium_perform_actions', {
      actions: [
        {
          type: 'pointer',
          id: 'finger1',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x, y, origin: 'viewport' },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
      sessionId: session.sessionId,
    });
  }

  isEnabled() {
    return true;
  }

  status() {
    return {
      backend: 'appium-mcp',
      package: this.client.packageName,
      sessions: Array.from(this.sessions.entries()).map(([udid, session]) => ({
        udid,
        sessionId: session.sessionId,
        bundleId: session.bundleId,
        proxyPort: session.port,
      })),
      startingUdids: Array.from(this.startPromises.keys()),
      controlReadiness: Array.from(this.readiness.entries()).map(([udid, health]) => ({ udid, ...health })),
      lastRecoveries: Array.from(this.lastRecoveries.entries()).map(([udid, recovery]) => ({
        udid,
        ...recovery,
      })),
      lastCommands: Array.from(this.lastCommands.entries()).map(([udid, at]) => ({ udid, at })),
    };
  }

  async checkReadiness(udid) {
    const session = this.sessions.get(udid);
    if (!session) return { ready: false, state: this.startPromises.has(udid) ? 'starting' : 'not-started' };
    const cached = this.readiness.get(udid);
    if (cached?.sessionId === session.sessionId && this.now() - cached.checkedAt < 5_000) return cached;
    if (this.readinessPromises.has(udid)) return await this.readinessPromises.get(udid);
    if ((this.activeCommands.get(udid) || 0) > 0) return { ready: false, state: 'busy' };
    const promise = (async () => {
      this.activeCommands.set(udid, (this.activeCommands.get(udid) || 0) + 1);
      let health;
      try {
        const status = await this.waitForWda(session.port, 1_500);
        if (!session.wdaSessionId || status?.sessionId !== session.wdaSessionId) {
          throw new Error('WDA session identity does not match the retained Appium session');
        }
        const size = await this.requestAppium(session, 'GET',
          `/session/${encodeURIComponent(session.sessionId)}/window/size`, undefined, 1_500);
        if (!(size?.width > 0 && size?.height > 0)) throw new Error('Appium session did not return device dimensions');
        health = { ready: true, state: 'ready' };
      } catch (error) {
        health = { ready: false, state: 'unavailable', error: error?.message || String(error) };
      } finally {
        this.activeCommands.set(udid, Math.max(0, (this.activeCommands.get(udid) || 1) - 1));
      }
      if (this.sessions.get(udid) !== session) return { ready: false, state: 'session-changed' };
      health = { ...health, sessionId: session.sessionId, checkedAt: this.now() };
      this.readiness.set(udid, health);
      return health;
    })();
    this.readinessPromises.set(udid, promise);
    try { return await promise; }
    finally { this.readinessPromises.delete(udid); }
  }

  async prewarm(udid, bundleId) {
    await this.ensureSession(udid, bundleId);
    // On some physical iOS/WebKit combinations, the first hierarchy request
    // after attaching to an already-running WDA resets the proxy socket. Pay
    // that recovery cost during asynchronous startup instead of the user's
    // first screenshot, tap, or source request.
    await this.execute(udid, { action: 'source', bundleId });
    await this.execute(udid, { action: 'screenshot', bundleId });
    return this.sessions.get(udid);
  }

  async ensureProxy(udid, port) {
    const existing = this.proxyProcesses.get(udid);
    if (existing && !existing.killed) return;
    const iproxy = process.env.AGLIT_IOS_IPROXY_PATH || '/opt/homebrew/bin/iproxy';
    const child = spawn(iproxy, [String(port), '8100', '-u', udid], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr.on('data', () => {});
    child.once('exit', () => {
      if (this.proxyProcesses.get(udid) === child) {
        this.proxyProcesses.delete(udid);
      }
    });
    this.proxyProcesses.set(udid, child);
  }

  async stopProxy(udid) {
    const existing = this.proxyProcesses.get(udid);
    if (!existing) return;
    this.proxyProcesses.delete(udid);
    if (existing.exitCode != null || existing.killed) return;
    await new Promise(resolve => {
      const timeout = setTimeout(resolve, 1_000);
      timeout.unref?.();
      existing.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      existing.kill('SIGTERM');
    });
  }

  async waitForWda(port, timeoutMs = 10_000) {
    const startedAt = Date.now();
    let lastError = null;
    while (Date.now() - startedAt < timeoutMs) {
      try {
        const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
        const response = await this.fetch(`http://127.0.0.1:${port}/status`, {
          signal: AbortSignal.timeout(Math.min(1_500, remainingMs)),
        });
        if (response.ok) {
          const payload = await response.json();
          if (payload?.value?.ready === true) return payload;
        }
      } catch (error) {
        lastError = error;
      }
      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (remainingMs > 0) await sleep(Math.min(150, remainingMs));
    }
    throw new Error(`WDA proxy did not become ready: ${lastError?.message || 'timeout'}`);
  }

  async releaseBootstrapSession(port, sessionId) {
    if (!sessionId) return;
    try {
      await fetch(`http://127.0.0.1:${port}/session/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // WDA may close the response socket after deleting a session. Readiness below is authoritative.
    }
    await this.waitForWda(port);
  }

  async ensureSession(udid, requestedBundleId) {
    const existing = this.sessions.get(udid);
    // The native session follows the foreground app. A bundle hint must not
    // replace it or relaunch an app while inspecting a notification transition.
    // Explicit launch owns foregrounding; rejected sessions own recovery.
    if (existing) {
      return existing;
    }
    if (this.startPromises.has(udid)) return await this.startPromises.get(udid);
    const promise = this.startSession(udid, requestedBundleId);
    this.startPromises.set(udid, promise);
    try {
      return await promise;
    } finally {
      this.startPromises.delete(udid);
    }
  }

  async startSession(udid, requestedBundleId, options = {}) {
    await this.invalidate(udid);
    const port = deterministicProxyPort(udid);
    await this.ensureProxy(udid, port);
    let bootstrap = null;
    if (options.reuseRunningWda) {
      await this.waitForWda(port, 1_500);
    } else {
      bootstrap = await this.bootstrapWda(udid, requestedBundleId);
      if (!bootstrap?.ok || !bootstrap.sessionId) {
        throw new Error(bootstrap?.error || 'Unable to bootstrap the installed WebDriverAgent');
      }
      await this.waitForWda(port);
      await this.releaseBootstrapSession(port, bootstrap.sessionId);
    }

    await this.client.start();
    const selected = await this.client.callTool('select_device', {
      platform: 'ios',
      iosDeviceType: 'real',
      deviceUdid: udid,
    });
    const selectError = resultError(selected);
    if (selectError) throw new Error(selectError);

    const bundleId = requestedBundleId || parseActiveBundleId(bootstrap?.source) || undefined;
    const capabilities = {
      'appium:udid': udid,
      'appium:deviceName': 'iPhone',
      'appium:automationName': 'XCUITest',
      'appium:webDriverAgentUrl': `http://127.0.0.1:${port}`,
      'appium:autoLaunch': false,
      'appium:defaultActiveApplication': 'auto',
      'appium:noReset': true,
      'appium:newCommandTimeout': 3600,
    };
    const created = await this.client.callTool(
      'appium_session_management',
      { action: 'create', platform: 'ios', capabilities: JSON.stringify(capabilities) },
      APPIUM_BOOT_TIMEOUT_MS
    );
    const createError = resultError(created);
    if (createError) throw new Error(createError);
    const sessionId = parseSessionId(created);
    if (!sessionId) throw new Error(`Appium did not return a session id: ${contentText(created)}`);
    const wdaStatus = await this.waitForWda(port);
    const wdaSessionId =
      typeof wdaStatus?.sessionId === 'string' && wdaStatus.sessionId.trim()
        ? wdaStatus.sessionId.trim()
        : null;
    if (!wdaSessionId) {
      throw new Error('WDA did not report the Appium proxy session identity');
    }
    const session = { sessionId, wdaSessionId, bundleId: bundleId || null, port };
    this.sessions.set(udid, session);
    this.lastCommands.set(udid, new Date().toISOString());
    return session;
  }

  async invalidate(udid, options = {}) {
    const existing = this.sessions.get(udid);
    this.sessions.delete(udid);
    this.readiness.delete(udid);
    // Release a hung WDA request before queueing Appium session deletion behind it.
    if (options.resetProxy) {
      await this.stopProxy(udid);
    }
    if (existing) {
      try {
        await this.client.callTool('appium_session_management', {
          action: 'delete',
          sessionId: existing.sessionId,
        }, options.timeoutMs);
      } catch {
        // A dead Appium session is repaired by the next ensureSession call.
      }
    }
  }

  async execute(udid, payload) {
    const deadline = createDeadline(payload.timeoutMs || 25_000, this.now);
    // A command arriving during the bounded idle proxy repair waits before
    // sending any input. That wait consumes the original action deadline.
    if (this.transportRepairs.has(udid)) await this.transportRepairs.get(udid);
    this.activeCommands.set(udid, (this.activeCommands.get(udid) || 0) + 1);
    try {
      return await this.executeWithRecovery(udid, payload, deadline);
    } finally {
      this.activeCommands.set(udid, Math.max(0, (this.activeCommands.get(udid) || 1) - 1));
      this.lastCommands.set(udid, new Date().toISOString());
    }
  }

  async executeWithRecovery(udid, payload, deadline) {
    try {
      return await this.executeOnce(udid, payload, deadline);
    } catch (firstError) {
      this.readiness.delete(udid);
      // Recovery shares the action budget. Never send a late retry after its caller expired.
      if (deadline?.expired()) throw firstError;
      if (!isRecoverableSessionError(firstError)) throw firstError;
      const readOnly = ['screenshot', 'source', 'windowSize'].includes(payload.action);
      const rejectedSession = /invalid session|session (?:does not exist|not found)/i.test(
        firstError?.message || String(firstError)
      );
      if (!readOnly && !rejectedSession) {
        throw new Error(
          `iPhone ${payload.action} result is unknown after a connection failure; it was not replayed. Inspect the current device before issuing more input. ${firstError?.message || firstError}`
        );
      }
      const existingSession = this.sessions.get(udid);
      // A USB/proxy disconnect does not prove that the on-device session died.
      // Restore that exact transport first and retry only a read. Never replay
      // ambiguous input, nor infer a valid session from readiness alone.
      if (readOnly && !rejectedSession && existingSession) {
        try {
          await this.ensureProxy(udid, existingSession.port);
          let status;
          try {
            status = await this.waitForWda(existingSession.port, 1_500);
          } catch {
            await this.stopProxy(udid);
            await this.ensureProxy(udid, existingSession.port);
            status = await this.waitForWda(existingSession.port, 1_500);
          }
          if (status?.sessionId === existingSession.wdaSessionId &&
              this.sessions.get(udid) === existingSession) {
            const result = await this.executeOnce(udid, payload, deadline);
            this.lastRecoveries.set(udid, {
              at: new Date().toISOString(),
              action: payload.action,
              sessionPreserved: true,
              error: firstError?.message || String(firstError),
            });
            return result;
          }
        } catch (transportError) {
          if (!isRecoverableSessionError(transportError)) throw transportError;
          // A rejected session or sustained transport failure uses the bounded
          // session recovery below. Healthy sessions keep their identity.
        }
      }
      const previousBundleId = existingSession?.bundleId || payload.bundleId;
      this.lastRecoveries.set(udid, {
        at: new Date().toISOString(),
        action: payload.action,
        error: firstError?.message || String(firstError),
      });
      if (deadline?.expired()) throw firstError;
      await this.invalidate(udid, { resetProxy: true, timeoutMs: deadline?.remaining() });
      try {
        try {
          await this.startSession(udid, previousBundleId, { reuseRunningWda: true });
        } catch {
          // The installed WDA process may genuinely be gone. The normal
          // bootstrap path below relaunches it once before the retry.
        }
        return await this.executeOnce(udid, payload, deadline);
      } catch (retryError) {
        throw new Error(
          `Appium iPhone action failed after session recovery: ${retryError?.message || retryError}; initial failure: ${firstError?.message || firstError}`
        );
      }
    }
  }

  async keepAliveIdleSessions() {
    const now = Date.now();
    for (const [udid, session] of this.sessions.entries()) {
      const lastCommandAt = Date.parse(this.lastCommands.get(udid) || '') || 0;
      if ((this.activeCommands.get(udid) || 0) > 0 || now - lastCommandAt < 15_000) continue;
      this.activeCommands.set(udid, 1);
      try {
        // Keep the physical WDA transport warm without issuing an Appium
        // session command. Orientation reads intermittently reset the WDA
        // proxy on real iPhones, which made a healthy persistent session get
        // replaced between taps and added several seconds to every QA step.
        // A bounded readiness probe exercises the same usbmux/iproxy path and
        // leaves the Appium session untouched. Real user commands remain the
        // authority for deciding whether that session needs recovery.
        await this.waitForWda(session.port, 1_500);
      } catch (probeError) {
        try {
          // A short usbmux/iproxy hiccup must not discard a healthy Appium
          // session. Starting WDA again is slow enough to outlive the host
          // mobile-action timeout, which can deliver a stale tap after its
          // caller has already failed. Require a sustained transport outage
          // before invalidating the session.
          await this.waitForWda(session.port, 10_000);
        } catch (error) {
          this.readiness.delete(udid);
          // Repair only the USB forwarding process, and only while this probe
          // remains the sole command. Never replace WDA or replay device input.
          if (this.sessions.get(udid) === session && this.activeCommands.get(udid) === 1) {
            try {
              const repair = (async () => {
                await this.stopProxy(udid);
                if (this.sessions.get(udid) !== session) return null;
                await this.ensureProxy(udid, session.port);
                return await this.waitForWda(session.port, 1_500);
              })();
              // Set before yielding so new commands cannot race proxy replacement.
              this.transportRepairs.set(udid, repair.catch(() => null));
              try {
                const status = await repair;
                if (this.sessions.get(udid) === session && status?.sessionId === session.wdaSessionId && session.wdaSessionId) {
                  this.lastRecoveries.set(udid, {
                    at: new Date().toISOString(), action: 'keepAlive', sessionPreserved: true,
                    transportRepaired: true, error: error?.message || String(error),
                  });
                  continue;
                }
              } finally {
                this.transportRepairs.delete(udid);
              }
            } catch {
              // Retain the failure and original session for explicit command recovery.
            }
          }
          this.lastRecoveries.set(udid, {
            at: new Date().toISOString(),
            action: 'keepAlive',
            error: `${error?.message || String(error)}; initial probe: ${
              probeError?.message || String(probeError)
            }`,
          });
          // A background status probe is not authoritative enough to destroy
          // the user's persistent input session. The next real command already
          // performs one bounded invalidate/recreate retry when the session is
          // genuinely unusable.
        }
      } finally {
        this.activeCommands.set(udid, Math.max(0, (this.activeCommands.get(udid) || 1) - 1));
        this.lastCommands.set(udid, new Date().toISOString());
      }
    }
  }

  async executeOnce(udid, payload, deadline = createDeadline(25_000, this.now)) {
    const session = await this.ensureSession(udid, payload.bundleId);
    if (deadline.expired()) throw new Error(`iPhone ${payload.action} deadline expired before control became ready; no input was sent`);
    const callTool = async (name, args) => {
      if (deadline.expired()) throw new Error(`iPhone ${payload.action} deadline expired; no further commands were sent`);
      const result = await this.client.callTool(name, args, deadline.remaining());
      if (deadline.expired()) throw new Error(`iPhone ${payload.action} deadline expired; command outcome is unknown and was not replayed`);
      return result;
    };
    let result;
    let contextSummary = '';
    if (payload.action === 'windowSize') {
      return await this.requestAppium(
        session, 'GET', `/session/${encodeURIComponent(session.sessionId)}/window/size`,
        undefined, Math.min(5_000, deadline.remaining())
      );
    }
    if (payload.action === 'tap') {
      let elementUUID;
      const selectorStrategy = payload.using || 'accessibility id';
      if (
        payload.selector &&
        (selectorStrategy === 'accessibility id' ||
          selectorStrategy === 'css selector' ||
          selectorStrategy === 'xpath')
      ) {
        const listedContexts = await callTool('appium_context', {
          action: 'list',
          sessionId: session.sessionId,
        });
        contextSummary = contentText(listedContexts);
        const contextListError = resultError(listedContexts);
        const webViewContexts = contextListError
          ? []
          : [...new Set(contentText(listedContexts).match(/WEBVIEW_[A-Za-z0-9._-]+/g) || [])];
        if (webViewContexts.length > 0) {
          let webElementFound = false;
          try {
            for (const webViewContext of webViewContexts) {
              const switched = await callTool('appium_context', {
                action: 'switch',
                context: webViewContext,
                sessionId: session.sessionId,
              });
              if (resultError(switched)) continue;
              const found = await callTool('appium_find_element', {
                strategy:
                  selectorStrategy === 'accessibility id' ? 'css selector' : selectorStrategy,
                selector:
                  selectorStrategy === 'accessibility id'
                    ? `[aria-label=${JSON.stringify(payload.selector)}]`
                    : payload.selector,
                sessionId: session.sessionId,
              });
              const findError = resultError(found);
              elementUUID = findError ? null : parseElementUuid(found);
              if (!elementUUID) continue;
              webElementFound = true;
              result = await callTool('appium_gesture', {
                action: 'tap',
                elementUUID,
                sessionId: session.sessionId,
              });
              break;
            }
          } finally {
            const restored = await callTool('appium_context', {
              action: 'switch',
              context: 'NATIVE_APP',
              sessionId: session.sessionId,
            });
            const restoreError = resultError(restored);
            if (restoreError) throw new Error(restoreError);
          }
          if (webElementFound) {
            const webTapError = resultError(result);
            if (webTapError) throw new Error(webTapError);
          } else {
            elementUUID = null;
          }
        }
      }
      if (payload.selector && !result) {
        const found = await callTool('appium_find_element', {
          strategy: payload.using || 'accessibility id',
          selector: payload.selector,
          sessionId: session.sessionId,
        });
        const findError = resultError(found);
        if (findError) throw new Error(findError);
        elementUUID = parseElementUuid(found);
        if (!elementUUID)
          throw new Error(`Appium did not return an element UUID: ${contentText(found)}`);
      }
      if (result) {
        // The WebView-context gesture already completed and the native context
        // was restored above.
      } else if (elementUUID) {
        result = await callTool('appium_gesture', {
          action: 'tap',
          elementUUID,
          sessionId: session.sessionId,
        });
      } else {
        const point = this.resolveTapPoint(payload);
        result = await this.performTouchTap(session, point, callTool);
      }
    } else if (payload.action === 'longPress') {
      result = await callTool('appium_gesture', {
        action: 'long_press',
        x: Math.round(payload.x),
        y: Math.round(payload.y),
        duration: Math.round(Number(payload.duration || 1.25) * 1000),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'swipe') {
      result = await callTool('appium_gesture', {
        action: 'swipe',
        x: Math.round(payload.x),
        y: Math.round(payload.y),
        endX: Math.round(payload.endX),
        endY: Math.round(payload.endY),
        duration: Math.round(Number(payload.duration || 0.3) * 1000),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'pinch') {
      result = await callTool('appium_gesture', {
        action: 'pinch_zoom',
        x: Math.round(payload.x),
        y: Math.round(payload.y),
        scale: Number(payload.scale),
        duration: Math.round(Number(payload.duration || 0.45) * 1000),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'type') {
      result = await callTool('appium_set_value', {
        text: String(payload.text || ''),
        w3cActions: true,
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'setValue') {
      if (!payload.selector) {
        throw new Error('setValue requires an explicit selector');
      }
      const selectorStrategy = payload.using || 'accessibility id';
      if (
        payload.selector &&
        (selectorStrategy === 'accessibility id' ||
          selectorStrategy === 'css selector' ||
          selectorStrategy === 'xpath')
      ) {
        const listedContexts = await callTool('appium_context', {
          action: 'list',
          sessionId: session.sessionId,
        });
        contextSummary = contentText(listedContexts);
        const webViewContexts = resultError(listedContexts)
          ? []
          : [...new Set(contentText(listedContexts).match(/WEBVIEW_[A-Za-z0-9._-]+/g) || [])];
        try {
          for (const webViewContext of webViewContexts) {
            const switched = await callTool('appium_context', {
              action: 'switch',
              context: webViewContext,
              sessionId: session.sessionId,
            });
            if (resultError(switched)) continue;
            const found = await callTool('appium_find_element', {
              strategy: selectorStrategy === 'accessibility id' ? 'css selector' : selectorStrategy,
              selector:
                selectorStrategy === 'accessibility id'
                  ? `[aria-label=${JSON.stringify(payload.selector)}]`
                  : payload.selector,
              sessionId: session.sessionId,
            });
            const elementUUID = resultError(found) ? null : parseElementUuid(found);
            if (!elementUUID) continue;
            const webSelector =
              selectorStrategy === 'accessibility id'
                ? `[aria-label=${JSON.stringify(payload.selector)}]`
                : payload.selector;
            const detail = await this.dispatchWebValue(
              session,
              selectorStrategy === 'xpath' ? 'xpath' : 'css selector',
              webSelector,
              String(payload.text || '')
            );
            result = {
              content: [{ type: 'text', text: `WebView value dispatched: ${JSON.stringify(detail)}` }],
            };
            break;
          }
        } finally {
          if (webViewContexts.length > 0) {
            const restored = await callTool('appium_context', {
              action: 'switch',
              context: 'NATIVE_APP',
              sessionId: session.sessionId,
            });
            const restoreError = resultError(restored);
            if (restoreError) throw new Error(restoreError);
          }
        }
      }
      if (!result) {
        const target = await callTool('appium_find_element', {
          strategy: selectorStrategy,
          selector: payload.selector,
          sessionId: session.sessionId,
        });
        const targetError = resultError(target);
        if (targetError) throw new Error(targetError);
        const elementUUID = parseElementUuid(target);
        if (!elementUUID)
          throw new Error(`Appium did not return an element UUID: ${contentText(target)}`);
        result = await callTool('appium_set_value', {
          elementUUID,
          text: String(payload.text || ''),
          sessionId: session.sessionId,
        });
      }
    } else if (payload.action === 'source') {
      result = await callTool('appium_get_page_source', {
        sessionId: session.sessionId,
      });
      const error = resultError(result);
      if (error) throw new Error(error);
      return {
        ok: true,
        backend: 'appium-mcp',
        sessionId: session.sessionId,
        source: parsePageSource(result),
      };
    } else if (payload.action === 'orientation') {
      if (payload.orientation === 'LANDSCAPE_RIGHT') {
        // Appium MCP exposes only portrait/left landscape. Use the same owned
        // WDA session for the native driver's explicit opposite orientation.
        const response = await this.fetch(
          `http://127.0.0.1:${session.port}/session/${encodeURIComponent(session.wdaSessionId)}/orientation`,
          {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ orientation: 'UIA_DEVICE_ORIENTATION_LANDSCAPERIGHT' }),
            signal: AbortSignal.timeout(Math.min(15_000, deadline.remaining())),
          }
        );
        const payload = await response.json();
        if (!response.ok || payload?.value?.error) {
          throw new Error(payload?.value?.message || 'Native opposite landscape rotation failed');
        }
        return { ok: true, backend: 'appium-wda', sessionId: session.sessionId };
      }
      result = await callTool('appium_orientation', {
        action: 'set',
        orientation: payload.orientation,
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'key') {
      // Physical Home can acknowledge without leaving the foreground app on
      // Face ID iPhones. Native backgroundApp performs the system transition;
      // -1 prevents Appium from automatically bringing the app back after 5s.
      result =
        payload.key === 'HOME'
          ? await callTool('appium_app_lifecycle', {
              action: 'background',
              seconds: -1,
              sessionId: session.sessionId,
            })
          : await callTool('appium_mobile_press_key', {
              key: payload.key,
              sessionId: session.sessionId,
            });
    } else if (payload.action === 'hideKeyboard') {
      result = await callTool('appium_mobile_keyboard', {
        action: 'hide',
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'screenshot') {
      result = await callTool('appium_screenshot', {
        returnRawBase64: true,
        sessionId: session.sessionId,
      });
      const error = resultError(result);
      if (error) throw new Error(error);
      const image = result.content?.find(
        item => item?.type === 'image' && typeof item.data === 'string'
      );
      if (!image) throw new Error('Appium screenshot did not return image data');
      return {
        ok: true,
        backend: 'appium-mcp',
        sessionId: session.sessionId,
        pngBase64: image.data,
      };
    } else {
      return null;
    }
    const error = resultError(result);
    if (error) throw new Error(error);
    return {
      ok: true,
      backend: 'appium-mcp',
      sessionId: session.sessionId,
      detail: [contextSummary, contentText(result)].filter(Boolean).join('\n'),
    };
  }
}

module.exports = {
  AppiumIphoneBackend,
  contentText,
  deterministicProxyPort,
  parseActiveBundleId,
  parseElementUuid,
  parsePageSource,
  parseSessionId,
  resultError,
  isRecoverableSessionError,
};
