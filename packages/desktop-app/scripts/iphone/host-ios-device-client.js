#!/usr/bin/env node

/**
 * VM-side client for a host-connected iPhone bridge.
 */

// Protected XCTest bootstrap must run on the original USB Mac, not the VM.
if (require.main === module && process.argv[2] === 'authorize-xctest') {
  require('./iphone-xctest-auth.cjs').main().catch(() => {
    console.error('Protected iPhone authorization failed; no credential details logged');
    process.exitCode = 1;
  });
  return;
}

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createDeadline, rewriteTartGuestBridgeUrl } = require('./iphone-bridge-reliability');

const DEFAULT_MANAGED_DEVICE_ID = '6274c588cc041450';

function readManagedBridgeUrl() {
  const managedDeviceId = (
    process.env.AGLIT_MANAGED_DEVICE_ID ||
    process.env.AGLIT_DEVICE_ID ||
    DEFAULT_MANAGED_DEVICE_ID
  ).trim();
  const registryCandidates = [
    process.env.AGLIT_MANAGED_DEVICE_REGISTRY_PATH,
    path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      'pipeline', 'data', 'managed-device-registry.json'
    ),
  ].filter(Boolean);
  for (const registryPath of registryCandidates) {
    try {
      const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      if (!Array.isArray(registry)) continue;
      const device = registry.find(entry => entry?.deviceId === managedDeviceId);
      const bridgeUrl = device?.iosDevices?.find(
        entry => typeof entry?.bridgeUrl === 'string' && entry.bridgeUrl.trim()
      )?.bridgeUrl;
      if (typeof bridgeUrl === 'string' && bridgeUrl.trim()) {
        return bridgeUrl.trim().replace(/\/$/, '');
      }
    } catch {
      // Try the next explicit registry location.
    }
  }
  return null;
}

const configuredBridgeUrl = rewriteTartGuestBridgeUrl(
  (process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL || readManagedBridgeUrl() || '').replace(/\/$/, '')
);
if (!configuredBridgeUrl) {
  throw new Error(
    'No host iOS bridge is configured for this managed device. Set AGLIT_HOST_IOS_DEVICE_BRIDGE_URL or add an exact deviceId registry entry.'
  );
}
// One exact endpoint owns each managed iPhone. Do not probe unrelated local or
// legacy bridges after a failure: they may belong to another runtime and can
// return a plausible but stale device state.
const bridgeUrlCandidates = [configuredBridgeUrl];
let activeBridgeUrl = configuredBridgeUrl;
const token = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';
const command = process.argv[2] || 'status';
const args = process.argv.slice(3);
const DEFAULT_REQUEST_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_HOST_IOS_CLIENT_TIMEOUT_MS || '45000',
  10
);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function headers(extra = {}) {
  return {
    ...extra,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

async function request(method, path, body, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  let lastError = null;
  const deadline = createDeadline(timeoutMs);
  for (const bridgeUrl of bridgeUrlCandidates) {
    if (deadline.expired()) break;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), deadline.remaining());
    try {
      const res = await fetch(`${bridgeUrl}${path}`, {
        method,
        headers: headers(body ? { 'content-type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { ok: false, error: text };
      }
      if (!res.ok) {
        const error = new Error(payload.error || `Bridge returned HTTP ${res.status}`);
        error.bridgeResponse = true;
        throw error;
      }
      if (payload && payload.ok === false) {
        const error = new Error(payload.error || 'Bridge operation failed');
        error.bridgeResponse = true;
        throw error;
      }
      activeBridgeUrl = bridgeUrl;
      return payload;
    } catch (error) {
      if (error.bridgeResponse) throw error;
      lastError = error;
      continue;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
  if (lastError?.name === 'AbortError') {
    throw new Error(`Host iOS bridge request timed out after ${timeoutMs}ms`);
  }
  throw lastError || new Error(`Unable to reach host iOS bridge within ${timeoutMs}ms`);
}

async function uploadFile(pathname, filePath, timeoutMs = 600000) {
  await request('GET', '/health', null, DEFAULT_REQUEST_TIMEOUT_MS);
  const controller = new AbortController();
  const timeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
  let res;
  try {
    res = await fetch(`${activeBridgeUrl}${pathname}`, {
      method: 'POST',
      headers: headers({ 'content-type': 'application/gzip' }),
      body: fs.readFileSync(filePath),
      signal: controller.signal,
    });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  const text = await res.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { ok: false, error: text };
  }
  if (!res.ok) {
    throw new Error(payload.error || `Bridge returned HTTP ${res.status}`);
  }
  if (payload && payload.ok === false) {
    throw new Error(payload.error || 'Bridge upload operation failed');
  }
  return payload;
}

function print(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function appendQueryParam(url, key, value) {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    return url;
  }
}

function prepareDevClientUrl(url) {
  let prepared = appendQueryParam(url, 'disableOnboarding', '1');
  prepared = appendQueryParam(prepared, 'lazy', 'false');
  return prepared;
}

function readInfoPlistValue(appPath, key) {
  const infoPlist = path.join(appPath, 'Info.plist');
  if (!fs.existsSync(infoPlist)) {
    return '';
  }
  const result = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, infoPlist], {
    encoding: 'utf8',
  });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
}

function readLocalBundleMetadata(appPath) {
  return {
    bundleId: readInfoPlistValue(appPath, 'CFBundleIdentifier'),
    version: readInfoPlistValue(appPath, 'CFBundleShortVersionString'),
    build: readInfoPlistValue(appPath, 'CFBundleVersion'),
  };
}

async function installedAppStatus(udid, targetApp) {
  const params = new URLSearchParams({ udid });
  if (targetApp?.bundleId) params.set('bundleId', targetApp.bundleId);
  if (targetApp?.version) params.set('expectedVersion', targetApp.version);
  if (targetApp?.build) params.set('expectedBuild', targetApp.build);
  return await request(
    'GET',
    `/installed-app?${params.toString()}`,
    null,
    DEFAULT_REQUEST_TIMEOUT_MS
  );
}

async function captureScreenshot(udid, outputPath, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const payload = await request('POST', '/screenshot', { udid, timeoutMs }, timeoutMs);
  if (payload.ok && payload.pngBase64 && outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, Buffer.from(payload.pngBase64, 'base64'));
    delete payload.pngBase64;
    payload.outputPath = outputPath;
  }
  return payload;
}

async function main() {
  if (command === 'health') {
    print(await request('GET', '/health'));
    return;
  }
  if (command === 'status') {
    print(await request('GET', '/status'));
    return;
  }
  if (command === 'devices') {
    print(await request('GET', '/devices'));
    return;
  }
  if (command === 'mcp-manifest') {
    print(await request('GET', '/mcp/manifest'));
    return;
  }
  if (command === 'screenshot') {
    const [udid, outputPath] = args;
    print(await captureScreenshot(udid, outputPath));
    return;
  }
  if (command === 'screenshot-series') {
    const [udid, outputPrefix, countRaw = '6', intervalMsRaw = '10000'] = args;
    if (!udid || !outputPrefix) {
      throw new Error('Usage: screenshot-series <udid> <output-prefix> [count] [interval-ms]');
    }
    const count = Math.max(1, Math.min(Number.parseInt(countRaw, 10) || 6, 60));
    const intervalMs = Math.max(1000, Number.parseInt(intervalMsRaw, 10) || 10000);
    const captures = [];
    for (let index = 0; index < count; index += 1) {
      const outputPath = `${outputPrefix}-${String(index + 1).padStart(2, '0')}.png`;
      const startedAt = new Date().toISOString();
      try {
        const payload = await captureScreenshot(udid, outputPath);
        captures.push({
          ok: payload.ok === true,
          outputPath,
          startedAt,
          backend: payload.backend,
          error: payload.error,
        });
      } catch (error) {
        captures.push({
          ok: false,
          outputPath,
          startedAt,
          error: error.message || String(error),
        });
      }
      if (index < count - 1) {
        await sleep(intervalMs);
      }
    }
    print({ ok: captures.some(capture => capture.ok), captures });
    return;
  }
  if (command === 'stream') {
    const [udid, fps = '2'] = args;
    if (!udid) {
      throw new Error('Usage: stream <udid> [fps]');
    }
    await request('GET', '/health', null, DEFAULT_REQUEST_TIMEOUT_MS);
    print({
      ok: true,
      streamType: 'mjpeg',
      streamUrl: `${activeBridgeUrl}/stream.mjpeg?udid=${encodeURIComponent(udid)}&fps=${encodeURIComponent(fps)}`,
      controlUrl: `${activeBridgeUrl}/control?udid=${encodeURIComponent(udid)}&fps=${encodeURIComponent(fps)}`,
    });
    return;
  }
  if (command === 'install') {
    const [udid, appPath] = args;
    print(await request('POST', '/install', { udid, appPath }));
    return;
  }
  if (command === 'install-local') {
    const [udid, appPath] = args;
    if (!udid || !appPath) {
      throw new Error('Usage: install-local <udid> <vm-app-path>');
    }
    const stat = fs.statSync(appPath);
    if (!stat.isDirectory() || !appPath.endsWith('.app')) {
      throw new Error(`Expected a .app directory, got ${appPath}`);
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-app-'));
    const archivePath = path.join(tempDir, 'app.tgz');
    const bundleName = path.basename(appPath);
    const targetApp = readLocalBundleMetadata(appPath);
    const tarResult = spawnSync('/usr/bin/tar', [
      '-czf',
      archivePath,
      '-C',
      path.dirname(appPath),
      bundleName,
    ]);
    if (tarResult.status !== 0) {
      throw new Error('Failed to archive .app directory');
    }
    try {
      print(
        await uploadFile(
          `/install-archive?udid=${encodeURIComponent(udid)}&bundleName=${encodeURIComponent(
            bundleName
          )}`,
          archivePath
        )
      );
    } catch (error) {
      await sleep(5000);
      const status = await installedAppStatus(udid, targetApp).catch(statusError => ({
        ok: false,
        error: statusError.message || String(statusError),
      }));
      if (status?.verified) {
        print({
          ok: true,
          backend: 'install-local-verified-after-upload-error',
          uploadError: error.message || String(error),
          targetApp,
          ...status,
        });
        return;
      }
      throw error;
    }
    return;
  }
  if (command === 'launch') {
    const [udid, bundleId = 'ai.aglit.mobile'] = args;
    print(await request('POST', '/launch', { udid, bundleId, restart: args.includes('--restart') }));
    return;
  }
  if (command === 'launch-dev-client') {
    const [udid, bundleId = 'ai.aglit.mobile', initialUrl] = args;
    if (!udid || !bundleId || !initialUrl) {
      throw new Error('Usage: launch-dev-client <udid> <bundleId> <initialUrl>');
    }
    const devClientUrl = prepareDevClientUrl(initialUrl);
    print(
      await request('POST', '/launch', {
        udid,
        bundleId,
        env: { AGLIT_EXPO_INITIAL_URL: devClientUrl },
        payloadUrl: `aglit-ai://expo-development-client/?url=${encodeURIComponent(devClientUrl)}`,
        arguments: ['--', '--initialUrl', devClientUrl, 'initialUrl', devClientUrl],
      })
    );
    return;
  }
  if (command === 'mobile-action') {
    const [udid, action, ...rest] = args;
    if (!udid || !action) {
      throw new Error('Usage: mobile-action <udid> <action> [...args]');
    }
    if (action === 'tap') {
      const [x, y] = rest;
      print(await request('POST', '/mobile-action', { udid, action, x, y }));
      return;
    }
    if (action === 'tap-system' || action === 'tap_system') {
      const [x, y] = rest;
      print(
        await request('POST', '/mobile-action', {
          udid,
          action: 'tap',
          x,
          y,
          bundleId: 'com.apple.springboard',
          systemUi: true,
        })
      );
      return;
    }
    if (action === 'tap-selector' || action === 'tap_selector') {
      const [selector, using = 'accessibility id'] = rest;
      if (!selector) {
        throw new Error('Usage: mobile-action <udid> tap-selector <selector> [using]');
      }
      print(await request('POST', '/mobile-action', { udid, action: 'tap', selector, using }));
      return;
    }
    if (action === 'type') {
      print(await request('POST', '/mobile-action', { udid, action, text: rest.join(' ') }));
      return;
    }
    if (action === 'set-value' || action === 'setValue') {
      const text = rest.join(' ');
      print(await request('POST', '/mobile-action', { udid, action: 'set-value', text }));
      return;
    }
    if (action === 'set-value-index' || action === 'setValueIndex') {
      const [targetIndex, ...textParts] = rest;
      const text = textParts.join(' ');
      print(
        await request('POST', '/mobile-action', {
          udid,
          action: 'set-value',
          targetIndex: Number.parseInt(String(targetIndex || '0'), 10),
          text,
        })
      );
      return;
    }
    if (action === 'drag' || action === 'swipe') {
      const [startX, startY, endX, endY] = rest;
      print(
        await request('POST', '/mobile-action', {
          udid,
          action,
          startX,
          startY,
          endX,
          endY,
        })
      );
      return;
    }
    if (action === 'press') {
      const [button = 'home'] = rest;
      print(await request('POST', '/mobile-action', { udid, action, button }));
      return;
    }
    if (action === 'unlock' || action === 'unlock-passcode') {
      const [passcode = ''] = rest;
      print(await request('POST', '/mobile-action', { udid, action, passcode }));
      return;
    }
    if (action === 'source' || action === 'wda-status' || action === 'window-size') {
      const [bundleId] = rest;
      print(await request('POST', '/mobile-action', { udid, action, bundleId }));
      return;
    }
    if (action === 'open-url' || action === 'openUrl') {
      const [url, bundleId = 'ai.aglit.mobile'] = rest;
      if (!url) {
        throw new Error('Usage: mobile-action <udid> open-url <url> [bundle-id]');
      }
      print(await request('POST', '/mobile-action', { udid, action: 'open-url', url, bundleId }));
      return;
    }
    print(await request('POST', '/mobile-action', { udid, action }));
    return;
  }
  if (command === 'tap-and-watch') {
    const [udid, x, y, outputPrefix, countRaw = '6', intervalMsRaw = '10000'] = args;
    if (!udid || !x || !y || !outputPrefix) {
      throw new Error('Usage: tap-and-watch <udid> <x> <y> <output-prefix> [count] [interval-ms]');
    }
    const count = Math.max(1, Math.min(Number.parseInt(countRaw, 10) || 6, 60));
    const intervalMs = Math.max(1000, Number.parseInt(intervalMsRaw, 10) || 10000);
    const tap = await request('POST', '/mobile-action', { udid, action: 'tap', x, y });
    const captures = [];
    for (let index = 0; index < count; index += 1) {
      const outputPath = `${outputPrefix}-${String(index + 1).padStart(2, '0')}.png`;
      const startedAt = new Date().toISOString();
      try {
        const payload = await captureScreenshot(udid, outputPath);
        captures.push({
          ok: payload.ok === true,
          outputPath,
          startedAt,
          backend: payload.backend,
          error: payload.error,
        });
      } catch (error) {
        captures.push({
          ok: false,
          outputPath,
          startedAt,
          error: error.message || String(error),
        });
      }
      if (index < count - 1) {
        await sleep(intervalMs);
      }
    }
    print({ ok: tap.ok === true && captures.some(capture => capture.ok), tap, captures });
    return;
  }

  console.error(`Unknown command: ${command}`);
  console.error(
    'Usage: host-ios-device-client.js health|status|devices|mcp-manifest|screenshot <udid> [out.png]|screenshot-series <udid> <output-prefix> [count] [interval-ms]|tap-and-watch <udid> <x> <y> <output-prefix> [count] [interval-ms]|stream <udid> [fps]|install <udid> <host-app-path>|install-local <udid> <vm-app-path>|launch <udid> [bundleId]|launch-dev-client <udid> <bundleId> <initialUrl>|mobile-action <udid> <action> [...args]'
  );
  process.exit(1);
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[host-ios-device-client] ${error.message || error}`);
    process.exit(1);
  });
}

module.exports = { request };
