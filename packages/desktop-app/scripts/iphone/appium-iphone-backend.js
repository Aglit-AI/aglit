const { spawn } = require('child_process');
const { AppiumMcpClient } = require('./appium-mcp-client');

const APPIUM_PROXY_BASE_PORT = Number.parseInt(
  process.env.AGLIT_IOS_APPIUM_PROXY_BASE_PORT || '18100',
  10
);
const APPIUM_BOOT_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_APPIUM_BOOT_TIMEOUT_MS || '45000',
  10
);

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
  /ECONNRESET|ECONNREFUSED|socket|connection (?:closed|reset)|invalid session|session (?:does not exist|not found)|could not proxy command/i.test(
    error?.message || String(error)
  );

const deterministicProxyPort = udid => {
  let hash = 0;
  for (const character of String(udid)) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return APPIUM_PROXY_BASE_PORT + (hash % 500);
};

class AppiumIphoneBackend {
  constructor(options) {
    this.bootstrapWda = options.bootstrapWda;
    this.sessions = new Map();
    this.startPromises = new Map();
    this.proxyProcesses = new Map();
    this.lastRecoveries = new Map();
    this.lastCommands = new Map();
    this.activeCommands = new Map();
    this.client =
      options.client || new AppiumMcpClient({ requestTimeoutMs: APPIUM_BOOT_TIMEOUT_MS });
    this.keepAliveTimer = setInterval(() => void this.keepAliveIdleSessions(), 10_000);
    this.keepAliveTimer.unref?.();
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
      lastRecoveries: Array.from(this.lastRecoveries.entries()).map(([udid, recovery]) => ({
        udid,
        ...recovery,
      })),
      lastCommands: Array.from(this.lastCommands.entries()).map(([udid, at]) => ({ udid, at })),
    };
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
    child.once('exit', () => this.proxyProcesses.delete(udid));
    this.proxyProcesses.set(udid, child);
  }

  async waitForWda(port, timeoutMs = 10_000) {
    const startedAt = Date.now();
    let lastError = null;
    while (Date.now() - startedAt < timeoutMs) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/status`);
        if (response.ok) {
          const payload = await response.json();
          if (payload?.value?.ready === true) return payload;
        }
      } catch (error) {
        lastError = error;
      }
      await sleep(150);
    }
    throw new Error(`WDA proxy did not become ready: ${lastError?.message || 'timeout'}`);
  }

  async releaseBootstrapSession(port, sessionId) {
    if (!sessionId) return;
    try {
      await fetch(`http://127.0.0.1:${port}/session/${encodeURIComponent(sessionId)}`, {
        method: 'DELETE',
      });
    } catch {
      // WDA may close the response socket after deleting a session. Readiness below is authoritative.
    }
    await this.waitForWda(port);
  }

  async ensureSession(udid, requestedBundleId) {
    const existing = this.sessions.get(udid);
    if (
      existing &&
      (!requestedBundleId || !existing.bundleId || existing.bundleId === requestedBundleId)
    ) {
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
    const session = { sessionId, bundleId: bundleId || null, port };
    this.sessions.set(udid, session);
    this.lastCommands.set(udid, new Date().toISOString());
    return session;
  }

  async invalidate(udid) {
    const existing = this.sessions.get(udid);
    this.sessions.delete(udid);
    if (!existing) return;
    try {
      await this.client.callTool('appium_session_management', {
        action: 'delete',
        sessionId: existing.sessionId,
      });
    } catch {
      // A dead Appium session is repaired by the next ensureSession call.
    }
  }

  async execute(udid, payload) {
    this.activeCommands.set(udid, (this.activeCommands.get(udid) || 0) + 1);
    try {
      return await this.executeWithRecovery(udid, payload);
    } finally {
      this.activeCommands.set(udid, Math.max(0, (this.activeCommands.get(udid) || 1) - 1));
      this.lastCommands.set(udid, new Date().toISOString());
    }
  }

  async executeWithRecovery(udid, payload) {
    try {
      return await this.executeOnce(udid, payload);
    } catch (firstError) {
      if (!isRecoverableSessionError(firstError)) throw firstError;
      const previousBundleId = this.sessions.get(udid)?.bundleId || payload.bundleId;
      this.lastRecoveries.set(udid, {
        at: new Date().toISOString(),
        action: payload.action,
        error: firstError?.message || String(firstError),
      });
      await this.invalidate(udid);
      try {
        try {
          await this.startSession(udid, previousBundleId, { reuseRunningWda: true });
        } catch {
          // The installed WDA process may genuinely be gone. The normal
          // bootstrap path below relaunches it once before the retry.
        }
        return await this.executeOnce(udid, payload);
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
        const result = await this.client.callTool('appium_orientation', {
          action: 'get',
          sessionId: session.sessionId,
        });
        const error = resultError(result);
        if (error) throw new Error(error);
      } catch (error) {
        if (isRecoverableSessionError(error)) {
          this.lastRecoveries.set(udid, {
            at: new Date().toISOString(),
            action: 'keepAlive',
            error: error?.message || String(error),
          });
          try {
            await this.startSession(udid, session.bundleId, { reuseRunningWda: true });
          } catch {
            try {
              await this.ensureSession(udid, session.bundleId);
            } catch {
              // The next timer tick or user action retains the same bootstrap.
            }
          }
        }
      } finally {
        this.activeCommands.set(udid, 0);
        this.lastCommands.set(udid, new Date().toISOString());
      }
    }
  }

  async executeOnce(udid, payload) {
    const session = await this.ensureSession(udid, payload.bundleId);
    let result;
    if (payload.action === 'tap') {
      let elementUUID;
      if (payload.selector) {
        const found = await this.client.callTool('appium_find_element', {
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
      result = await this.client.callTool('appium_gesture', {
        action: 'tap',
        ...(elementUUID ? { elementUUID } : { x: Math.round(payload.x), y: Math.round(payload.y) }),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'longPress') {
      result = await this.client.callTool('appium_gesture', {
        action: 'long_press',
        x: Math.round(payload.x),
        y: Math.round(payload.y),
        duration: Math.round(Number(payload.duration || 1.25) * 1000),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'swipe') {
      result = await this.client.callTool('appium_gesture', {
        action: 'swipe',
        x: Math.round(payload.x),
        y: Math.round(payload.y),
        endX: Math.round(payload.endX),
        endY: Math.round(payload.endY),
        duration: Math.round(Number(payload.duration || 0.3) * 1000),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'pinch') {
      result = await this.client.callTool('appium_gesture', {
        action: 'pinch_zoom',
        x: Math.round(payload.x),
        y: Math.round(payload.y),
        scale: Number(payload.scale),
        duration: Math.round(Number(payload.duration || 0.45) * 1000),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'type') {
      result = await this.client.callTool('appium_set_value', {
        text: String(payload.text || ''),
        w3cActions: true,
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'setValue') {
      const found = await this.client.callTool('appium_find_element', {
        strategy: payload.using || 'accessibility id',
        selector: payload.selector,
        sessionId: session.sessionId,
      });
      const findError = resultError(found);
      if (findError) throw new Error(findError);
      const elementUUID = parseElementUuid(found);
      if (!elementUUID)
        throw new Error(`Appium did not return an element UUID: ${contentText(found)}`);
      result = await this.client.callTool('appium_set_value', {
        elementUUID,
        text: String(payload.text || ''),
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'source') {
      result = await this.client.callTool('appium_get_page_source', {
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
      result = await this.client.callTool('appium_orientation', {
        action: 'set',
        orientation: payload.orientation,
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'key') {
      result = await this.client.callTool('appium_mobile_press_key', {
        key: payload.key,
        sessionId: session.sessionId,
      });
    } else if (payload.action === 'screenshot') {
      result = await this.client.callTool('appium_screenshot', {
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
      detail: contentText(result),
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
