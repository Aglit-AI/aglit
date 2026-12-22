#!/usr/bin/env node
const { dispatchDeviceControlEvent } = require('./host-device-control-events.cjs');

/**
 * Host-side bridge for a USB-connected iPhone.
 *
 * This script is intended to run on the physical macOS host that owns the USB
 * device. A Tart guest can then call it over the host-only network instead of
 * trying to access the iPhone through VM USB passthrough.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const { proxyHttpRequest, proxyUpgrade, trackConnections } = require('./iphone-bridge-reliability');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { URL } = require('node:url');
const {
  assertBoundedKeyedResourceCapacity,
  createDeadline,
  createKeyedOperationGate,
  isDisconnectedOutput,
  isSafeWdaRetryAction,
  isTartHostOnlyBind,
  isWdaTransportFailure,
  selectSupersededMetroProxyKeys,
} = require('./iphone-bridge-reliability');
const { AppiumIphoneBackend } = require('./appium-iphone-backend');
const { IphoneTouchSessions, touchRequest } = require('./iphone-touch-session');
const { openIphoneVideoStream } = require('./iphone-video-source');
const {
  operation: iphoneVideoOperation,
  validateHostIphoneVideoQuery,
} = require('./host-ios-bridge-contract');

const DEFAULT_PORT = 51873;
const configuredBindHost = process.env.AGLIT_HOST_IOS_BRIDGE_BIND || '127.0.0.1';
let bindHost = configuredBindHost;
const port = Number.parseInt(process.env.AGLIT_HOST_IOS_BRIDGE_PORT || `${DEFAULT_PORT}`, 10);
const token = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';
const pymobiledevice3Bin =
  process.env.PYMOBILEDEVICE3_BIN ||
  (fs.existsSync('/opt/aglit-ios-tools/venv/bin/pymobiledevice3')
    ? '/opt/aglit-ios-tools/venv/bin/pymobiledevice3'
    : null) ||
  (fs.existsSync('/opt/homebrew/bin/pymobiledevice3')
    ? '/opt/homebrew/bin/pymobiledevice3'
    : 'pymobiledevice3');
const ideviceinstallerBin =
  process.env.IDEVICEINSTALLER_BIN ||
  (fs.existsSync('/opt/homebrew/bin/ideviceinstaller')
    ? '/opt/homebrew/bin/ideviceinstaller'
    : 'ideviceinstaller');
// Physical-device WDA startup routinely exceeds the foreground tool soft
// timeout. The tool can safely defer while this bounded bridge request keeps
// the single startup alive; returning after five seconds caused callers to
// repeatedly replace a runner that was already ready in its XCTest logs.
const configuredWdaTimeoutMs = Number.parseInt(process.env.AGLIT_IOS_WDA_TIMEOUT_MS || '15000', 10);
const WDA_TIMEOUT_MS = Math.min(
  Math.max(
    Number.isFinite(configuredWdaTimeoutMs) && configuredWdaTimeoutMs > 0
      ? configuredWdaTimeoutMs
      : 15000,
    15000
  ),
  30000
);
// XCTest itself allows 60 seconds for approval after its prompt appears.
// Include native startup time so the bridge does not stop that same attempt early.
const configuredRunnerTimeout = Number.parseInt(process.env.AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS || '', 10);
const WDA_RUNNER_TIMEOUT_MS = Math.min(120_000, Math.max(75_000, configuredRunnerTimeout || 75_000));
const WDA_XCTRUNNER_BUNDLE_ID =
  process.env.AGLIT_IOS_WDA_XCTRUNNER_BUNDLE_ID || 'ai.aglit.WebDriverAgentRunner.xctrunner';
const CORE_DEVICE_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_CORE_DEVICE_TIMEOUT_MS || '6000',
  10
);
// CoreDevice HID delivery on a physical USB phone routinely completes just over
// 2.5s. Keep this bounded, but do not abort a successfully delivered Home/Lock
// press at the old deadline and force callers into ambiguous retries.
const HID_TIMEOUT_MS = Number.parseInt(process.env.AGLIT_IOS_HID_TIMEOUT_MS || '6000', 10);
const CHILD_KILL_GRACE_MS = Number.parseInt(
  process.env.AGLIT_IOS_CHILD_KILL_GRACE_MS || '1500',
  10
);
const SCREENSHOT_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_SCREENSHOT_TIMEOUT_MS || '12000',
  10
);
const INSTALL_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_INSTALL_TIMEOUT_MS || '600000',
  10
);
const FALLBACK_INSTALL_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_FALLBACK_INSTALL_TIMEOUT_MS || '180000',
  10
);
const ALLOW_NON_PRESERVING_INSTALL_FALLBACK =
  process.env.AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK === '1';
const LAUNCH_TIMEOUT_MS = Number.parseInt(process.env.AGLIT_IOS_LAUNCH_TIMEOUT_MS || '25000', 10);
const STREAM_FIRST_FRAME_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_STREAM_FIRST_FRAME_TIMEOUT_MS || '25000',
  10
);
const METRO_PROXY_STATE_PATH =
  process.env.AGLIT_IOS_METRO_PROXY_STATE_PATH ||
  path.join(
    os.homedir(),
    'Library',
    'Application Support',
    'Aglit AI',
    'host-ios-bridge',
    'metro-proxies.json'
  );
const SCREENSHOT_STREAM_CACHE_TTL_MS = Number.parseInt(
  process.env.AGLIT_IOS_SCREENSHOT_STREAM_CACHE_TTL_MS || '30000',
  10
);
const METRO_PROXY_DEFAULT_PORT = Number.parseInt(
  process.env.AGLIT_IOS_METRO_PROXY_PORT || '8081',
  10
);
const LISTEN_RETRY_MS = Number.parseInt(
  process.env.AGLIT_HOST_IOS_BRIDGE_LISTEN_RETRY_MS || '5000',
  10
);

const screenshotCacheByUdid = new Map();
const screenshotRefreshByUdid = new Map();
const wdaRunnerByUdid = new Map();
const activeMobileActionUdids = new Set();
const runDeviceOperation = createKeyedOperationGate();
const runMetroProxyOperation = createKeyedOperationGate();
const metroProxyStates = new Map();
const MAX_METRO_PROXY_LISTENERS = Math.max(
  1,
  Math.min(8, Number.parseInt(process.env.AGLIT_IOS_METRO_PROXY_MAX_LISTENERS || '4', 10) || 4)
);
let metroProxyRestoreStarted = false;
const iphoneTouch = new IphoneTouchSessions({
  python: path.isAbsolute(pymobiledevice3Bin) ? path.join(path.dirname(pymobiledevice3Bin), 'python') : 'python3',
  tunnelPort: Number.parseInt(process.env.AGLIT_IOS_TUNNELD_PORT || '49151', 10),
});

// iOS 27 accepts touch and screen capture through CoreDevice. XCTest asks for
// the iPhone passcode on every new automation session, so it is used on these
// phones only when a caller sets allowXctest or a session is already running.
async function usesCoreDeviceTouch(udid) {
  if (!hasPymobiledevice3()) return false;
  const device = (await listDevices()).devices?.find(entry => entry.udid === udid);
  return Number.parseInt(device?.productVersion, 10) >= 27;
}

async function captureWithCoreDevice(udid, maxWidth) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-iphone-'));
  const file = path.join(directory, 'screen.png');
  try {
    const capture = await run('/usr/bin/xcrun',
      ['devicectl', 'device', 'capture', 'screenshot', '--device', udid, '--destination', file], { timeoutMs: 12_000 });
    if (capture.code !== 0 || !fs.existsSync(file)) {
      return { ok: false, backend: 'coredevice', error: capture.stderr.trim() || 'CoreDevice did not return an iPhone screenshot' };
    }
    if (maxWidth) await run('/usr/bin/sips', ['--resampleWidth', String(Math.round(maxWidth)), file], { timeoutMs: 5_000 });
    return { ok: true, backend: 'coredevice', pngBase64: fs.readFileSync(file).toString('base64') };
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const appiumIphoneBackend = new AppiumIphoneBackend({
  bootstrapWda: async (udid, readStatus) => {
    const start = () => withWdaRunner(udid, () => ({ ok: true }), '', readStatus);
    // Reuse the existing developer tunnel when the phone already has its
    // image. Mounting on every cold start can disturb a working USB route.
    let result = await start();
    const launcherError = result.stderr || '';
    if (!result.ok && !result.pending && !result.runnerLogShowsStartup) {
      if (/InvalidServiceError|DeveloperDiskImage|developer image/i.test(launcherError)) {
        const image = await mountDeveloperImage(udid);
        if (image.ok) result = await start();
      } else if (/ConnectionRefusedError|ConnectionResetError|IncompleteReadError/i.test(launcherError)) {
        // Only startup is retried. No tap, swipe, or text was sent.
        // A used developer tunnel refuses new services until it is recreated.
        if (/ConnectionRefusedError/i.test(launcherError)) await renewUsbDeveloperTunnel(udid);
        else await sleep(500);
        result = await start();
      }
    }
    if (!result.ok && !result.pending) {
      console.warn('[host-ios-device-bridge] WebDriverAgent startup failed', {
        error: result.error,
        status: result.lastStatus?.error,
        launcher: result.stderr?.split('\n').map(line => line.trim()).filter(Boolean).slice(-3),
      });
    }
    return result;
  },
});

const isLoopbackBind = host => ['127.0.0.1', '::1', 'localhost'].includes(host);
if (!isLoopbackBind(bindHost) && !isTartHostOnlyBind(bindHost, os.networkInterfaces()) && !token) {
  console.error(
    '[host-ios-device-bridge] Refusing to bind outside loopback without AGLIT_HOST_IOS_BRIDGE_TOKEN.'
  );
  process.exit(1);
}

function writeCorsHeaders(res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    'content-type,authorization,x-aglit-host-ios-token'
  );
  res.setHeader('access-control-allow-private-network', 'true');
}

function sendJson(res, statusCode, payload) {
  if (res.destroyed || res.writableEnded) {
    return false;
  }
  const body = JSON.stringify(payload, null, 2);
  try {
    writeCorsHeaders(res);
    res.writeHead(statusCode, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
    return true;
  } catch (error) {
    if (error?.code !== 'ECONNRESET' && error?.code !== 'EPIPE') throw error;
    return false;
  }
}

function sendHtml(res, statusCode, body) {
  writeCorsHeaders(res);
  res.writeHead(statusCode, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function emailCodePathForRequest(requestId) {
  const normalized = String(requestId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(normalized)) {
    throw new Error('Invalid email auth request id');
  }
  return path.join(os.tmpdir(), `aglit-ios-email-code-${normalized}.txt`);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function pipeToFile(req, outputPath, maxBytes = 512 * 1024 * 1024) {
  let bytes = 0;
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const output = fs.createWriteStream(outputPath, { flags: 'wx' });
  req.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      const error = new Error('Upload too large');
      output.destroy(error);
      req.destroy(error);
    }
  });
  return pipeline(req, output).then(() => bytes);
}

function commandExists(command) {
  if (command.includes('/')) {
    return fs.existsSync(command);
  }
  const result = spawnFileSync('/usr/bin/env', ['bash', '-lc', `command -v ${command}`]);
  return result.code === 0;
}

function spawnFileSync(command, args, options = {}) {
  const result = require('node:child_process').spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  });
  return {
    code: result.status ?? 1,
    stdout: result.stdout || '',
    stderr: result.stderr || result.error?.message || '',
  };
}

function signalChildTree(child, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
    return;
  } catch {
    // Fall back to the direct child on platforms/commands without a process group.
  }
  try {
    child.kill(signal);
  } catch {
    // The process may already have exited.
  }
}

function run(command, args, options = {}) {
  return new Promise(resolve => {
    const timeoutMs = options.timeoutMs;
    const spawnOptions = { ...options };
    delete spawnOptions.timeoutMs;
    const child = spawn(command, args, {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      detached: process.platform !== 'win32',
      ...spawnOptions,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let killTimer = null;
    const settle = result => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      resolve(result);
    };
    const timeout =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            stderr += `\nTimed out after ${timeoutMs}ms`;
            signalChildTree(child, 'SIGTERM');
            killTimer = setTimeout(() => {
              signalChildTree(child, 'SIGKILL');
              settle({ code: 124, signal: 'SIGKILL', stdout, stderr });
            }, CHILD_KILL_GRACE_MS);
          }, timeoutMs)
        : null;
    child.stdout?.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('error', error => {
      settle({ code: 1, stdout, stderr: error.message });
    });
    child.on('close', (code, signal) => {
      settle({ code: timedOut ? 124 : (code ?? 0), signal, stdout, stderr });
    });
  });
}

const hasPymobiledevice3 = () => commandExists(pymobiledevice3Bin);
const hasIdeviceinstaller = () => commandExists(ideviceinstallerBin);

function hasDevicectl() {
  const result = spawnFileSync('/usr/bin/xcrun', ['--find', 'devicectl']);
  return result.code === 0 && result.stdout.trim().length > 0;
}

async function runPymobiledevice3(args, options = {}) {
  return await run(pymobiledevice3Bin, args, options);
}

async function killStaleIdeviceinstallerForDevice(udid) {
  if (!udid || !hasIdeviceinstaller()) {
    return;
  }
  await run('/usr/bin/pkill', ['-TERM', '-f', `${ideviceinstallerBin} -u ${udid} `], {
    timeoutMs: 5000,
  }).catch(() => null);
  await sleep(750);
  await run('/usr/bin/pkill', ['-KILL', '-f', `${ideviceinstallerBin} -u ${udid} `], {
    timeoutMs: 5000,
  }).catch(() => null);
}

function resultPayload(result) {
  const combinedOutput = `${result.stdout || ''}\n${result.stderr || ''}`;
  const hasToolError = /\b(ERROR|Traceback)\b|Unable to connect to Tunneld|DeviceLocked/i.test(
    combinedOutput
  );
  const ok = result.code === 0 && !hasToolError;
  const error = ok
    ? undefined
    : result.stderr?.trim() || result.stdout?.trim() || 'iPhone bridge command failed';
  return {
    ok,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(error ? { error } : {}),
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function readBundleIdentifier(appPath) {
  return await readPlistValue(path.join(appPath, 'Info.plist'), 'CFBundleIdentifier');
}

async function readPlistValue(infoPlist, key) {
  if (!fs.existsSync(infoPlist)) {
    return '';
  }
  const result = await run('/usr/libexec/PlistBuddy', ['-c', `Print ${key}`, infoPlist], {
    timeoutMs: 5000,
  });
  return result.code === 0 ? result.stdout.trim() : '';
}

async function readBundleMetadata(appPath) {
  const infoPlist = path.join(appPath, 'Info.plist');
  return {
    bundleId: await readPlistValue(infoPlist, 'CFBundleIdentifier'),
    version: await readPlistValue(infoPlist, 'CFBundleShortVersionString'),
    build: await readPlistValue(infoPlist, 'CFBundleVersion'),
  };
}

async function getInstalledAppInfo(udid, bundleId) {
  if (!bundleId) {
    return null;
  }
  if (hasIdeviceinstaller()) {
    const result = await run(
      ideviceinstallerBin,
      [
        '-u',
        udid,
        'list',
        '--xml',
        '-a',
        'CFBundleIdentifier',
        '-a',
        'CFBundleShortVersionString',
        '-a',
        'CFBundleVersion',
        '-b',
        bundleId,
      ],
      { timeoutMs: 10000 }
    );
    if (result.code === 0 && result.stdout.includes(bundleId)) {
      const readXmlStringAfterKey = key => {
        const match = result.stdout.match(
          new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`)
        );
        return match ? match[1] : '';
      };
      return {
        CFBundleIdentifier: readXmlStringAfterKey('CFBundleIdentifier') || bundleId,
        CFBundleShortVersionString: readXmlStringAfterKey('CFBundleShortVersionString'),
        CFBundleVersion: readXmlStringAfterKey('CFBundleVersion'),
      };
    }
  }
  if (!hasPymobiledevice3()) {
    return null;
  }
  const result = await runPymobiledevice3(['apps', 'list', '--udid', udid], { timeoutMs: 30000 });
  if (result.code !== 0 || !result.stdout.includes(bundleId)) {
    return null;
  }
  try {
    const apps = JSON.parse(result.stdout);
    return apps?.[bundleId] || null;
  } catch {
    return { CFBundleIdentifier: bundleId };
  }
}

function installedAppMatchesTarget(installedApp, target) {
  if (!installedApp || !target) {
    return false;
  }
  const expectedBuild = String(target.build || '').trim();
  const expectedVersion = String(target.version || '').trim();
  const actualBuild = String(
    installedApp.CFBundleVersion || installedApp.bundleVersion || ''
  ).trim();
  const actualVersion = String(
    installedApp.CFBundleShortVersionString || installedApp.bundleShortVersion || ''
  ).trim();
  return (
    (!expectedBuild || actualBuild === expectedBuild) &&
    (!expectedVersion || actualVersion === expectedVersion)
  );
}

async function packageIpaFromApp(appPath) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-ipa-'));
  const payloadDir = path.join(workDir, 'Payload');
  const ipaPath = path.join(workDir, `${path.basename(appPath, '.app') || 'App'}.ipa`);
  fs.mkdirSync(payloadDir, { recursive: true });
  const copyResult = await run('/bin/cp', ['-R', appPath, payloadDir], { timeoutMs: 60000 });
  if (copyResult.code !== 0) {
    throw new Error(copyResult.stderr?.trim() || 'Failed to stage app payload for IPA');
  }
  const zipResult = await run('/usr/bin/zip', ['-qry', ipaPath, 'Payload'], {
    cwd: workDir,
    timeoutMs: 120000,
  });
  if (zipResult.code !== 0) {
    throw new Error(zipResult.stderr?.trim() || 'Failed to create IPA package');
  }
  return ipaPath;
}

function getAdvertisableIPv4Address() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  const linkLocalCandidates = [];
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      const address = entry.address;
      if (address.startsWith('169.254.')) {
        linkLocalCandidates.push(address);
        continue;
      }
      if (address.startsWith('192.168.64.')) {
        continue;
      }
      candidates.push(address);
    }
  }
  const preferLinkLocal = process.env.AGLIT_IOS_METRO_PROXY_PREFER_LINK_LOCAL === '1';
  return (
    process.env.AGLIT_IOS_METRO_PROXY_ADVERTISE_HOST ||
    (preferLinkLocal ? linkLocalCandidates[0] : null) ||
    candidates.find(address => address.startsWith('192.168.')) ||
    candidates.find(address => address.startsWith('10.')) ||
    candidates.find(address => address.startsWith('172.')) ||
    candidates[0] ||
    linkLocalCandidates[0] ||
    '127.0.0.1'
  );
}

function formatHttpHost(address) {
  const normalized = String(address || '').trim();
  return normalized.includes(':') && !normalized.startsWith('[') ? `[${normalized}]` : normalized;
}

async function readPymobiledeviceTunnelMap() {
  return new Promise(resolve => {
    const request = http.get(
      {
        host: '127.0.0.1',
        port: Number.parseInt(process.env.AGLIT_IOS_TUNNELD_PORT || '49151', 10),
        path: '/',
        timeout: 1500,
      },
      response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          body += chunk;
        });
        response.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            resolve(null);
          }
        });
      }
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
  });
}

async function getUsbTunnelHostAddress(udid, attempts = 3) {
  const normalizedUdid = String(udid || '').trim();
  if (!normalizedUdid) return null;
  const boundedAttempts = Math.max(1, Math.min(Number(attempts) || 1, 5));
  for (let attempt = 1; attempt <= boundedAttempts; attempt += 1) {
    const tunnelMap = await readPymobiledeviceTunnelMap();
    const deviceTunnelAddress = String(
      tunnelMap?.[normalizedUdid]?.[0]?.['tunnel-address'] || ''
    ).trim();
    const tunnelPrefix = deviceTunnelAddress.split('::')[0];
    if (tunnelPrefix) {
      for (const entries of Object.values(os.networkInterfaces())) {
        for (const entry of entries || []) {
          const address = String(entry.address || '').split('%')[0];
          if (
            entry.family === 'IPv6' &&
            !entry.internal &&
            address.startsWith(`${tunnelPrefix}::`)
          ) {
            return address;
          }
        }
      }
    }
    if (attempt < boundedAttempts) await sleep(250);
  }
  return null;
}

function probeHttpOk(url, { path = '/', match = null, timeout = 3000 } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const done = value => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const request = http.get(`${url.replace(/\/$/, '')}${path}`, { timeout }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
      });
      response.on('end', () => {
        const ok = Number(response.statusCode) >= 200 && Number(response.statusCode) < 400;
        done(Boolean(ok && (match ? body.includes(match) : true)));
      });
    });
    request.on('timeout', () => {
      request.destroy();
      done(false);
    });
    request.on('error', () => done(false));
  });
}

async function validateMetroProxyFromHost(url) {
  if (await probeHttpOk(url, { path: '/status', match: 'packager-status:running' })) {
    return true;
  }
  return probeHttpOk(url, { path: '/' });
}

async function validateMetroUpstreamFromHost(targetHost, targetPort) {
  return validateMetroProxyFromHost(`http://${formatHttpHost(targetHost)}:${targetPort}`);
}
function isMetroProxyStateCompatible(state, { transport, udid }) {
  return (
    state.transport === transport && (transport !== 'usb-developer-tunnel' || state.udid === udid)
  );
}
async function closeMetroProxyState(proxyKey, state) {
  if (metroProxyStates.get(proxyKey) === state) {
    metroProxyStates.delete(proxyKey);
  }
  if (!state.server?.listening) return;
  await new Promise(resolve => {
    state.server.close(resolve);
    state.closeConnections();
  });
}

function serializableMetroProxyConfigurations() {
  return [...metroProxyStates.values()].map(state => ({
    targetHost: state.targetHost,
    targetPort: state.targetPort,
    listenPort: state.listenPort,
    udid: state.udid || undefined,
    // USB tunnel addresses may change when tunneld reconnects. Resolve them
    // again from the device identity instead of persisting a stale interface.
    listenHost: state.transport === 'usb-developer-tunnel' ? undefined : state.listenHost,
    advertisedHost: state.transport === 'usb-developer-tunnel' ? undefined : state.advertisedHost,
  }));
}

function persistMetroProxyConfigurations() {
  const directory = path.dirname(METRO_PROXY_STATE_PATH);
  const temporaryPath = `${METRO_PROXY_STATE_PATH}.${process.pid}.tmp`;
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    temporaryPath,
    `${JSON.stringify(serializableMetroProxyConfigurations(), null, 2)}\n`,
    { mode: 0o600 }
  );
  fs.renameSync(temporaryPath, METRO_PROXY_STATE_PATH);
}

async function restoreMetroProxyConfigurations() {
  if (metroProxyRestoreStarted) return;
  metroProxyRestoreStarted = true;
  let configurations = [];
  try {
    configurations = JSON.parse(fs.readFileSync(METRO_PROXY_STATE_PATH, 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('[host-ios-device-bridge] Failed to read saved proxy configuration:', error);
    }
    return;
  }
  if (!Array.isArray(configurations)) {
    console.warn('[host-ios-device-bridge] Ignoring invalid saved proxy configuration.');
    return;
  }
  for (const configuration of configurations.slice(0, MAX_METRO_PROXY_LISTENERS)) {
    try {
      await startMetroProxy(configuration);
    } catch (error) {
      console.warn(
        '[host-ios-device-bridge] Failed to restore saved proxy listener:',
        error?.message || error
      );
    }
  }
}

async function validateMetroProxyState(state) {
  if (state.transport !== 'usb-developer-tunnel') {
    return await validateMetroProxyFromHost(state.url);
  }
  const boundAddress = String(state.server?.address()?.address || '').split('%')[0];
  if (!state.server?.listening || boundAddress !== state.listenHost) return false;
  const activeTunnelHost = await getUsbTunnelHostAddress(state.udid, 1);
  if (activeTunnelHost !== state.listenHost) return false;
  return await validateMetroUpstreamFromHost(state.targetHost, state.targetPort);
}

async function startMetroProxyUnlocked(payload) {
  const targetHost = String(payload.targetHost || '').trim();
  const targetPort = Number.parseInt(String(payload.targetPort || '8081'), 10);
  const listenHost = String(
    payload.listenHost || process.env.AGLIT_IOS_METRO_PROXY_BIND || ''
  ).trim();
  const listenPort = Number.parseInt(String(payload.listenPort || METRO_PROXY_DEFAULT_PORT), 10);
  const usbTunnelRequested = Boolean(payload.udid && !listenHost);
  const usbTunnelHost = listenHost ? null : await getUsbTunnelHostAddress(payload.udid);
  if (usbTunnelRequested && !usbTunnelHost) {
    throw new Error(
      `USB developer tunnel is unavailable for ${String(payload.udid).trim()}; refusing an implicit unvalidated network fallback. Retry after tunneld is ready, or provide listenHost explicitly to request network transport.`
    );
  }
  const bindAddress = listenHost || usbTunnelHost || getAdvertisableIPv4Address();
  const transport = usbTunnelHost ? 'usb-developer-tunnel' : 'network';
  const normalizedUdid = String(payload.udid || '').trim();
  const advertisedHost = String(
    payload.advertisedHost ||
      (bindAddress && bindAddress !== '0.0.0.0' && bindAddress !== '::'
        ? bindAddress
        : getAdvertisableIPv4Address())
  ).trim();

  if (!targetHost) {
    throw new Error('Missing targetHost');
  }
  if (!Number.isFinite(targetPort) || targetPort <= 0) {
    throw new Error('Invalid targetPort');
  }
  if (!Number.isFinite(listenPort) || listenPort <= 0) {
    throw new Error('Invalid listenPort');
  }

  const proxyKey = `${bindAddress}:${listenPort}`;
  let existingState = metroProxyStates.get(proxyKey);
  if (
    existingState &&
    !isMetroProxyStateCompatible(existingState, { transport, udid: normalizedUdid })
  ) {
    await closeMetroProxyState(proxyKey, existingState);
    existingState = null;
  }
  if (existingState) {
    const retargeted =
      existingState.targetHost !== targetHost || existingState.targetPort !== targetPort;
    const url = `http://${formatHttpHost(advertisedHost)}:${listenPort}`;
    existingState.targetHost = targetHost;
    existingState.targetPort = targetPort;
    existingState.advertisedHost = advertisedHost;
    existingState.url = url;
    // Existing HMR sockets belong to the old upstream. Let clients reconnect.
    if (retargeted) existingState.closeConnections();
    persistMetroProxyConfigurations();
    return {
      ok: true,
      reused: true,
      retargeted,
      url,
      targetHost: existingState.targetHost,
      targetPort: existingState.targetPort,
      listenHost: existingState.listenHost,
      listenPort: existingState.listenPort,
      advertisedHost: existingState.advertisedHost,
      startedAt: existingState.startedAt,
      activeProxyCount: metroProxyStates.size,
      maxProxyCount: MAX_METRO_PROXY_LISTENERS,
      validated: await validateMetroProxyState(existingState),
      transport,
    };
  }

  for (const supersededKey of selectSupersededMetroProxyKeys(metroProxyStates, {
    proxyKey,
    transport,
    udid: normalizedUdid,
    listenPort,
    listenHost: bindAddress,
  })) {
    await closeMetroProxyState(supersededKey, metroProxyStates.get(supersededKey));
  }

  assertBoundedKeyedResourceCapacity(
    metroProxyStates,
    proxyKey,
    MAX_METRO_PROXY_LISTENERS,
    'Metro proxy listener'
  );

  const state = {
    server: null,
    targetHost,
    targetPort,
    listenHost: bindAddress,
    listenPort,
    advertisedHost,
    transport,
    udid: normalizedUdid,
    url: `http://${formatHttpHost(advertisedHost)}:${listenPort}`,
    startedAt: new Date().toISOString(),
  };
  const proxyServer = http.createServer((req, res) =>
    proxyHttpRequest(req, res, state.targetHost, state.targetPort)
  );
  state.closeConnections = trackConnections(proxyServer);
  proxyServer.on('upgrade', (req, socket, head) =>
    proxyUpgrade(req, socket, head, state.targetHost, state.targetPort)
  );
  proxyServer.on('connection', socket => {
    socket.on('error', () => {
      if (!socket.destroyed) socket.destroy();
    });
  });
  proxyServer.on('clientError', (_error, socket) => {
    if (!socket.destroyed) socket.destroy();
  });

  await new Promise((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(listenPort, bindAddress, () => {
      proxyServer.off('error', reject);
      resolve();
    });
  });

  const url = state.url;
  state.server = proxyServer;
  metroProxyStates.set(proxyKey, state);
  proxyServer.once('close', () => {
    if (metroProxyStates.get(proxyKey) === state) metroProxyStates.delete(proxyKey);
  });
  console.log(
    `[host-ios-device-bridge] Metro proxy listening on ${url} -> http://${targetHost}:${targetPort}`
  );
  persistMetroProxyConfigurations();
  return {
    ok: true,
    url,
    targetHost,
    targetPort,
    listenHost: bindAddress,
    listenPort,
    advertisedHost,
    activeProxyCount: metroProxyStates.size,
    maxProxyCount: MAX_METRO_PROXY_LISTENERS,
    validated: await validateMetroProxyState(state),
    transport,
  };
}

async function startMetroProxy(payload) {
  return await runMetroProxyOperation('metro-proxy', () => startMetroProxyUnlocked(payload));
}

function listMetroProxies() {
  return {
    ok: true,
    activeProxyCount: metroProxyStates.size,
    maxProxyCount: MAX_METRO_PROXY_LISTENERS,
    proxies: [...metroProxyStates.values()].map(state => ({
      listenHost: state.listenHost,
      listenPort: state.listenPort,
      advertisedHost: state.advertisedHost,
      targetHost: state.targetHost,
      targetPort: state.targetPort,
      transport: state.transport,
      udid: state.udid || undefined,
      url: state.url,
      startedAt: state.startedAt,
    })),
  };
}

async function stopMetroProxy(payload) {
  return await runMetroProxyOperation('metro-proxy', async () => {
    if (payload?.all === true) {
      const stopped = [...metroProxyStates.keys()];
      for (const key of stopped) {
        await closeMetroProxyState(key, metroProxyStates.get(key));
      }
      persistMetroProxyConfigurations();
      return {
        ok: true,
        stopped: true,
        stoppedKeys: stopped,
        activeProxyCount: metroProxyStates.size,
        maxProxyCount: MAX_METRO_PROXY_LISTENERS,
      };
    }
    const listenHost = String(payload?.listenHost || '').trim();
    const listenPort = Number.parseInt(String(payload?.listenPort || ''), 10);
    if (!listenHost || !Number.isFinite(listenPort) || listenPort <= 0) {
      throw new Error('stopMetroProxy requires listenHost and listenPort, or all=true');
    }
    const proxyKey = `${listenHost}:${listenPort}`;
    const state = metroProxyStates.get(proxyKey);
    if (!state) {
      return {
        ok: false,
        error: `No Metro proxy listener for ${proxyKey}`,
        activeProxyCount: metroProxyStates.size,
        maxProxyCount: MAX_METRO_PROXY_LISTENERS,
        ...listMetroProxies(),
      };
    }
    await closeMetroProxyState(proxyKey, state);
    persistMetroProxyConfigurations();
    return {
      ok: true,
      stopped: true,
      proxyKey,
      activeProxyCount: metroProxyStates.size,
      maxProxyCount: MAX_METRO_PROXY_LISTENERS,
    };
  });
}

function loadScreenshotCache(udid) {
  // Live video is ephemeral. After a restart, acquire a fresh device frame.
  // Session proof persistence belongs to the caller, not the capture loop.
  return screenshotCacheByUdid.get(udid) ?? null;
}

function getScreenshotCacheAgeMs(cacheEntry) {
  const at = Number(cacheEntry?.at);
  return Number.isFinite(at) ? Date.now() - at : Number.POSITIVE_INFINITY;
}

function isFreshScreenshotCache(cacheEntry) {
  return (
    cacheEntry?.pngBase64 &&
    getScreenshotCacheAgeMs(cacheEntry) >= 0 &&
    getScreenshotCacheAgeMs(cacheEntry) < SCREENSHOT_STREAM_CACHE_TTL_MS
  );
}

async function withTimeout(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function refreshScreenshotCache(udid) {
  const existing = screenshotRefreshByUdid.get(udid);
  if (existing) {
    return existing;
  }
  const refresh = screenshot({ udid }, 640)
    .catch(() => null)
    .finally(() => {
      if (screenshotRefreshByUdid.get(udid) === refresh) {
        screenshotRefreshByUdid.delete(udid);
      }
    });
  screenshotRefreshByUdid.set(udid, refresh);
  return refresh;
}

function usageForPrintableKey(character) {
  const key = String(character);
  if (/^[a-z]$/i.test(key)) {
    return (key.toLowerCase().charCodeAt(0) - 'a'.charCodeAt(0) + 0x04).toString(16);
  }
  if (/^[1-9]$/.test(key)) {
    return (Number.parseInt(key, 10) - 1 + 0x1e).toString(16);
  }
  if (key === '0') return '0x27';
  if (key === '\n' || key === '\r') return '0x28';
  if (key === ' ') return '0x2c';
  throw new Error(`Unsupported HID key for passcode entry: ${JSON.stringify(key)}`);
}

async function getDisplayInfo(udid) {
  const result = await runPymobiledevice3(
    ['developer', 'core-device', 'get-display-info', '--tunnel', udid],
    { timeoutMs: CORE_DEVICE_TIMEOUT_MS }
  );
  let info = null;
  try {
    info = JSON.parse(result.stdout);
  } catch {
    // Keep the raw output in the returned payload below.
  }
  return { ...resultPayload(result), info };
}

// CoreDevice panel dimensions/scale are hardware properties, not the current
// app orientation. Reuse them for input; diagnostics above still read fresh.
// Never retain failures or start a Python subprocess for every pointer packet.
const inputDisplayInfoByUdid = new Map();
async function getInputDisplayInfo(udid) {
  const now = Date.now();
  for (const [key, entry] of inputDisplayInfoByUdid) {
    if (now - entry.at >= 300_000) inputDisplayInfoByUdid.delete(key);
  }
  const existing = inputDisplayInfoByUdid.get(udid);
  if (existing) return existing.promise;
  if (inputDisplayInfoByUdid.size >= 32) {
    inputDisplayInfoByUdid.delete(inputDisplayInfoByUdid.keys().next().value);
  }
  const entry = { at: now, promise: null };
  entry.promise = getDisplayInfo(udid).then(
    async result => {
      const displays = result.info?.displays;
      const primary = displays?.find(display => display.primary) || displays?.[0];
      const size = primary?.nativeSize || primary?.currentMode?.size;
      if (
        !result.ok ||
        !size?.every(value => Number.isFinite(value) && value > 0) ||
        size.length !== 2 ||
        !(Number(primary.pointScale) > 0)
      ) {
        // CoreDevice can be unavailable while the persistent Appium bridge is
        // healthy. Use its measured point dimensions instead of guessing a scale.
        try {
          const window = await appiumIphoneBackend.getWindowSize(udid);
          return {
            ok: true,
            info: {
              displays: [
                { primary: true, nativeSize: [window.width, window.height], pointScale: 1 },
              ],
            },
          };
        } catch {
          if (inputDisplayInfoByUdid.get(udid) === entry) inputDisplayInfoByUdid.delete(udid);
        }
      }
      return result;
    },
    error => {
      if (inputDisplayInfoByUdid.get(udid) === entry) inputDisplayInfoByUdid.delete(udid);
      throw error;
    }
  );
  inputDisplayInfoByUdid.set(udid, entry);
  return entry.promise;
}

async function pressHidButton(udid, button) {
  if (await usesCoreDeviceTouch(udid)) {
    const result = await iphoneTouch.send(udid, () => ({ action: 'button', button }), Math.max(HID_TIMEOUT_MS, 12_000));
    return { ...result, stdout: '', stderr: result.error || '' };
  }
  return resultPayload(
    await runPymobiledevice3(
      ['developer', 'core-device', 'hid', 'button', button, '--tunnel', udid],
      { timeoutMs: HID_TIMEOUT_MS }
    )
  );
}

function timedOutAfterSending(result) {
  return !result.ok && /Timed out after \d+ms/i.test(result.stderr || '');
}

function tolerateSentTimeout(result, action) {
  if (!timedOutAfterSending(result)) {
    return result;
  }
  return {
    ...result,
    ok: true,
    warning: `${action} command timed out after sending; iOS often applies CoreDevice HID events while the CLI remains attached.`,
  };
}

async function pressHidButtonBestEffort(udid, button) {
  return tolerateSentTimeout(await pressHidButton(udid, button), `hid ${button}`);
}

function toHidNormalizedPoint(x, y, width, height) {
  const w = Math.max(1, Number(width) - 1);
  const h = Math.max(1, Number(height) - 1);
  return {
    x: Math.max(0, Math.min(65535, Math.round((Number(x) / w) * 65535))),
    y: Math.max(0, Math.min(65535, Math.round((Number(y) / h) * 65535))),
  };
}

async function resolveHidPoint(udid, x, y, spaceWidth, spaceHeight, display) {
  let width = Number(spaceWidth);
  let height = Number(spaceHeight);
  if (!(width > 0 && height > 0)) {
    const info = display || (await getInputDisplayInfo(udid));
    const native = info?.info?.displays?.find(entry => entry.primary)?.nativeSize;
    width = Number(native?.[0]);
    height = Number(native?.[1]);
  }
  if (!(width > 0 && height > 0)) {
    throw new Error('iPhone HID tap needs a known screen size');
  }
  return toHidNormalizedPoint(x, y, width, height);
}

async function hidTapBestEffort(udid, x, y, spaceWidth, spaceHeight, display) {
  const point = await resolveHidPoint(udid, x, y, spaceWidth, spaceHeight, display);
  return tolerateSentTimeout(
    resultPayload(
      await runPymobiledevice3(
        [
          'developer',
          'core-device',
          'universal-hid-service',
          'tap',
          String(point.x),
          String(point.y),
          '--tunnel',
          udid,
        ],
        { timeoutMs: HID_TIMEOUT_MS }
      )
    ),
    'hid tap'
  );
}

async function hidDragBestEffort(
  udid,
  startX,
  startY,
  endX,
  endY,
  spaceWidth,
  spaceHeight,
  display
) {
  const start = await resolveHidPoint(udid, startX, startY, spaceWidth, spaceHeight, display);
  const end = await resolveHidPoint(udid, endX, endY, spaceWidth, spaceHeight, display);
  return tolerateSentTimeout(
    resultPayload(
      await runPymobiledevice3(
        [
          'developer',
          'core-device',
          'universal-hid-service',
          'drag',
          String(start.x),
          String(start.y),
          String(end.x),
          String(end.y),
          '--duration',
          '0.2',
          '--tunnel',
          udid,
        ],
        { timeoutMs: Math.max(HID_TIMEOUT_MS, 8_000) }
      )
    ),
    'hid drag'
  );
}

async function pressRawHidButton(udid, usagePage, usageCode, state = null) {
  const args = ['developer', 'core-device', 'hid', 'raw-button', usagePage, usageCode];
  if (state) {
    args.push(state);
  }
  args.push('--tunnel', udid);
  return resultPayload(await runPymobiledevice3(args, { timeoutMs: HID_TIMEOUT_MS }));
}

async function holdRawHidButton(udid, usagePage, usageCode, holdMs) {
  const down = await pressRawHidButton(udid, usagePage, usageCode, 'down');
  await sleep(holdMs);
  const up = await pressRawHidButton(udid, usagePage, usageCode, 'up');
  return {
    ok: down.ok && up.ok,
    down,
    up,
    holdMs,
  };
}

async function pressRawHidKey(udid, usageCode) {
  return await pressRawHidButton(udid, '0x07', usageCode);
}

async function wakeDevice(udid) {
  if (await usesCoreDeviceTouch(udid)) {
    const state = await iphoneTouch.send(udid, () => ({ action: 'backlight' }), 12_000);
    // The side button also locks an awake phone, so never press it on a guess.
    if (!state.backlightState) return { ok: false, error: state.error || 'Could not tell whether the iPhone screen is on' };
    if (!/off/i.test(state.backlightState)) return { ok: true, alreadyAwake: true, backlightState: state.backlightState };
    const pressed = await pressHidButton(udid, 'lock');
    return { ok: pressed.ok, alreadyAwake: false, pressed };
  }
  const before = await getDisplayInfo(udid);
  const backlightState = before.info?.backlightState || null;
  if (backlightState && !/off/i.test(backlightState)) {
    return { ok: true, alreadyAwake: true, backlightState, before };
  }
  const pressed = await pressHidButtonBestEffort(udid, 'lock');
  await sleep(750);
  const after = await getDisplayInfo(udid);
  return {
    ok: pressed.ok && (after.ok || timedOutAfterSending(after)),
    alreadyAwake: false,
    before,
    pressed,
    after,
    backlightState: after.info?.backlightState || null,
  };
}

async function runWdaCliAction(udid, args, timeoutMs = 45000) {
  const result = await runPymobiledevice3(
    [
      'developer',
      'wda',
      ...args,
      '--xctrunner',
      WDA_XCTRUNNER_BUNDLE_ID,
      '--udid',
      udid,
      '--timeout',
      String(Math.ceil(timeoutMs / 1000)),
    ],
    { timeoutMs: timeoutMs + 5000 }
  );
  return resultPayload(result);
}

async function unlockPasscodeWithWdaCli(udid, passcode) {
  const swipe = await runWdaCliAction(
    udid,
    ['swipe', '196', '830', '196', '80', '--duration', '1.0'],
    WDA_TIMEOUT_MS
  );
  if (!swipe.ok) {
    return {
      ok: false,
      backend: 'pymobiledevice3-wda-cli',
      step: 'swipe',
      swipe,
      error:
        swipe.stderr?.trim() || swipe.stdout?.trim() || 'WDA swipe did not reveal passcode entry',
    };
  }

  await sleep(500);
  const type = await runWdaCliAction(udid, ['type', String(passcode || '')], WDA_TIMEOUT_MS);
  if (!type.ok) {
    return {
      ok: false,
      backend: 'pymobiledevice3-wda-cli',
      step: 'type',
      swipe,
      type,
      error: type.stderr?.trim() || type.stdout?.trim() || 'WDA type did not enter passcode',
    };
  }

  return {
    ok: true,
    backend: 'pymobiledevice3-wda-cli',
    swipe,
    type,
  };
}

async function unlockWithoutPasscode(udid, bundleId) {
  const steps = [{ name: 'wake', result: await wakeDevice(udid) }];
  await sleep(350);

  // Use the retained native Appium driver; parallel WDA sessions invalidate it.
  const unlock = await appiumIphoneBackend.execute(udid, {
    action: 'unlock', timeoutMs: WDA_TIMEOUT_MS,
  }).catch(error => ({ ok: false, error: error?.message || String(error) }));
  steps.push({ name: 'unlock-no-passcode', result: unlock });
  await sleep(1000);

  const afterSource = await appiumIphoneBackend.execute(udid, { action: 'source', bundleId, timeoutMs: WDA_TIMEOUT_MS }).catch(
    error => ({
      ok: false,
      error: error?.message || String(error),
    })
  );
  steps.push({ name: 'source-after-swipe', result: afterSource });
  const stillLocked = afterSource?.ok === true && sourceLooksLocked(afterSource.source);
  const verified = afterSource?.ok === true && !stillLocked;
  return {
    ok: unlock.ok === true && verified,
    verified,
    passcodeRequired: stillLocked,
    method: 'appium-unlock',
    steps: compactUnlockDiagnostic(steps),
    ...(!verified
      ? {
          error: stillLocked
            ? 'The iPhone remained on a passcode screen after native unlock.'
            : 'The iPhone native unlock could not be verified.',
        }
      : {}),
  };
}

function sourceLooksLocked(source) {
  return /Swipe up to unlock|Enter Passcode|passcode|Lock Screen/i.test(
    JSON.stringify(source || '')
  );
}

function compactUnlockDiagnostic(value, depth = 0) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > 1200
      ? `${value.slice(0, 1200)}… [truncated ${value.length - 1200} chars]`
      : value;
  }
  if (depth >= 4) {
    return '[nested diagnostic omitted]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map(item => compactUnlockDiagnostic(item, depth + 1));
  }
  if (typeof value !== 'object') {
    return String(value);
  }

  const compact = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (key === 'pngBase64' || key === 'info') continue;
    if (key === 'source') {
      compact.sourceSummary = {
        present: nestedValue !== null && nestedValue !== undefined,
        looksLocked: sourceLooksLocked(nestedValue),
      };
      continue;
    }
    compact[key] = compactUnlockDiagnostic(nestedValue, depth + 1);
  }
  return compact;
}

async function unlockWithPasscode(udid, passcode, bundleId) {
  const effectivePasscode = passcode || process.env.AGLIT_IOS_DEVICE_PASSCODE || '';
  const noPasscodeUnlock = await unlockWithoutPasscode(udid, bundleId);
  if (noPasscodeUnlock.ok) {
    return noPasscodeUnlock;
  }
  if (!effectivePasscode) {
    return {
      ok: false,
      verified: noPasscodeUnlock.verified,
      passcodeRequired: noPasscodeUnlock.passcodeRequired,
      noPasscodeUnlock,
      error: noPasscodeUnlock.passcodeRequired
        ? 'The iPhone requires a passcode. Supply one or configure AGLIT_IOS_DEVICE_PASSCODE.'
        : noPasscodeUnlock.error,
      note: 'The bridge tries a verified swipe-up unlock first. Passcodes should come from the credential tool or host environment only when iOS presents a passcode screen.',
    };
  }
  passcode = effectivePasscode;
  if (!/^[0-9A-Za-z ]+$/.test(passcode)) {
    return {
      ok: false,
      error: 'Passcode fallback only supports printable alphanumeric HID keys.',
    };
  }

  const steps = [];
  steps.push({ name: 'wake', result: await wakeDevice(udid) });
  await sleep(500);

  steps.push({
    name: 'reveal-passcode-hid-enter',
    result: await pressRawHidKey(udid, usageForPrintableKey('\n')),
  });
  await sleep(350);

  steps.push({
    name: 'reveal-passcode-hid-space',
    result: await pressRawHidKey(udid, usageForPrintableKey(' ')),
  });
  await sleep(350);

  steps.push({
    name: 'reveal-passcode-hid-home',
    result: await pressHidButtonBestEffort(udid, 'home'),
  });
  await sleep(500);

  steps.push({
    name: 'unlock-passcode-hid',
    result: await enterPasscodeWithHidKeyboard(udid, passcode),
  });
  await sleep(900);

  const hidUnlock = steps.find(step => step.name === 'unlock-passcode-hid')?.result;
  let hidStillLocked = false;
  if (hidUnlock?.ok) {
    const hidVerifySource = await runWdaPythonAction(udid, { action: 'source' }, passcode).catch(
      error => ({
        ok: false,
        error: error?.message || String(error),
      })
    );
    steps.push({ name: 'verify-after-hid-source', result: hidVerifySource });
    hidStillLocked = hidVerifySource?.ok === true && sourceLooksLocked(hidVerifySource.source);
  }

  if (!hidUnlock?.ok || hidStillLocked) {
    steps.push({
      name: 'unlock-passcode-wda',
      result: await unlockPasscodeWithWdaCli(udid, passcode),
    });
    await sleep(1500);
  }

  const display = await getDisplayInfo(udid);
  const postUnlockProbe = await screenshot({ udid });
  const postUnlockSourceProbe = await runWdaPythonAction(
    udid,
    { action: 'source' },
    passcode
  ).catch(error => ({
    ok: false,
    error: error?.message || String(error),
  }));
  delete postUnlockProbe.pngBase64;
  const stillOnLockScreen =
    postUnlockSourceProbe?.ok === true && sourceLooksLocked(postUnlockSourceProbe.source);
  const toleratedTimeouts = steps
    .flatMap(step => {
      const result = step.result;
      if (!result) return [];
      if (result.stderr?.includes('Timed out after')) {
        return [step.name];
      }
      const nestedTimeouts = [];
      for (const [key, value] of Object.entries(result)) {
        if (value && typeof value === 'object' && value.stderr?.includes('Timed out after')) {
          nestedTimeouts.push(`${step.name}.${key}`);
        }
      }
      return nestedTimeouts;
    })
    .filter(Boolean);
  const hardFailures = steps.filter(step => {
    if (step.result.ok) return false;
    if (step.name === 'wake') {
      return false;
    }
    return true;
  });
  const displayTimedOut = display.stderr?.includes('Timed out after') ?? false;
  const attemptedUnlockSucceeded = steps.some(
    step =>
      (step.name === 'unlock-passcode-hid' || step.name === 'unlock-passcode-wda') &&
      step.result?.ok === true
  );
  return {
    ok:
      attemptedUnlockSucceeded &&
      hardFailures.length === 0 &&
      postUnlockProbe.ok === true &&
      !stillOnLockScreen,
    steps: compactUnlockDiagnostic(steps),
    display: compactUnlockDiagnostic(display),
    postUnlockProbe: compactUnlockDiagnostic(postUnlockProbe),
    postUnlockSourceProbe: compactUnlockDiagnostic(postUnlockSourceProbe),
    verification: stillOnLockScreen
      ? 'post-unlock-source-still-locked'
      : postUnlockSourceProbe?.ok
        ? 'post-unlock-source'
        : postUnlockProbe.ok
          ? 'post-unlock-screenshot-only'
          : display.ok
            ? 'display-info-locked-or-unverified'
            : 'sent-unverified-display-timeout',
    ...(postUnlockProbe.ok && !stillOnLockScreen
      ? {}
      : {
          error:
            (stillOnLockScreen
              ? 'Passcode commands were sent, but the device still reports the lock screen.'
              : null) ||
            postUnlockProbe.error ||
            'Passcode HID commands were sent but post-unlock screenshot verification failed.',
        }),
    warnings:
      toleratedTimeouts.length > 0 || displayTimedOut
        ? [
            `CoreDevice timed out after sending ${toleratedTimeouts.length} HID event(s)${
              displayTimedOut ? ' and while reading display-info' : ''
            }. This is tolerated because iOS often applies the event while leaving the CLI attached.`,
          ]
        : [],
    passcodeLength: passcode.length,
    note: 'Passcode unlock first tries CoreDevice raw-button HID for hosts where it is authorized, then falls back to WebDriverAgent.',
  };
}

async function typeWithHidKeyboard(udid, text) {
  const steps = [];
  for (const character of String(text || '')) {
    const usageCode = usageForPrintableKey(character);
    const result = await pressRawHidKey(udid, usageCode);
    steps.push({
      name: `key-${character === ' ' ? 'space' : character === '\n' ? 'enter' : character}`,
      result,
    });
    if (!result.ok) {
      return {
        ok: false,
        error: result.stderr?.trim() || result.stdout?.trim() || 'Failed to send HID key',
        steps,
      };
    }
    await sleep(80);
  }
  return {
    ok: true,
    backend: 'core-device-hid-keyboard',
    characterCount: String(text || '').length,
    steps,
  };
}

async function enterPasscodeWithHidKeyboard(udid, passcode) {
  const steps = [];
  for (const character of String(passcode || '')) {
    const result = await pressRawHidKey(udid, usageForPrintableKey(character));
    steps.push({ name: `key-${character}`, result });
    await sleep(120);
  }
  if (String(passcode || '').length > 0) {
    const submit = await pressRawHidKey(udid, usageForPrintableKey('\n'));
    steps.push({ name: 'key-enter', result: submit });
  }
  const hardFailures = steps.filter(step => {
    if (step.result.ok) return false;
    return !JSON.stringify(step.result).includes('Timed out after');
  });
  return {
    ok: hardFailures.length === 0,
    steps,
    warnings:
      hardFailures.length === 0 &&
      steps.some(step => JSON.stringify(step.result).includes('Timed out after'))
        ? [
            'Some CoreDevice HID key commands timed out after sending; this is tolerated for passcode prompts.',
          ]
        : [],
  };
}

function pythonBin() {
  const candidate = path.join(path.dirname(pymobiledevice3Bin), 'python');
  return fs.existsSync(candidate) ? candidate : '/usr/bin/python3';
}

function exactUsbDeveloperTunnel(tunnels, udid) {
  const entries = tunnels?.[udid];
  const usb = Array.isArray(entries)
    ? entries.filter(entry => entry.interface === `usbmux-${udid}-USB` || entry.interface === `usbmux-${udid}`)
    : [];
  const entry = usb[0];
  if (usb.length !== 1 || net.isIP(entry['tunnel-address']) !== 6 ||
      !Number.isInteger(entry['tunnel-port']) || entry['tunnel-port'] < 1 || entry['tunnel-port'] > 65535) {
    return null;
  }
  return entry;
}

async function renewUsbDeveloperTunnel(udid) {
  const base = `http://127.0.0.1:${Number.parseInt(process.env.AGLIT_IOS_TUNNELD_PORT || '49151', 10)}`;
  const query = `udid=${encodeURIComponent(udid)}`;
  try {
    await fetch(`${base}/cancel?${query}`, { signal: AbortSignal.timeout(5_000) });
    await sleep(1_000);
    await fetch(`${base}/start-tunnel?${query}&connection_type=usbmux`, { signal: AbortSignal.timeout(12_000) });
  } catch (error) {
    console.warn('[host-ios-device-bridge] Could not renew the iPhone USB tunnel', { udid, error: error.message });
  }
}

async function getWdaRsdArguments(udid) {
  const endpoint = exactUsbDeveloperTunnel(await readPymobiledeviceTunnelMap(), udid);
  return endpoint ? ['--rsd', endpoint['tunnel-address'], String(endpoint['tunnel-port'])] : null;
}

async function readWdaRunnerStatus(udid, readStatus) {
  if (readStatus) {
    try {
      const parsed = await readStatus();
      return parsed ? { ok: true, parsed } : { ok: false, error: 'WDA USB proxy returned no status' };
    } catch (error) {
      return { ok: false, error: error?.cause?.message || error?.message || String(error) };
    }
  }
  const rsdArguments = await getWdaRsdArguments(udid);
  const rawStatus = rsdArguments ? await runPymobiledevice3(['developer', 'wda', 'status', ...rsdArguments], {
    timeoutMs: Math.min(6000, WDA_TIMEOUT_MS),
  }) : { code: 1, stdout: '', stderr: 'Exact USB developer tunnel is unavailable' };
  const status = resultPayload(rawStatus);
  try {
    return { ...status, parsed: JSON.parse(rawStatus.stdout) };
  } catch {
    return status;
  }
}

function readWdaLogTail(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const bytes = Buffer.alloc(Math.min(size, 16_000));
    const read = fs.readSync(fd, bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString('utf8', 0, read);
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

async function waitForWda(udid, state, passcode, getRunnerLogText, readStatus) {
  let passcodeAttempt = null;
  let lastStatus = null;
  const runnerLogShowsStartup = () => {
    const logText = String(getRunnerLogText() || '').slice(-16000);
    return /testRunnerReadyWithCapabilities|didBeginExecutingTestPlan|testCaseDidStart|Start Test|Set Up|getting screen bounds/i.test(
      logText
    );
  };
  while (!state.stopping && Date.now() - state.startedAt < WDA_RUNNER_TIMEOUT_MS) {
    const runnerLog = String(getRunnerLogText() || '').slice(-16000);
    if (runnerLog.includes('Failed to initialize for UI testing:') &&
        runnerLog.includes('Timed out while enabling automation mode.')) {
      return { ok: false, error: 'iPhone UI Automation was not authorized. Complete the XCTest prompt on the phone if shown, then reconnect.',
        runnerLogShowsStartup: runnerLogShowsStartup(), passcodeAttempt };
    }
    const status = await readWdaRunnerStatus(udid, readStatus);
    if (state.stopping) break;
    const value = status.parsed?.value || status.parsed;
    if (status.ok && value?.ready === true) {
      return { ok: true, status, passcodeAttempt };
    }
    lastStatus = status;
    if (state.launchFailed || state.child.exitCode !== null || state.child.signalCode !== null) {
      return {
        ok: false,
        error: 'WebDriverAgent launcher exited before control became ready',
        lastStatus,
        runnerLogShowsStartup: runnerLogShowsStartup(),
        passcodeAttempt,
      };
    }
    if (!passcodeAttempt && Date.now() - state.startedAt > 2500 && passcode) {
      passcodeAttempt = await enterPasscodeWithHidKeyboard(udid, passcode);
    }
    await sleep(300);
  }
  return {
    ok: false,
    error: state.stopping
      ? 'WebDriverAgent startup was stopped'
      : 'WebDriverAgent did not become reachable before timeout',
    lastStatus,
    runnerLogShowsStartup: runnerLogShowsStartup(),
    passcodeAttempt,
  };
}

async function stopWdaRunner(udid, expectedState) {
  const state = wdaRunnerByUdid.get(udid);
  if (!state || (expectedState && state !== expectedState)) return;
  wdaRunnerByUdid.delete(udid);
  state.stopping = true;
  if (state.launchFailed) return;
  signalChildTree(state.child, 'SIGTERM');
  const waitForExit = timeoutMs =>
    new Promise(resolve => {
      if (state.child.exitCode !== null || state.child.signalCode !== null) {
        resolve(true);
        return;
      }
      let settled = false;
      const finish = exited => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        state.child.off('exit', onExit);
        resolve(exited);
      };
      const onExit = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      state.child.once('exit', onExit);
    });
  if (await waitForExit(CHILD_KILL_GRACE_MS)) return;
  signalChildTree(state.child, 'SIGKILL');
  await waitForExit(1000);
}

async function startWdaRunner(udid, passcode, readStatus) {
  const rsdArguments = await getWdaRsdArguments(udid);
  if (!rsdArguments) throw Error('Exact USB developer tunnel is unavailable for WebDriverAgent');
  const outputLog = path.join(
    os.tmpdir(),
    `aglit-wda-${Date.now()}-${Math.random().toString(36).slice(2)}.log`
  );
  const child = spawn(
    pymobiledevice3Bin,
    [
      'developer',
      'dvt',
      'xcuitest',
      WDA_XCTRUNNER_BUNDLE_ID,
      ...rsdArguments,
      '--env',
      'USE_PORT=8100',
      '--output-log',
      outputLog,
      // xcuitest --timeout limits the entire runner lifetime, not startup.
      // Bound startup in waitForWda and keep the runner for subsequent controls.
    ],
    {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  const state = {
    child,
    outputLog,
    stdout: '',
    stderr: '',
    startedAt: Date.now(),
    readyPromise: null,
    stopping: false,
    launchFailed: false,
    sessionId: null,
    sessionTarget: null,
  };
  const appendBounded = (current, chunk) => `${current}${chunk.toString()}`.slice(-65536);
  child.stdout?.on('data', chunk => {
    state.stdout = appendBounded(state.stdout, chunk);
  });
  child.stderr?.on('data', chunk => {
    state.stderr = appendBounded(state.stderr, chunk);
  });
  child.once('error', error => {
    state.launchFailed = true;
    state.stderr = appendBounded(state.stderr, error.code || error.name);
  });
  child.once('exit', () => {
    // The host-side xcuitest launcher can exit after WDA is established while
    // the on-device WDA session remains valid. Keep that negotiated session as
    // a lightweight reusable state; the next action will invalidate/restart it
    // only if WDA says the session no longer exists.
    if (wdaRunnerByUdid.get(udid) === state && !state.sessionId) {
      wdaRunnerByUdid.delete(udid);
    }
  });
  state.readyPromise = waitForWda(udid, state, passcode, () =>
    [
      state.stdout,
      state.stderr,
      readWdaLogTail(outputLog),
    ].join('\n'), readStatus
  );
  wdaRunnerByUdid.set(udid, state);
  return state;
}

async function withWdaRunner(udid, fn, passcode, readStatus) {
  let state = wdaRunnerByUdid.get(udid);
  const reused = Boolean(
    state && !state.stopping &&
    ((state.child.exitCode === null && state.child.signalCode === null && !state.child.killed) ||
      (state.sessionId && state.sessionTarget))
  );
  if (!reused) {
    if (state) await stopWdaRunner(udid, state);
    state = await startWdaRunner(udid, passcode, readStatus);
  }
  const ready = await Promise.race([
    state.readyPromise,
    sleep(WDA_TIMEOUT_MS).then(() => ({
      ok: false,
      pending: true,
      retryable: true,
      error: `WebDriverAgent startup is still in progress after ${WDA_TIMEOUT_MS}ms; retry shortly`,
    })),
  ]);
  if (!ready.ok) {
    if (!ready.pending) await stopWdaRunner(udid, state);
    return { ...ready, stdout: state.stdout, stderr: state.stderr, outputLog: state.outputLog };
  }
  const result = await fn(state);
  return {
    ...result,
    wdaRunner: {
      ok: true,
      reused,
      outputLog: state.outputLog,
      runnerAgeMs: Date.now() - state.startedAt,
      passcodeAttempt: ready.passcodeAttempt,
    },
  };
}

async function toWdaPointCoordinates(
  udid,
  x,
  y,
  coordinateSpaceWidth,
  coordinateSpaceHeight,
  displaySnapshot
) {
  const numericX = Number.parseFloat(String(x));
  const numericY = Number.parseFloat(String(y));
  if (!Number.isFinite(numericX) || !Number.isFinite(numericY)) {
    throw new Error('tap requires numeric x and y coordinates');
  }
  const display = displaySnapshot ?? (await getInputDisplayInfo(udid));
  const primary =
    display.info?.displays?.find(candidate => candidate.primary) || display.info?.displays?.[0];
  const nativeSize = primary?.nativeSize || primary?.currentMode?.size || [0, 0];
  const pointScale = Number(primary?.pointScale || 1) || 1;
  const pointWidth = nativeSize[0] ? nativeSize[0] / pointScale : 0;
  const pointHeight = nativeSize[1] ? nativeSize[1] / pointScale : 0;
  const sourceWidth = Number.parseFloat(String(coordinateSpaceWidth || ''));
  const sourceHeight = Number.parseFloat(String(coordinateSpaceHeight || ''));
  // CoreDevice reports the panel's native portrait dimensions even while the
  // application and screenshot are landscape. Map explicit screenshot-space
  // coordinates into the matching oriented point space; otherwise a valid
  // landscape tap is silently projected into portrait and lands elsewhere.
  const sourceIsLandscape =
    Number.isFinite(sourceWidth) && Number.isFinite(sourceHeight) && sourceWidth > sourceHeight;
  const nativeIsLandscape = pointWidth > pointHeight;
  const orientedPointWidth = sourceIsLandscape !== nativeIsLandscape ? pointHeight : pointWidth;
  const orientedPointHeight = sourceIsLandscape !== nativeIsLandscape ? pointWidth : pointHeight;
  const hasExplicitCoordinateSpace =
    Number.isFinite(sourceWidth) &&
    sourceWidth > 0 &&
    Number.isFinite(sourceHeight) &&
    sourceHeight > 0 &&
    orientedPointWidth > 0 &&
    orientedPointHeight > 0;
  if (
    (coordinateSpaceWidth !== undefined || coordinateSpaceHeight !== undefined) &&
    !hasExplicitCoordinateSpace
  ) {
    throw new Error('Cannot map iPhone screenshot coordinates without valid display dimensions');
  }
  const fallbackLooksLikeScreenshotPixels =
    pointWidth <= 0 && pointHeight <= 0 && (numericX > 430 || numericY > 932);
  const effectiveScale = fallbackLooksLikeScreenshotPixels ? 3 : pointScale;
  const shouldScale =
    fallbackLooksLikeScreenshotPixels ||
    (pointWidth > 0 && pointHeight > 0 && (numericX > pointWidth || numericY > pointHeight));
  return {
    x: Math.round(
      hasExplicitCoordinateSpace
        ? (numericX / sourceWidth) * orientedPointWidth
        : shouldScale
          ? numericX / effectiveScale
          : numericX
    ),
    y: Math.round(
      hasExplicitCoordinateSpace
        ? (numericY / sourceHeight) * orientedPointHeight
        : shouldScale
          ? numericY / effectiveScale
          : numericY
    ),
    pointScale: effectiveScale,
    usedFallbackScale: fallbackLooksLikeScreenshotPixels,
    input: { x: numericX, y: numericY },
    coordinateSpace: hasExplicitCoordinateSpace
      ? { width: sourceWidth, height: sourceHeight, explicit: true }
      : null,
    display: {
      pointWidth,
      pointHeight,
      orientedPointWidth,
      orientedPointHeight,
      nativeSize,
    },
  };
}

async function runWdaPythonAction(udid, payload, passcode) {
  const script = `
import asyncio, base64, json, os, sys, unicodedata
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.wda import WdaServiceClient
from pymobiledevice3.tunneld.api import TUNNELD_DEFAULT_ADDRESS, get_tunneld_devices

async def main():
    payload = json.loads(sys.argv[2])
    target_udid = sys.argv[1]
    service_provider = None
    tunnel_providers = []
    try:
        tunnel_providers = await get_tunneld_devices(TUNNELD_DEFAULT_ADDRESS)
        service_provider = next(
            (provider for provider in tunnel_providers if provider.udid == target_udid),
            None,
        )
    except Exception:
        tunnel_providers = []
    if service_provider is None:
        service_provider = await create_using_usbmux(target_udid)
    for provider in tunnel_providers:
        if provider is service_provider:
            continue
        try:
            await provider.close()
        except Exception:
            pass
    client = WdaServiceClient(service_provider, timeout=float(payload.get("timeout", 10)))
    async def close_service_provider():
        try:
            await asyncio.wait_for(service_provider.close(), timeout=1.0)
        except Exception:
            pass
    action = payload["action"]
    expected_bundle_id = payload.get("expectedBundleId") or None
    async def assert_active_application():
        if not expected_bundle_id:
            return
        data = await client._request_json("GET", "/wda/activeAppInfo")
        value = data.get("value") if isinstance(data, dict) else None
        active_bundle_id = value.get("bundleId") if isinstance(value, dict) else None
        if active_bundle_id != expected_bundle_id:
            raise RuntimeError(
                f"Expected active app {expected_bundle_id}, but {active_bundle_id or 'no application'} is foreground"
            )
    async def start_session(bundle_id=None):
        caps = {
            "shouldWaitForQuiescence": False,
            "waitForIdleTimeout": 0,
            "animationCoolOffTimeout": 0,
            # Session cleanup must never terminate the application whose state
            # the physical test is validating.
            "shouldTerminateApp": False,
        }
        if bundle_id:
            caps["bundleId"] = bundle_id
        data = await client._request_json("POST", "/session", {
            "capabilities": {"alwaysMatch": caps},
            "desiredCapabilities": caps,
        })
        session_id = data.get("sessionId")
        if not session_id and isinstance(data.get("value"), dict):
            session_id = data["value"].get("sessionId")
        if not session_id:
            raise RuntimeError("WDA did not return a session id")
        client.session_id = session_id
        return session_id
    stale_session_id = payload.get("staleSessionId")
    if stale_session_id:
        try:
            await client._request_json("DELETE", f"/session/{stale_session_id}")
        except Exception:
            pass
    async def run_action(session_id):
        if action == "tap":
            try:
                if "selector" in payload and payload["selector"]:
                    element_id = await client.find_element(payload.get("using", "accessibility id"), payload["selector"], session_id=session_id)
                    # On physical iOS 26 WebViews, XCTest can apply the hosted-view
                    # screen scale twice when clicking an accessibility element. For
                    # example, a button centered near x=351 is synthesized near x=117.
                    # Read the logical element rect, then use WDA's coordinate tap so
                    # the event lands at the same point reported by page source.
                    rect_response = await client._request_json(
                        "GET", f"/session/{session_id}/element/{element_id}/rect"
                    )
                    rect = rect_response.get("value") if isinstance(rect_response, dict) else None
                    if isinstance(rect, dict) and all(
                        isinstance(rect.get(key), (int, float))
                        for key in ("x", "y", "width", "height")
                    ):
                        await client._request_json(
                            "POST",
                            f"/session/{session_id}/wda/tap",
                            {
                                "x": int(rect["x"] + rect["width"] / 2),
                                "y": int(rect["y"] + rect["height"] / 2),
                            },
                        )
                    else:
                        await client.click(element_id, session_id=session_id)
                else:
                    await client._request_json("POST", f"/session/{session_id}/wda/tap", {"x": int(payload["x"]), "y": int(payload["y"])})
            except Exception as error:
                # Physical iOS 26 can apply a tap and then close the WDA HTTP
                # response while the target WebView changes focus/navigation.
                # Preserve the reusable session: relaunching the app for the next
                # action destroys the UI state that the successful tap created.
                if "headers terminator" not in str(error).lower():
                    raise
                print(json.dumps({
                    "ok": True,
                    "sessionId": session_id,
                    "actionMayHaveCompleted": True,
                    "transportWarning": str(error),
                }))
                return True
        elif action == "longPress":
            x = int(payload["x"])
            y = int(payload["y"])
            duration_ms = max(1, int(float(payload.get("duration", 1.25)) * 1000))
            if payload.get("openNotificationCenter"):
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/wda/dragfromtoforduration",
                    {
                        "fromX": int(payload.get("notificationCenterStartX", 196)),
                        "fromY": int(payload.get("notificationCenterStartY", 5)),
                        "toX": int(payload.get("notificationCenterEndX", 196)),
                        "toY": int(payload.get("notificationCenterEndY", 720)),
                        "duration": float(payload.get("notificationCenterDuration", 0.8)),
                    },
                )
                await asyncio.sleep(float(payload.get("notificationCenterSettle", 1.0)))
            # Prefer WDA's native extension: it returns promptly and, with a real
            # com.apple.springboard session, targets the physical system UI.
            # Retain W3C actions for WDA builds that omit the extension.
            try:
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/wda/touchAndHold",
                    {"x": x, "y": y, "duration": duration_ms / 1000.0},
                )
            except Exception:
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/actions",
                    {
                        "actions": [{
                            "type": "pointer",
                            "id": "finger1",
                            "parameters": {"pointerType": "touch"},
                            "actions": [
                                {"type": "pointerMove", "duration": 0, "x": x, "y": y},
                                {"type": "pointerDown", "button": 0},
                                {"type": "pause", "duration": duration_ms},
                                {"type": "pointerUp", "button": 0},
                            ],
                        }],
                    },
                )
        elif action == "requestEmailCode":
            email = unicodedata.normalize("NFC", str(payload.get("email", "")).strip())
            if not email:
                raise ValueError("requestEmailCode requires email")
            login_id = await client.find_element(
                "accessibility id", "mobile-login-email-button", session_id=session_id
            )
            await client.click(login_id, session_id=session_id)
            await asyncio.sleep(0.75)
            input_id = await client.find_element(
                "accessibility id", "mobile-email-auth-email-input", session_id=session_id
            )
            await client.click(input_id, session_id=session_id)
            for _ in range(3):
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/element/{input_id}/clear",
                    {},
                )
                await asyncio.sleep(0.35)
            for character in email:
                await client.send_keys(character, session_id=session_id)
                await asyncio.sleep(0.06)
            submit_id = await client.find_element(
                "accessibility id", "mobile-email-auth-submit-button", session_id=session_id
            )
            await client.click(submit_id, session_id=session_id)
            await asyncio.sleep(1.0)
            print(json.dumps({
                "ok": True,
                "sessionId": session_id,
                "emailEntered": True,
                "codeRequested": True,
            }))
            return True
        elif action == "verifyEmailCode":
            code = str(payload.get("code", "")).strip()
            target_url = unicodedata.normalize("NFC", str(payload.get("targetUrl", "")).strip())
            proof_directory = str(payload.get("proofDirectory", "")).strip()
            if len(code) != 6 or not code.isdigit():
                raise ValueError("verifyEmailCode requires a 6-digit code")
            input_id = await client.find_element(
                "accessibility id", "mobile-email-auth-code-input", session_id=session_id
            )
            await client._request_json(
                "POST",
                f"/session/{session_id}/element/{input_id}/value",
                # React Native rebinds the controlled OTP field while its value
                # changes. One WDA token keeps the element stable for the full
                # code instead of losing the transport between individual digits.
                {"value": [code]},
            )
            actual_code = None
            for attribute in ("value", "text"):
                try:
                    response = await client._request_json(
                        "GET",
                        f"/session/{session_id}/element/{input_id}/attribute/{attribute}",
                    )
                    if response.get("value") is not None:
                        actual_code = str(response.get("value"))
                        break
                except Exception:
                    pass
            if actual_code != code and actual_code and code.startswith(actual_code):
                await client.click(input_id, session_id=session_id)
                await client.send_keys(code[len(actual_code):], session_id=session_id)
                for attribute in ("value", "text"):
                    try:
                        response = await client._request_json(
                            "GET",
                            f"/session/{session_id}/element/{input_id}/attribute/{attribute}",
                        )
                        if response.get("value") is not None:
                            actual_code = str(response.get("value"))
                            break
                    except Exception:
                        pass
            if actual_code != code:
                raise RuntimeError("email verification code field did not match exactly")
            try:
                await client._request_json(
                    "POST", f"/session/{session_id}/wda/keyboard/dismiss", {}
                )
            except Exception:
                try:
                    await client._request_json(
                        "POST", f"/session/{session_id}/wda/tap", {"x": 338, "y": 510}
                    )
                except Exception:
                    pass
            await asyncio.sleep(0.5)
            try:
                submit_id = await client.find_element(
                    "accessibility id", "mobile-email-auth-submit-button", session_id=session_id
                )
                await client.click(submit_id, session_id=session_id)
            except Exception:
                await client._request_json(
                    "POST", f"/session/{session_id}/wda/tap", {"x": 196, "y": 459}
                )
            verification_applied = False
            for _ in range(40):
                try:
                    await client.find_element(
                        "accessibility id", "mobile-email-auth-code-input", session_id=session_id
                    )
                    await asyncio.sleep(0.25)
                except Exception:
                    verification_applied = True
                    break
            if not verification_applied:
                raise RuntimeError("email verification form remained open after submission")
            await asyncio.sleep(2.0)

            proof_paths = {}
            if target_url:
                await client._request_json(
                    "POST", f"/session/{session_id}/url", {"url": target_url}
                )
                await asyncio.sleep(float(payload.get("routeSettleSeconds", 15.0)))

                async def capture_resume_proof(name):
                    if not proof_directory:
                        return
                    os.makedirs(proof_directory, exist_ok=True)
                    output_path = os.path.join(proof_directory, f"{name}.png")
                    data = await client.get_screenshot(session_id=session_id)
                    with open(output_path, "wb") as proof_file:
                        proof_file.write(data)
                    proof_paths[name] = output_path

                await capture_resume_proof("before-pinch")
                center_x = int(payload.get("pinchCenterX", 196))
                center_y = int(payload.get("pinchCenterY", 390))
                start_distance = max(2, int(payload.get("pinchStartDistance", 50)))
                end_distance = max(2, int(payload.get("pinchEndDistance", 190)))
                duration_ms = max(100, int(float(payload.get("pinchDuration", 0.6)) * 1000))
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/actions",
                    {
                        "actions": [
                            {
                                "type": "pointer",
                                "id": "resume-pinch-finger-1",
                                "parameters": {"pointerType": "touch"},
                                "actions": [
                                    {"type": "pointerMove", "duration": 0, "x": center_x - start_distance // 2, "y": center_y},
                                    {"type": "pointerDown", "button": 0},
                                    {"type": "pause", "duration": 100},
                                    {"type": "pointerMove", "duration": duration_ms, "x": center_x - end_distance // 2, "y": center_y},
                                    {"type": "pointerUp", "button": 0},
                                ],
                            },
                            {
                                "type": "pointer",
                                "id": "resume-pinch-finger-2",
                                "parameters": {"pointerType": "touch"},
                                "actions": [
                                    {"type": "pointerMove", "duration": 0, "x": center_x + start_distance // 2, "y": center_y},
                                    {"type": "pointerDown", "button": 0},
                                    {"type": "pause", "duration": 100},
                                    {"type": "pointerMove", "duration": duration_ms, "x": center_x + end_distance // 2, "y": center_y},
                                    {"type": "pointerUp", "button": 0},
                                ],
                            },
                        ]
                    },
                )
                await asyncio.sleep(float(payload.get("pinchSettleSeconds", 2.0)))
                await capture_resume_proof("after-pinch-release")
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/wda/tap",
                    {
                        "x": int(payload.get("postPinchTapX", center_x)),
                        "y": int(payload.get("postPinchTapY", center_y)),
                    },
                )
                await asyncio.sleep(float(payload.get("tapSettleSeconds", 2.0)))
                await capture_resume_proof("after-normal-tap")
            print(json.dumps({
                "ok": True,
                "sessionId": session_id,
                "codeEntered": True,
                "verificationSubmitted": True,
                "targetUrlOpened": bool(target_url),
                "proofPaths": proof_paths,
            }))
            return True
        elif action == "completeEmailLogin":
            email = unicodedata.normalize("NFC", str(payload.get("email", "")).strip())
            code = str(payload.get("code", "")).strip()
            if not email:
                raise ValueError("completeEmailLogin requires email")
            if len(code) != 6 or not code.isdigit():
                raise ValueError("completeEmailLogin requires a 6-digit code")
            login_id = await client.find_element(
                "accessibility id", "mobile-login-email-button", session_id=session_id
            )
            await client.click(login_id, session_id=session_id)
            email_id = None
            for _ in range(60):
                try:
                    email_id = await client.find_element(
                        "accessibility id", "mobile-email-auth-email-input", session_id=session_id
                    )
                    break
                except Exception:
                    await asyncio.sleep(0.5)
            if not email_id:
                raise RuntimeError("email login field did not appear")
            await client.click(email_id, session_id=session_id)
            for _ in range(3):
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/element/{email_id}/clear",
                    {},
                )
                await asyncio.sleep(0.35)
            for character in email:
                await client.send_keys(character, session_id=session_id)
                await asyncio.sleep(0.06)

            async def read_element_value(element_id):
                for attribute in ("value", "text"):
                    try:
                        response = await client._request_json(
                            "GET",
                            f"/session/{session_id}/element/{element_id}/attribute/{attribute}",
                        )
                        if response.get("value") is not None:
                            return unicodedata.normalize("NFC", str(response.get("value")))
                    except Exception:
                        pass
                return None

            actual_email = await read_element_value(email_id)
            if actual_email != email and actual_email and email.startswith(actual_email):
                # WDA occasionally drops the final key when React Native updates
                # the controlled field during the same value request. Append only
                # the verified missing suffix and read it back before submission.
                await client.click(email_id, session_id=session_id)
                await client.send_keys(email[len(actual_email):], session_id=session_id)
                actual_email = await read_element_value(email_id)
            if actual_email != email:
                raise RuntimeError(
                    f"email field mismatch; expected {email!r}, received {actual_email!r}"
                )
            submit_id = await client.find_element(
                "accessibility id", "mobile-email-auth-submit-button", session_id=session_id
            )
            await client.click(submit_id, session_id=session_id)
            await asyncio.sleep(1.0)
            code_id = await client.find_element(
                "accessibility id", "mobile-email-auth-code-input", session_id=session_id
            )
            await client._request_json(
                "POST",
                f"/session/{session_id}/element/{code_id}/value",
                {"value": [code]},
            )
            actual_code = await read_element_value(code_id)
            if actual_code != code and actual_code and code.startswith(actual_code):
                await client.click(code_id, session_id=session_id)
                await client.send_keys(code[len(actual_code):], session_id=session_id)
                actual_code = await read_element_value(code_id)
            if actual_code != code:
                raise RuntimeError("email verification code field did not match exactly")
            submit_id = await client.find_element(
                "accessibility id", "mobile-email-auth-submit-button", session_id=session_id
            )
            await client.click(submit_id, session_id=session_id)
            await asyncio.sleep(2.0)
            source = await client._request_json("GET", f"/session/{session_id}/source")
            print(json.dumps({
                "ok": True,
                "sessionId": session_id,
                "emailEntered": True,
                "verificationSubmitted": True,
                "source": source.get("value", source),
            }))
            return True
        elif action == "completeEmailLoginWait":
            email = unicodedata.normalize("NFC", str(payload.get("email", "")).strip())
            code_path = str(payload.get("codePath", "")).strip()
            target_url = unicodedata.normalize("NFC", str(payload.get("targetUrl", "")).strip())
            proof_directory = str(payload.get("proofDirectory", "")).strip()
            if not email or not code_path:
                raise ValueError("completeEmailLoginWait requires email and codePath")
            await asyncio.sleep(2.0)
            email_id = None
            login_id = None
            for _ in range(120):
                try:
                    login_id = await client.find_element(
                        "accessibility id", "mobile-login-email-button", session_id=session_id
                    )
                    break
                except Exception:
                    try:
                        # Never fall back to a screen coordinate here: the unauthenticated
                        # card is responsive, and a shifted Y coordinate can launch Google
                        # or Apple OAuth instead of the corporate-email flow.
                        login_id = await client.find_element(
                            "xpath",
                            "//*[contains(translate(@label, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'corporate email')]",
                            session_id=session_id,
                        )
                        break
                    except Exception:
                        await asyncio.sleep(0.5)
            if login_id:
                await client.click(login_id, session_id=session_id)
            else:
                login_tap_x = payload.get("loginTapX")
                login_tap_y = payload.get("loginTapY")
                if login_tap_x is None or login_tap_y is None:
                    raise RuntimeError("corporate email login button did not appear")
                # Coordinate fallback is opt-in and proof-driven. Never guess a point:
                # the responsive login card places Google and Apple directly below.
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/wda/tap",
                    {"x": int(login_tap_x), "y": int(login_tap_y)},
                )
            for _ in range(60):
                try:
                    email_id = await client.find_element(
                        "accessibility id", "mobile-email-auth-email-input", session_id=session_id
                    )
                    break
                except Exception:
                    await asyncio.sleep(0.5)
            if not email_id:
                raise RuntimeError("email login field did not appear")
            await client.click(email_id, session_id=session_id)
            for _ in range(3):
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/element/{email_id}/clear",
                    {},
                )
                await asyncio.sleep(0.35)
            for character in email:
                await client.send_keys(character, session_id=session_id)
                await asyncio.sleep(0.06)
            async def read_wait_element_value(element_id):
                for attribute in ("value", "text"):
                    try:
                        response = await client._request_json(
                            "GET",
                            f"/session/{session_id}/element/{element_id}/attribute/{attribute}",
                        )
                        if response.get("value") is not None:
                            return unicodedata.normalize("NFC", str(response.get("value")))
                    except Exception:
                        pass
                return None

            actual_email = await read_wait_element_value(email_id)
            if actual_email != email and actual_email and email.startswith(actual_email):
                await client.click(email_id, session_id=session_id)
                await client.send_keys(email[len(actual_email):], session_id=session_id)
                actual_email = await read_wait_element_value(email_id)
            if actual_email != email:
                raise RuntimeError(
                    f"email field mismatch; expected {email!r}, received {actual_email!r}"
                )
            submit_id = await client.find_element(
                "accessibility id", "mobile-email-auth-submit-button", session_id=session_id
            )
            await client.click(submit_id, session_id=session_id)
            code_id = None
            for _ in range(240):
                try:
                    code_id = await client.find_element(
                        "accessibility id", "mobile-email-auth-code-input", session_id=session_id
                    )
                    break
                except Exception:
                    await asyncio.sleep(0.5)
            if not code_id:
                raise RuntimeError("email verification field did not appear")
            code = ""
            code_wait_seconds = max(
                30.0,
                min(900.0, float(payload.get("codeWaitSeconds", 900.0))),
            )
            for _ in range(max(1, int(code_wait_seconds * 2))):
                if os.path.isfile(code_path):
                    with open(code_path, "r", encoding="utf-8") as code_file:
                        code = code_file.read().strip()
                    if len(code) == 6 and code.isdigit():
                        break
                if _ % 4 == 0:
                    try:
                        # A physical-device WDA tunnel can be reaped after a
                        # quiet wait even while XCTest remains alive. Keep the
                        # existing app/session transport warm while Gmail is
                        # delivering the one-time code.
                        await client._request_json("GET", f"/session/{session_id}")
                    except Exception:
                        pass
                await asyncio.sleep(0.5)
            if len(code) != 6 or not code.isdigit():
                raise TimeoutError("email verification code was not supplied in time")
            await client._request_json(
                "POST",
                f"/session/{session_id}/element/{code_id}/value",
                {"value": [code]},
            )
            actual_code = await read_wait_element_value(code_id)
            if actual_code != code and actual_code and code.startswith(actual_code):
                await client.click(code_id, session_id=session_id)
                await client.send_keys(code[len(actual_code):], session_id=session_id)
                actual_code = await read_wait_element_value(code_id)
            if actual_code != code:
                raise RuntimeError("email verification code field did not match exactly")
            try:
                await client._request_json(
                    "POST", f"/session/{session_id}/wda/keyboard/dismiss", {}
                )
            except Exception:
                try:
                    await client._request_json(
                        "POST", f"/session/{session_id}/wda/tap", {"x": 338, "y": 510}
                    )
                except Exception:
                    pass
            await asyncio.sleep(0.5)
            try:
                submit_id = await client.find_element(
                    "accessibility id", "mobile-email-auth-submit-button", session_id=session_id
                )
                await client.click(submit_id, session_id=session_id)
            except Exception:
                # React Native rebinds the modal subtree when the numeric
                # keyboard dismisses. The visible submit button is stable at
                # this point coordinate on the physical QA iPhone.
                await client._request_json(
                    "POST", f"/session/{session_id}/wda/tap", {"x": 196, "y": 459}
                )
            verification_applied = False
            for _ in range(40):
                try:
                    await client.find_element(
                        "accessibility id", "mobile-email-auth-code-input", session_id=session_id
                    )
                    await asyncio.sleep(0.25)
                except Exception:
                    verification_applied = True
                    break
            if not verification_applied:
                raise RuntimeError("email verification form remained open after submission")
            await asyncio.sleep(2.0)

            proof_paths = {}
            proof_sources = {}

            async def capture_proof(name):
                if not proof_directory:
                    return
                os.makedirs(proof_directory, exist_ok=True)
                output_path = os.path.join(proof_directory, f"{name}.png")
                data = await client.get_screenshot(session_id=session_id)
                with open(output_path, "wb") as proof_file:
                    proof_file.write(data)
                proof_paths[name] = output_path
                try:
                    current_source = await client._request_json(
                        "GET", f"/session/{session_id}/source"
                    )
                    proof_sources[name] = current_source.get("value", current_source)
                except Exception as source_error:
                    proof_sources[name] = {"error": str(source_error)}

            if target_url:
                await client._request_json(
                    "POST", f"/session/{session_id}/url", {"url": target_url}
                )
                await asyncio.sleep(float(payload.get("routeSettleSeconds", 15.0)))
                await capture_proof("before-pinch")

                center_x = int(payload.get("pinchCenterX", 196))
                center_y = int(payload.get("pinchCenterY", 390))
                start_distance = max(2, int(payload.get("pinchStartDistance", 50)))
                end_distance = max(2, int(payload.get("pinchEndDistance", 190)))
                duration_ms = max(100, int(float(payload.get("pinchDuration", 0.6)) * 1000))
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/actions",
                    {
                        "actions": [
                            {
                                "type": "pointer",
                                "id": "proof-pinch-finger-1",
                                "parameters": {"pointerType": "touch"},
                                "actions": [
                                    {"type": "pointerMove", "duration": 0, "x": center_x - start_distance // 2, "y": center_y},
                                    {"type": "pointerDown", "button": 0},
                                    {"type": "pause", "duration": 100},
                                    {"type": "pointerMove", "duration": duration_ms, "x": center_x - end_distance // 2, "y": center_y},
                                    {"type": "pointerUp", "button": 0},
                                ],
                            },
                            {
                                "type": "pointer",
                                "id": "proof-pinch-finger-2",
                                "parameters": {"pointerType": "touch"},
                                "actions": [
                                    {"type": "pointerMove", "duration": 0, "x": center_x + start_distance // 2, "y": center_y},
                                    {"type": "pointerDown", "button": 0},
                                    {"type": "pause", "duration": 100},
                                    {"type": "pointerMove", "duration": duration_ms, "x": center_x + end_distance // 2, "y": center_y},
                                    {"type": "pointerUp", "button": 0},
                                ],
                            },
                        ]
                    },
                )
                await asyncio.sleep(float(payload.get("pinchSettleSeconds", 2.0)))
                await capture_proof("after-pinch-release")

                tap_x = int(payload.get("postPinchTapX", center_x))
                tap_y = int(payload.get("postPinchTapY", center_y))
                await client._request_json(
                    "POST", f"/session/{session_id}/wda/tap", {"x": tap_x, "y": tap_y}
                )
                await asyncio.sleep(float(payload.get("tapSettleSeconds", 2.0)))
                await capture_proof("after-normal-tap")

            source = await client._request_json("GET", f"/session/{session_id}/source")
            print(json.dumps({
                "ok": True,
                "sessionId": session_id,
                "emailEntered": True,
                "verificationSubmitted": True,
                "targetUrlOpened": bool(target_url),
                "proofPaths": proof_paths,
                "proofSources": proof_sources,
                "source": source.get("value", source),
            }))
            return True
        elif action == "setValue":
            selector = payload.get("selector")
            using = payload.get("using") or "class name"
            async def find_target():
                if selector:
                    return await client.find_element(using, selector, session_id=session_id)
                target_index = payload.get("targetIndex")
                if target_index is not None:
                    await client._request_json(
                        "POST",
                        f"/session/{session_id}/appium/settings",
                        {"settings": {"boundElementsByIndex": True}},
                    )
                    # A class-by-class query groups all regular fields before secure
                    # fields, so targetIndex can select the wrong visual input (for
                    # example, an OTP field after an email field). A single XPath union
                    # preserves the accessibility tree's document order. Safari also
                    # exposes its address bar as a text field ahead of page content;
                    # scope indexed actions to the WebView so index 0 remains the first
                    # input in the loaded page rather than browser chrome.
                    indexed_input_xpath = (
                        "//XCUIElementTypeTextField[not(@label='Address') and not(@name='TabBarItemTitle')] | "
                        "//XCUIElementTypeSecureTextField[not(@label='Address') and not(@name='TabBarItemTitle')] | "
                        "//XCUIElementTypeTextView[not(@label='Address') and not(@name='TabBarItemTitle')]"
                        if (bundle_id or expected_bundle_id) == "com.apple.mobilesafari"
                        else "//XCUIElementTypeTextField | //XCUIElementTypeSecureTextField | //XCUIElementTypeTextView"
                    )
                    elements = await client._request_json(
                        "POST",
                        f"/session/{session_id}/elements",
                        {
                            "using": "xpath",
                            "value": indexed_input_xpath,
                        },
                    )
                    values = elements.get("value", [])
                    index = int(target_index)
                    if index < 0 or index >= len(values):
                        raise IndexError(f"text input index {index} out of range; found {len(values)}")
                    candidate = values[index]
                    if isinstance(candidate, dict):
                        return candidate.get("ELEMENT") or candidate.get("element-6066-11e4-a52e-4f735466cecf")
                    return candidate
                try:
                    return await client.find_element("class name", "XCUIElementTypeTextField", session_id=session_id)
                except Exception:
                    return await client.find_element("class name", "XCUIElementTypeTextView", session_id=session_id)
            try:
                element_id = await find_target()
            except Exception:
                expand_selector = payload.get("expandSelector")
                if not expand_selector:
                    if payload.get("expandX") is None or payload.get("expandY") is None:
                        raise
                    await client._request_json("POST", f"/session/{session_id}/wda/tap", {"x": int(payload["expandX"]), "y": int(payload["expandY"])})
                else:
                    expand_id = await client.find_element(payload.get("expandUsing", "accessibility id"), expand_selector, session_id=session_id)
                    await client.click(expand_id, session_id=session_id)
                await asyncio.sleep(float(payload.get("expandDelay", 0.5)))
                element_id = await find_target()
            text = unicodedata.normalize("NFC", str(payload.get("text", "")))
            verify_exact = payload.get("verifyExact", True)

            async def read_value():
                for attribute in ("value", "text"):
                    try:
                        response = await client._request_json(
                            "GET",
                            f"/session/{session_id}/element/{element_id}/attribute/{attribute}",
                        )
                        value = response.get("value")
                        if value is not None:
                            return unicodedata.normalize("NFC", str(value))
                    except Exception:
                        pass
                return None

            async def clear_value():
                nonlocal element_id
                try:
                    await client._request_json(
                        "POST", f"/session/{session_id}/element/{element_id}/clear", {}
                    )
                    element_id = await find_target()
                    return
                except Exception:
                    pass
                # Rebind before retrying. Do not focus here: focusing Safari's compact
                # address field replaces its element before WDA can bind the click.
                try:
                    element_id = await find_target()
                    await client._request_json(
                        "POST", f"/session/{session_id}/element/{element_id}/clear", {}
                    )
                except Exception:
                    # Some React Native fields do not implement WDA clear. Select-all plus
                    # delete is deliberately avoided because keyboard mappings vary by locale;
                    # the subsequent value endpoint replaces the element value directly.
                    pass

            attempts = []
            methods = ("element-value", "focused-send-keys")
            for method in methods:
                if payload.get("clearBeforeSet", True):
                    await clear_value()
                if method == "element-value":
                    await client._request_json(
                        "POST",
                        f"/session/{session_id}/element/{element_id}/value",
                        # Send one value token so React Native controlled inputs cannot
                        # re-render between WDA's individual array entries and drop keys.
                        {"value": [text]},
                    )
                else:
                    # send_keys targets the focused element, not element_id. Clearing can
                    # rebind a controlled input, so explicitly focus the fresh element.
                    await client.click(element_id, session_id=session_id)
                    await client.send_keys(text, session_id=session_id)
                actual = await read_value()
                attempts.append({"method": method, "actualValue": actual})
                if not verify_exact or actual == text:
                    print(json.dumps({
                        "ok": True,
                        "sessionId": session_id,
                        "expectedValue": text,
                        "actualValue": actual,
                        "verified": bool(verify_exact),
                        "setValueAttempts": attempts,
                    }))
                    return True
            print(json.dumps({
                "ok": False,
                "sessionId": session_id,
                "error": "Text field value did not match expected value; refusing to continue",
                "expectedValue": text,
                "actualValue": attempts[-1]["actualValue"] if attempts else None,
                "verified": False,
                "setValueAttempts": attempts,
            }))
            return True
        elif action == "type":
            await client.send_keys(payload.get("text", ""), session_id=session_id)
        elif action in ("swipe", "drag"):
            await client._request_json(
                "POST",
                f"/session/{session_id}/wda/dragfromtoforduration",
                {
                    "fromX": int(payload["startX"]),
                    "fromY": int(payload["startY"]),
                    "toX": int(payload["endX"]),
                    "toY": int(payload["endY"]),
                    "duration": float(payload.get("duration", 0.2)),
                },
            )
        elif action == "pinch":
            center_x = int(payload["centerX"])
            center_y = int(payload["centerY"])
            start_distance = max(2, int(payload.get("startDistance", 40)))
            end_distance = max(2, int(payload.get("endDistance", 140)))
            duration_ms = max(100, int(float(payload.get("duration", 0.45)) * 1000))
            await client._request_json(
                "POST",
                f"/session/{session_id}/actions",
                {
                    "actions": [
                        {
                            "type": "pointer",
                            "id": "pinch-finger-1",
                            "parameters": {"pointerType": "touch"},
                            "actions": [
                                {"type": "pointerMove", "duration": 0, "x": center_x - start_distance // 2, "y": center_y},
                                {"type": "pointerDown", "button": 0},
                                {"type": "pause", "duration": 100},
                                {"type": "pointerMove", "duration": duration_ms, "x": center_x - end_distance // 2, "y": center_y},
                                {"type": "pointerUp", "button": 0},
                            ],
                        },
                        {
                            "type": "pointer",
                            "id": "pinch-finger-2",
                            "parameters": {"pointerType": "touch"},
                            "actions": [
                                {"type": "pointerMove", "duration": 0, "x": center_x + start_distance // 2, "y": center_y},
                                {"type": "pointerDown", "button": 0},
                                {"type": "pause", "duration": 100},
                                {"type": "pointerMove", "duration": duration_ms, "x": center_x + end_distance // 2, "y": center_y},
                                {"type": "pointerUp", "button": 0},
                            ],
                        },
                    ]
                },
            )
        elif action == "windowSize":
            window = await client._request_json("GET", f"/session/{session_id}/window/size")
            print(json.dumps({"ok": True, "sessionId": session_id, "windowSize": window.get("value", window)}))
            return True
        elif action == "screenshot":
            output_path = payload.get("outputPath")
            data = await client.get_screenshot(session_id=session_id)
            if output_path:
                with open(output_path, "wb") as f:
                    f.write(data)
            print(json.dumps({"ok": True, "sessionId": session_id, "pngBase64": base64.b64encode(data).decode("ascii")}))
            return True
        elif action == "source":
            source = await client._request_json("GET", f"/session/{session_id}/source")
            print(json.dumps({"ok": True, "sessionId": session_id, "source": source.get("value", source)}))
            return True
        elif action == "openUrl":
            url = payload.get("url")
            if not url:
                raise ValueError("openUrl requires url")
            await client._request_json("POST", f"/session/{session_id}/url", {"url": url})
        elif action == "setOrientation":
            orientation = str(payload.get("orientation", "")).strip().upper()
            if orientation not in ("PORTRAIT", "LANDSCAPE", "LANDSCAPE_RIGHT"):
                raise ValueError("setOrientation requires PORTRAIT, LANDSCAPE, or LANDSCAPE_RIGHT")
            await client._request_json(
                "POST",
                f"/session/{session_id}/orientation",
                {"orientation": "UIA_DEVICE_ORIENTATION_LANDSCAPERIGHT" if orientation == "LANDSCAPE_RIGHT" else orientation},
            )
        elif action == "homeScreen":
            # CoreDevice's legacy Home HID command can report success while doing
            # nothing on Face ID iPhones. WDA's homescreen endpoint performs the
            # real system gesture and keeps this session reusable for the next
            # Notification Center action.
            try:
                await client._request_json(
                    "POST",
                    f"/session/{session_id}/wda/deactivateApp",
                    {"duration": -1},
                )
            except Exception:
                try:
                    await client._request_json(
                        "POST", f"/session/{session_id}/wda/homescreen", {}
                    )
                except Exception:
                    # Older WDA builds expose the same operation through
                    # pressButton rather than homescreen.
                    await client._request_json(
                        "POST",
                        f"/session/{session_id}/wda/pressButton",
                        {"name": "home"},
                    )
        elif action == "openExpoDevClient":
            url = unicodedata.normalize("NFC", str(payload.get("url", "")))
            payload_url = str(payload.get("payloadUrl", ""))
            if not url:
                raise ValueError("openExpoDevClient requires url")

            # WDA's generic /url endpoint can report success for an Expo custom
            # scheme without actually navigating. It does reliably foreground
            # the launcher and focus its manual URL control, so use it only as
            # setup for a verified native interaction in this same WDA session.
            if payload_url:
                try:
                    await client._request_json(
                        "POST", f"/session/{session_id}/url", {"url": payload_url}
                    )
                    await asyncio.sleep(0.4)
                except Exception:
                    pass

            async def find_url_field():
                for class_name in (
                    "XCUIElementTypeTextField",
                    "XCUIElementTypeTextView",
                ):
                    try:
                        return await client.find_element(
                            "class name", class_name, session_id=session_id
                        )
                    except Exception:
                        pass
                return None

            field_id = await find_url_field()
            if not field_id:
                try:
                    expand_id = await client.find_element(
                        "accessibility id", "Enter URL manually", session_id=session_id
                    )
                    await client.click(expand_id, session_id=session_id)
                    await asyncio.sleep(0.4)
                    field_id = await find_url_field()
                except Exception:
                    # CoreDevice launch arguments can transition away from the
                    # launcher before WDA attaches. Keep the session alive and
                    # let the caller verify the resulting app content.
                    print(json.dumps({
                        "ok": True,
                        "sessionId": session_id,
                        "launchArgumentsApplied": True,
                        "launcherAutomationSkipped": True,
                    }))
                    return True
            if not field_id:
                raise RuntimeError("Expo development client URL field was not available")

            await client.click(field_id, session_id=session_id)
            try:
                await client._request_json(
                    "POST", f"/session/{session_id}/element/{field_id}/clear", {}
                )
            except Exception:
                pass
            await client._request_json(
                "POST",
                f"/session/{session_id}/element/{field_id}/value",
                {"value": list(url)},
            )
            actual_value = None
            for attribute in ("value", "text"):
                try:
                    response = await client._request_json(
                        "GET",
                        f"/session/{session_id}/element/{field_id}/attribute/{attribute}",
                    )
                    if response.get("value") is not None:
                        actual_value = unicodedata.normalize(
                            "NFC", str(response.get("value"))
                        )
                        break
                except Exception:
                    pass
            if actual_value != url:
                print(json.dumps({
                    "ok": False,
                    "sessionId": session_id,
                    "error": "Expo development client URL did not match before Connect",
                    "expectedValue": url,
                    "actualValue": actual_value,
                    "verified": False,
                }))
                return True

            connect_id = await client.find_element(
                "accessibility id", "Connect", session_id=session_id
            )
            await client.click(connect_id, session_id=session_id)
            print(json.dumps({
                "ok": True,
                "sessionId": session_id,
                "expectedValue": url,
                "actualValue": actual_value,
                "verified": True,
                "connectTapped": True,
            }))
            return True
        elif action == "unlockPasscode":
            await client.swipe(196, 820, 196, 220, session_id=session_id)
            await asyncio.sleep(0.6)
            await client.send_keys(payload.get("passcode", ""), session_id=session_id)
        else:
            raise ValueError(f"Unsupported WDA action: {action}")
        return False

    last_error = None
    for attempt in range(2):
        bundle_id = payload.get("bundleId") or None
        provided_session_id = payload.get("sessionId") if attempt == 0 else None
        if provided_session_id:
            session_id = provided_session_id
        elif payload.get("systemUi") or bundle_id == "com.apple.springboard":
            # Match pymobiledevice3's working wda --bundle-id
            # com.apple.springboard path. defaultActiveApplication can read the
            # SpringBoard tree but returns non-hittable elements and silently
            # discards synthesized input on physical iOS 26 devices.
            session_id = await start_session(bundle_id="com.apple.springboard")
        else:
            await assert_active_application()
            session_id = await start_session(bundle_id=bundle_id)
        try:
            settle_seconds = max(0.0, float(payload.get("settleSeconds", 0)))
            if settle_seconds:
                await asyncio.sleep(settle_seconds)
            await assert_active_application()
            returned = await run_action(session_id)
            if not returned:
                print(json.dumps({"ok": True, "sessionId": session_id, "attempt": attempt + 1}), flush=True)
            # Some pymobiledevice3 usbmux providers keep a background resource
            # alive while closing even though WDA completed the action. This is
            # a one-shot worker; process exit closes the provider socket without
            # waiting and prevents a false outer-timeout failure.
            sys.stdout.flush()
            sys.stderr.flush()
            os._exit(0)
        except Exception as error:
            last_error = error
            message = str(error)
            if attempt == 0 and ("Session does not exist" in message or "invalid session" in message.lower()):
                await asyncio.sleep(0.5)
                continue
            await close_service_provider()
            raise
        finally:
            if not payload.get("keepSession"):
                try:
                    await client._request_json("DELETE", f"/session/{session_id}")
                except Exception:
                    pass
    await close_service_provider()
    raise last_error

asyncio.run(main())
`;
  const actionTimeoutMs = Number.parseInt(String(payload.timeoutMs || WDA_TIMEOUT_MS), 10);
  const settleTimeoutMs = Math.max(0, Number(payload.settleSeconds || 0) * 1000);
  const effectiveTimeoutMs =
    (Number.isFinite(actionTimeoutMs) && actionTimeoutMs > 0 ? actionTimeoutMs : WDA_TIMEOUT_MS) +
    settleTimeoutMs;
  const result = resultPayload(
    await run(
      pythonBin(),
      [
        '-c',
        script,
        udid,
        JSON.stringify({ ...payload, timeout: Math.max(1, effectiveTimeoutMs / 1000) }),
      ],
      { timeoutMs: effectiveTimeoutMs + 1000 }
    )
  );
  let parsed = null;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    // Preserve raw stdout/stderr below.
  }
  return {
    ...result,
    ...(parsed || {}),
  };
}

async function runWdaAction(udid, payload) {
  const attachToActiveApplication =
    !payload.systemUi &&
    payload.bundleId &&
    payload.bundleId !== 'com.apple.springboard' &&
    !['openUrl', 'openExpoDevClient', 'unlockPasscode'].includes(payload.action);
  const executionPayload = attachToActiveApplication
    ? {
        ...payload,
        expectedBundleId: payload.bundleId,
        bundleId: undefined,
      }
    : payload;
  const passcodeForRunner =
    typeof payload.passcode === 'string' && payload.passcode.length > 0 ? payload.passcode : '';
  const execute = async () =>
    await withWdaRunner(
      udid,
      async runnerState => {
        const sessionTarget =
          executionPayload.systemUi || executionPayload.bundleId === 'com.apple.springboard'
            ? 'com.apple.springboard'
            : executionPayload.expectedBundleId ||
              executionPayload.bundleId ||
              '__active_application__';
        const canReuseSession =
          payload.forceFreshSession !== true &&
          runnerState.sessionId &&
          // A WDA session created for a concrete bundle can foreground that app
          // when reused. Require exact target identity so an attach-only Safari
          // action cannot resolve fields against a stale React Native session.
          runnerState.sessionTarget === sessionTarget;
        const result = await runWdaPythonAction(
          udid,
          {
            ...executionPayload,
            keepSession: true,
            ...(canReuseSession ? { sessionId: runnerState.sessionId } : {}),
            ...(!canReuseSession && runnerState.sessionId
              ? { staleSessionId: runnerState.sessionId }
              : {}),
          },
          executionPayload.passcode
        );
        if (result.ok && result.sessionId) {
          runnerState.sessionId = result.sessionId;
          runnerState.sessionTarget = sessionTarget;
          if (wdaRunnerByUdid.get(udid) !== runnerState) {
            wdaRunnerByUdid.set(udid, runnerState);
          }
        } else if (
          /session does not exist|invalid session/i.test(String(result.error || result.stderr))
        ) {
          runnerState.sessionId = null;
          runnerState.sessionTarget = null;
        }
        return result;
      },
      payload.authorizeXCTest === false ? '' : passcodeForRunner
    );

  const firstResult = await execute();
  const firstError = String(firstResult.error || firstResult.stderr || '');
  if (firstResult.ok || !isWdaTransportFailure(firstError)) {
    return firstResult;
  }

  const staleRunner = wdaRunnerByUdid.get(udid);
  const requiresRunnerRestart =
    /failed to connect to service port|timed out after|usbmux|ConnectionFailedError/i.test(
      firstError
    );
  if (staleRunner) {
    if (requiresRunnerRestart) {
      // The XCTest service provider itself is gone. Reusing this runner makes
      // every later action fail even though USB enumeration still succeeds.
      await stopWdaRunner(udid, staleRunner);
    } else {
      // Each action creates a fresh usbmux service provider, so an incomplete
      // HTTP response usually invalidates only that WDA session—not the healthy
      // XCTest runner. Preserve the runner to keep recovery fast.
      staleRunner.sessionId = null;
      staleRunner.sessionTarget = null;
    }
  }
  const selectorTapFailedBeforeSideEffect =
    payload.action === 'tap' &&
    typeof payload.selector === 'string' &&
    payload.selector.trim().length > 0 &&
    /find_element/i.test(firstError) &&
    !/client\.click/i.test(firstError);
  const transportFailedBeforeSideEffect =
    /ServiceConnection\.create_using_usbmux|await target_device\.connect|ConnectionFailedError/i.test(
      firstError
    ) && !/headers terminator|response.*timed out/i.test(firstError);
  if (
    !isSafeWdaRetryAction(payload.action) &&
    !selectorTapFailedBeforeSideEffect &&
    !transportFailedBeforeSideEffect
  ) {
    return {
      ...firstResult,
      wdaRecovery: {
        sessionInvalidated: true,
        actionMayHaveCompleted: true,
        automaticRetrySkipped: true,
        firstError: firstError.slice(0, 2000),
      },
    };
  }

  if (requiresRunnerRestart) {
    await mountDeveloperImage(udid);
  }
  await sleep(150);
  const recoveredResult = await execute();
  return {
    ...recoveredResult,
    wdaRecovery: {
      refreshedSession: true,
      ...(selectorTapFailedBeforeSideEffect || transportFailedBeforeSideEffect
        ? { retriedBeforeSideEffect: true }
        : {}),
      firstError: firstError.slice(0, 2000),
    },
  };
}

async function readDeviceKey(udid, key) {
  const result = await run('/opt/homebrew/bin/ideviceinfo', ['-u', udid, '-k', key], { timeoutMs: 5000 });
  if (result.code !== 0) {
    return null;
  }
  return result.stdout.trim() || null;
}

// Share overlapping discovery requests and briefly cache their completed result.
// Polling clients must not spawn a Python/device probe for every HTTP request.
let deviceDiscoveryInFlight = null;
let deviceDiscoveryCache = null;
let deviceDiscoveryCacheUntil = 0;

async function listDevices() {
  if (deviceDiscoveryCache && Date.now() < deviceDiscoveryCacheUntil) {
    return deviceDiscoveryCache;
  }
  if (!deviceDiscoveryInFlight) {
    deviceDiscoveryInFlight = discoverDevices()
      .then(result => {
        deviceDiscoveryCache = result;
        deviceDiscoveryCacheUntil = Date.now() + 5000;
        return result;
      })
      .finally(() => { deviceDiscoveryInFlight = null; });
  }
  return deviceDiscoveryInFlight;
}

async function discoverDevices() {
  if (process.env.AGLIT_HOST_IOS_SIMULATORS_ONLY === '1') return { ok: true, devices: [] };
  const ideviceId = fs.existsSync('/opt/homebrew/bin/idevice_id')
    ? '/opt/homebrew/bin/idevice_id'
    : 'idevice_id';
  const pymobiledevice3Usbmux = hasPymobiledevice3()
    ? await runPymobiledevice3(['usbmux', 'list'], { timeoutMs: 5000 })
    : null;
  const diagnostics = {
    host: os.hostname(),
    ideviceId,
    ideviceInfo: fs.existsSync('/opt/homebrew/bin/ideviceinfo')
      ? '/opt/homebrew/bin/ideviceinfo'
      : 'ideviceinfo',
    pymobiledevice3: pymobiledevice3Bin,
    pymobiledevice3Usbmux: pymobiledevice3Usbmux
      ? {
          exitCode: pymobiledevice3Usbmux.code,
          stdout: pymobiledevice3Usbmux.stdout.trim().slice(0, 4000),
          stderr: pymobiledevice3Usbmux.stderr.trim().slice(0, 4000),
        }
      : undefined,
  };
  const result = await run(ideviceId, ['-l'], { timeoutMs: 5000 });
  if (result.code !== 0) {
    return {
      ok: false,
      error: result.stderr.trim() || 'idevice_id failed',
      devices: [],
      diagnostics: {
        ...diagnostics,
        exitCode: result.code,
        stderr: result.stderr.trim(),
        stdout: result.stdout.trim(),
      },
    };
  }

  const udids = result.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const devices = [];
  for (const udid of udids) {
    devices.push({
      udid,
      name: await readDeviceKey(udid, 'DeviceName'),
      productType: await readDeviceKey(udid, 'ProductType'),
      productVersion: await readDeviceKey(udid, 'ProductVersion'),
      trustedHostAttached: await readDeviceKey(udid, 'TrustedHostAttached'),
      passwordProtected: await readDeviceKey(udid, 'PasswordProtected'),
      developerStatus: await readDeviceKey(udid, 'DeveloperStatus'),
    });
  }

  return {
    ok: true,
    devices,
    diagnostics: {
      ...diagnostics,
      exitCode: result.code,
      stderr: result.stderr.trim(),
      stdoutLineCount: udids.length,
      note:
        udids.length === 0
          ? 'idevice_id -l returned no UDIDs on the physical host running this bridge.'
          : undefined,
    },
  };
}

async function checkControlReadiness(udid) {
  if (await usesCoreDeviceTouch(udid)) return { ready: true, state: 'ready', backend: 'coredevice-touch' };
  return await appiumIphoneBackend.checkReadiness(udid);
}

async function getCapabilities(devices = []) {
  const devicectl = await run('/usr/bin/xcrun', ['-f', 'devicectl']);
  const pmd3 = hasPymobiledevice3();
  const tunneldPort = Number.parseInt(process.env.AGLIT_IOS_TUNNELD_PORT || '49151', 10);
  const tunnelMap = pmd3 ? await readPymobiledeviceTunnelMap() : null;
  const controlReadiness = await Promise.all(devices.map(async device => {
    const tunnels = tunnelMap?.[device.udid];
    const tunnelReady = Array.isArray(tunnels) && tunnels.some(tunnel =>
      typeof tunnel?.['tunnel-address'] === 'string' && tunnel['tunnel-address'].trim());
    const control = pmd3 && tunnelReady
      ? await checkControlReadiness(device.udid)
      : { ready: false, state: 'tunnel-unavailable' };
    return { udid: device.udid, tunnelReady, ...control };
  }));
  const developerTunnelReady = controlReadiness.some(device => device.tunnelReady);
  return {
    enumerate: commandExists('/opt/homebrew/bin/idevice_id') || commandExists('idevice_id'),
    screenshot:
      commandExists('/opt/homebrew/bin/idevicescreenshot') ||
      commandExists('idevicescreenshot') ||
      pmd3,
    xcodeDevicectl: devicectl.code === 0,
    pymobiledevice3: pmd3,
    install: devicectl.code === 0 || pmd3,
    launch: devicectl.code === 0 || pmd3,
    interactiveControl: pmd3,
    interactiveControlReady: controlReadiness.some(device => device.ready),
    controlReadiness,
    developerTunnelReady,
    developerTunnelEndpoint: `http://127.0.0.1:${tunneldPort}`,
    interactiveControlBackend: pmd3 ? 'Appium MCP (persistent XCUITest session)' : null,
    interactiveControlRequires: pmd3
      ? 'Developer Mode, mounted DeveloperDiskImage, the pinned Appium MCP runtime, and the installed Aglit WebDriverAgent launcher'
      : 'Appium MCP with an iOS XCUITest driver on the physical host',
  };
}

async function mountDeveloperImage(udid, timeoutMs = 20000) {
  if (!hasPymobiledevice3()) {
    return { ok: false, error: 'pymobiledevice3 is not available' };
  }
  const result = await runPymobiledevice3(['mounter', 'auto-mount', '--udid', udid], {
    timeoutMs: Math.min(20000, timeoutMs),
  });
  return {
    ok: result.code === 0,
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.code === 0 ? undefined : result.stderr.trim() || result.stdout.trim(),
  };
}

async function screenshot(payload, maxWidth) {
  const udid = payload.udid;
  if (!udid) {
    throw new Error('Missing udid');
  }
  if (activeMobileActionUdids.has(udid)) {
    return {
      ok: false,
      busy: true,
      error: 'Physical iPhone action is in progress; retry screenshot after it completes',
    };
  }
  return await runDeviceOperation(udid, async () => {
    try {
      const result = await usesCoreDeviceTouch(udid)
        ? await captureWithCoreDevice(udid, maxWidth)
        : await appiumIphoneBackend.execute(udid, {
          action: 'screenshot',
          bundleId: payload.bundleId,
          ...(maxWidth ? { maxWidth } : {}),
        });
      if (!result?.ok || !result.pngBase64) {
        return {
          ok: false,
          backend: result?.backend || 'appium-mcp',
          error: result?.error || 'Appium did not return an iPhone screenshot',
        };
      }
      const outputPath = payload.outputPath;
      if (outputPath) {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, Buffer.from(result.pngBase64, 'base64'));
      }
      const cacheEntry = { at: Date.now(), pngBase64: result.pngBase64, backend: result.backend };
      screenshotCacheByUdid.set(udid, cacheEntry);
      return { ...result, ...(outputPath ? { outputPath } : {}) };
    } catch (error) {
      return {
        ok: false,
        backend: 'appium-mcp',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

// Keep discovery independent of the short-lived video encoder. macOS can
// otherwise detach the USB network interface when the last viewer leaves.
let usbDiscovery;
function retainUsbDiscovery() {
  if (simulatorsOnly || usbDiscovery || process.platform !== 'darwin') return;
  const child = spawn('/usr/bin/swift', [path.join(__dirname, 'iphone-usb-discovery.swift')], {
    stdio: ['pipe', 'ignore', 'inherit'],
    env: {
      HOME: os.homedir(),
      PATH: '/usr/bin:/bin',
      DEVELOPER_DIR: process.env.DEVELOPER_DIR || undefined,
    },
  });
  usbDiscovery = child;
  child.on('error', error => console.warn('[host-ios-device-bridge] USB discovery:', error.code));
  child.once('close', code => {
    if (usbDiscovery === child) usbDiscovery = undefined;
    console.warn('[host-ios-device-bridge] USB discovery stopped:', code);
  });
}

function streamNativeIphoneVideo(req, res, url) {
  let query;
  try {
    query = validateHostIphoneVideoQuery(url.searchParams);
  } catch (error) {
    sendJson(res, 400, { ok: false, error: error.message });
    return;
  }
  const controller = new AbortController();
  const source = openIphoneVideoStream({ udid: query.udid, signal: controller.signal });
  retainUsbDiscovery();
  const stop = () => controller.abort();
  req.once('aborted', stop);
  res.once('close', stop);
  source.once('close', () => {
    req.removeListener('aborted', stop);
    res.removeListener('close', stop);
  });
  source.once('error', error => {
    if (res.destroyed) return;
    if (!res.headersSent) sendJson(res, 503, { ok: false, error: error.message });
    else res.destroy(error);
  });
  writeCorsHeaders(res);
  res.writeHead(200, {
    'content-type': iphoneVideoOperation.contentType,
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders?.();
  source.pipe(res);
}

async function streamMjpeg(req, res, url) {
  const udid = url.searchParams.get('udid');
  if (!udid) {
    sendJson(res, 400, { ok: false, error: 'Missing udid' });
    return;
  }
  const fps = Math.min(
    8,
    Math.max(0.25, Number.parseFloat(url.searchParams.get('fps') || '2') || 2)
  );
  const intervalMs = Math.max(125, Math.round(1000 / fps));
  const boundary = `aglit-iphone-${Date.now().toString(36)}`;
  let closed = false;

  let cancelWait = null;
  const stop = () => {
    closed = true;
    cancelWait?.();
  };
  const isWritable = () => !closed && !res.destroyed && !res.writableEnded;
  // Only one frame is produced at a time. A slow viewer must drain its existing
  // response bytes before another frame is captured or added to the queue.
  const wait = (drain, delayMs) => new Promise(resolve => {
    let timer;
    let settled = false;
    const finish = ready => {
      if (settled) return;
      settled = true;
      res.removeListener('drain', onDrain);
      if (timer !== undefined) clearTimeout(timer);
      if (cancelWait === cancel) cancelWait = null;
      resolve(ready && isWritable());
    };
    const onDrain = () => finish(true);
    const cancel = () => finish(false);
    cancelWait = cancel;
    if (!isWritable()) {
      cancel();
      return;
    }
    if (drain) res.once('drain', onDrain);
    else timer = setTimeout(() => finish(true), delayMs);
    if (!isWritable()) cancel();
  });
  const write = async chunk => {
    if (!isWritable()) {
      stop();
      return false;
    }
    try {
      if (res.write(chunk)) return true;
    } catch {
      stop();
      return false;
    }
    return wait(true);
  };
  req.once('aborted', stop);
  req.once('error', stop);
  res.once('close', stop);
  res.once('error', stop);
  try {
    if (req.aborted || !isWritable()) return;
    writeCorsHeaders(res);
    res.writeHead(200, {
      'content-type': `multipart/x-mixed-replace; boundary=${boundary}`,
      'cache-control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      pragma: 'no-cache',
      connection: 'close',
    });
    res.flushHeaders?.();

    while (!closed) {
      try {
        const cached = loadScreenshotCache(udid);
        const hasFreshCache = isFreshScreenshotCache(cached);
        const frame = hasFreshCache
          ? {
              ok: true,
              pngBase64: cached.pngBase64,
              backend: `${cached.backend}-cached`,
            }
          : await withTimeout(
              screenshot({ udid }),
              STREAM_FIRST_FRAME_TIMEOUT_MS,
              'first iPhone stream frame'
            );
        if (!isWritable()) break;
        if (hasFreshCache) {
          refreshScreenshotCache(udid);
        }
        if (frame.ok && frame.pngBase64) {
          const bytes = Buffer.from(frame.pngBase64, 'base64');
          if (!await write(`--${boundary}\r\n`)) break;
          if (!await write('Content-Type: image/png\r\n')) break;
          if (!await write(`X-Aglit-Iphone-Frame-Backend: ${frame.backend || 'unknown'}\r\n`)) break;
          if (hasFreshCache) {
            if (!await write(
              `X-Aglit-Iphone-Frame-Age-Ms: ${Math.max(0, getScreenshotCacheAgeMs(cached))}\r\n`
            )) break;
          }
          if (!await write(`Content-Length: ${bytes.length}\r\n\r\n`)) break;
          if (!await write(bytes)) break;
          if (!await write('\r\n')) break;
        } else if (frame && frame.ok === false) {
          const cacheAge = cached?.pngBase64 ? getScreenshotCacheAgeMs(cached) : null;
          const detail = [
            frame.error || 'iPhone stream frame capture failed',
            cacheAge === null
              ? 'No cached frame is available.'
              : `Cached frame is stale (${Math.round(cacheAge / 1000)}s old) and was not used as live proof.`,
          ].join(' ');
          if (!await write(`--${boundary}\r\nContent-Type: text/plain\r\n\r\n${detail}\r\n`)) break;
        }
      } catch (error) {
        if (!await write(`--${boundary}\r\nContent-Type: text/plain\r\n\r\n${error.message || error}\r\n`)) break;
      }
      if (!await wait(false, intervalMs)) break;
    }
  } finally {
    stop();
    req.removeListener('aborted', stop);
    req.removeListener('error', stop);
    res.removeListener('close', stop);
    res.removeListener('error', stop);
    if (!res.destroyed && !res.writableEnded) res.destroy();
  }
}

async function screenPng(res, url) {
  const udid = url.searchParams.get('udid');
  if (!udid) {
    sendJson(res, 400, { ok: false, error: 'Missing udid' });
    return;
  }
  const cached = loadScreenshotCache(udid);
  const hasFreshCache = url.searchParams.get('fresh') !== '1' && isFreshScreenshotCache(cached);
  const frame = hasFreshCache
    ? { ok: true, pngBase64: cached.pngBase64, backend: `${cached.backend}-cached` }
    : await withTimeout(
        refreshScreenshotCache(udid),
        STREAM_FIRST_FRAME_TIMEOUT_MS,
        'iPhone control frame'
      );
  if (!frame?.ok || !frame.pngBase64) {
    sendJson(res, 503, {
      ok: false,
      error: frame?.error || 'No iPhone screen frame is available',
    });
    return;
  }
  if (hasFreshCache) refreshScreenshotCache(udid);
  const bytes = Buffer.from(frame.pngBase64, 'base64');
  writeCorsHeaders(res);
  res.writeHead(200, {
    'content-type': 'image/png',
    'content-length': String(bytes.length),
    'cache-control': 'no-store, no-cache, must-revalidate',
    'x-aglit-iphone-frame-backend': frame.backend || 'unknown',
  });
  res.end(bytes);
}

async function controlPage(res, url) {
  const requestedUdid = url.searchParams.get('udid');
  const devicesPayload = await listDevices();
  const udid = requestedUdid || devicesPayload.devices?.[0]?.udid || '';
  const fps = Math.min(
    8,
    Math.max(0.25, Number.parseFloat(url.searchParams.get('fps') || '2') || 2)
  );
  const streamUrl = udid ? `/screen.png?udid=${encodeURIComponent(udid)}` : '';
  if (udid) {
    loadScreenshotCache(udid);
    refreshScreenshotCache(udid);
  }
  const escapedUdid = JSON.stringify(udid);
  const escapedStreamUrl = JSON.stringify(streamUrl);
  sendHtml(
    res,
    200,
    `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Aglit iPhone Bridge</title>
  <style>
    :root { color-scheme: dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; height: 100vh; height: 100dvh; overflow: hidden; background: #111; color: #f5f5f5; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; grid-template-columns: minmax(0, 1fr); }
    header, footer { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px; background: #1b1b1b; border-color: #303030; }
    header { border-bottom: 1px solid #303030; }
    footer { border-top: 1px solid #303030; flex-wrap: wrap; }
    button, input { background: #2a2a2a; color: #f5f5f5; border: 1px solid #444; border-radius: 6px; padding: 7px 10px; font: inherit; }
    button { cursor: pointer; }
    button:hover { background: #383838; }
    input { min-width: 150px; }
    main { position: relative; min-width: 0; min-height: 0; display: grid; place-items: center; overflow: hidden; padding: 8px; }
    #screen { position: absolute; inset: 8px; margin: auto; max-width: calc(100% - 16px); max-height: calc(100% - 16px); width: auto; height: auto; background: #000; border: 1px solid #333; user-select: none; touch-action: none; }
    #status { flex: 0 0 100%; height: 18px; line-height: 18px; text-align: right; margin-left: auto; color: #bbb; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  </style>
</head>
<body>
  <header>
    <button data-key="Wake">Wake</button>
    <button data-key="Lock">Lock</button>
    <button data-key="Home">Home</button>
    <input id="passcode" value="000000" inputmode="numeric" autocomplete="off" aria-label="Passcode">
    <button id="unlock">Unlock</button>
    <button id="refreshScreen">Refresh screen</button>
    <span id="status">${udid ? 'Connected' : 'No iPhone found'}</span>
  </header>
  <main>
    ${streamUrl ? `<img id="screen" draggable="false" alt="iPhone screen" src="${streamUrl}">` : '<div>No connected iPhone.</div>'}
  </main>
  <footer>
    <input id="text" placeholder="Text to type" autocomplete="off">
    <button id="typeText">Type</button>
    <input id="secureText" type="password" placeholder="Secure text to type" aria-label="Secure text to type" maxlength="32768" autocomplete="off" spellcheck="false">
    <button id="typeSecureText">Type secure text</button>
    <input id="selector" placeholder="Accessibility ID to tap" autocomplete="off">
    <button id="tapElement">Tap element</button>
  </footer>
  <script>
    const udid = ${escapedUdid};
    const streamUrl = ${escapedStreamUrl};
    const screen = document.getElementById('screen');
    let requestFreshFrame = () => {};
    // Refreshing an img temporarily resets naturalWidth/naturalHeight to zero.
    // Keep the last loaded frame dimensions for input coordinates during that gap.
    let loadedScreenWidth = 0;
    let loadedScreenHeight = 0;
    const statusEl = document.getElementById('status');
    function setStatus(message) { statusEl.textContent = message; }
    let actionQueue = Promise.resolve(), actionGeneration = 0;
    function mobileAction(payload) {
      const generation = actionGeneration;
      const operation = actionQueue.then(async () => {
        if (generation !== actionGeneration) throw new Error('Previous input failed. Inspect the phone before trying again.');
        try { return await performMobileAction(payload); }
        catch (error) { actionGeneration += 1; throw error; }
      });
      // Keep click → type → submit ordered across HTTP connections. A failed
      // input cancels dependent queued actions; it is never replayed.
      actionQueue = operation.catch(() => {});
      return operation;
    }
    async function performMobileAction(payload) {
      if (!udid) throw new Error('No iPhone connected');
      setStatus(payload.action + '...');
      const response = await fetch('/mobile-action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ udid, ...payload }),
      });
      const body = await response.json().catch(() => ({ ok: false, error: response.statusText }));
      requestFreshFrame();
      if (!response.ok || body.ok === false) throw new Error(body.error || 'Action failed');
      setStatus(payload.action + ' ok');
      return body;
    }
    const dispatchDeviceControlEvent = ${dispatchDeviceControlEvent.toString()};
    function onInput(event, options = {}) {
      const frame = { width: loadedScreenWidth, height: loadedScreenHeight };
      return dispatchDeviceControlEvent(event, 'ios', (action, args) => mobileAction({
        ...options, ...args, action, coordinateSpaceWidth: frame.width, coordinateSpaceHeight: frame.height
      }), frame);
    }
    function pointFromEvent(event) {
      const rect = screen.getBoundingClientRect();
      const width = screen.naturalWidth || loadedScreenWidth;
      const height = screen.naturalHeight || loadedScreenHeight;
      if (!(width > 0 && height > 0)) throw new Error("Wait for the first phone frame before tapping.");
      const scaleX = width / rect.width;
      const scaleY = height / rect.height;
      return {
        x: Math.round((event.clientX - rect.left) * scaleX),
        y: Math.round((event.clientY - rect.top) * scaleY),
        coordinateSpaceWidth: width,
        coordinateSpaceHeight: height,
      };
    }
    document.querySelectorAll('button[data-key]').forEach(button => {
      button.addEventListener('click', async () => {
        try {
          await onInput({ type: 'key', key: button.dataset.key });
        } catch (error) {
          setStatus(error.message || String(error));
        }
      });
    });
    document.getElementById('unlock').addEventListener('click', async () => {
      try {
        await mobileAction({ action: 'unlock', passcode: document.getElementById('passcode').value });
      } catch (error) {
        setStatus(error.message || String(error));
      }
    });
    document.getElementById('typeText').addEventListener('click', async () => {
      try {
        await onInput({ type: 'type', text: document.getElementById('text').value });
      } catch (error) {
        setStatus(error.message || String(error));
      }
    });
    const secureText = document.getElementById('secureText');
    const typeSecureText = document.getElementById('typeSecureText');
    async function submitSecureText() {
      if (typeSecureText.disabled) return;
      let text = secureText.value;
      secureText.value = '';
      if (!text) return;
      if (text.length > 32768) {
        text = '';
        setStatus('Secure input is too long');
        return;
      }
      typeSecureText.disabled = true;
      try {
        await onInput({ type: 'type', text, sensitive: true });
      } catch {
        setStatus('Secure input failed; inspect the phone before retrying');
      } finally {
        text = '';
        secureText.value = '';
        typeSecureText.disabled = false;
      }
    }
    typeSecureText.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      void submitSecureText();
    });
    secureText.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) void submitSecureText();
      }
    });
    secureText.addEventListener('keyup', event => event.stopPropagation());
    document.getElementById('tapElement').addEventListener('click', async () => {
      try {
        await mobileAction({ action: 'tap', selector: document.getElementById('selector').value, using: 'accessibility id' });
      } catch (error) {
        setStatus(error.message || String(error));
      }
    });
    if (screen) {
      let frameSequence = 0;
      // A slow capture must finish before a new URL replaces it.
      let frameLoading = !screen.complete || screen.naturalWidth === 0;
      let freshFramePending = false;
      let displayedFrameUrl = null;
      const refreshScreen = async (fresh = false) => {
        if (frameLoading) { freshFramePending ||= fresh; return; }
        frameLoading = true;
        frameSequence += 1;
        let nextUrl;
        try {
          const response = await fetch(streamUrl + '&frame=' + frameSequence + (fresh ? '&fresh=1' : ''), { cache: 'no-store' });
          if (!response.ok) throw new Error('Screen capture failed');
          nextUrl = URL.createObjectURL(await response.blob());
          const nextFrame = new Image();
          nextFrame.src = nextUrl;
          await nextFrame.decode();
          const previousUrl = displayedFrameUrl;
          displayedFrameUrl = nextUrl;
          screen.src = nextUrl;
          if (previousUrl) URL.revokeObjectURL(previousUrl);
        } catch {
          if (nextUrl) URL.revokeObjectURL(nextUrl);
          frameLoading = false;
          setStatus('Screen unavailable; retrying...');
          if (freshFramePending) { freshFramePending = false; requestFreshFrame(); }
        }
      };
      requestFreshFrame = () => refreshScreen(true);
      document.getElementById('refreshScreen').addEventListener('click', requestFreshFrame);
      screen.addEventListener('load', () => {
        frameLoading = false;
        if (screen.naturalWidth > 0 && screen.naturalHeight > 0) {
          loadedScreenWidth = screen.naturalWidth;
          loadedScreenHeight = screen.naturalHeight;
          // Retain intrinsic layout while the next frame URL is loading.
          screen.width = loadedScreenWidth;
          screen.height = loadedScreenHeight;
        }
        if (['Connecting screen...', 'Streaming', 'Screen unavailable; retrying...'].includes(statusEl.textContent)) setStatus('');
        if (freshFramePending) { freshFramePending = false; requestFreshFrame(); }
      });
      screen.addEventListener('error', () => {
        frameLoading = false;
        setStatus('Screen unavailable; retrying...');
        if (freshFramePending) { freshFramePending = false; requestFreshFrame(); }
      });
      // Background tabs may throttle timers; explicit refresh/input still
      // captures a new device frame instead of presenting the previous one.
      window.setInterval(refreshScreen, ${Math.max(125, Math.round(1000 / fps))});
      // Keep the rendered bounds independent of a frame's temporary intrinsic size.
      const fitScreen = () => {
        if (!(loadedScreenWidth > 0 && loadedScreenHeight > 0)) return;
        const area = screen.parentElement;
        const scale = Math.min((area.clientWidth - 16) / loadedScreenWidth, (area.clientHeight - 16) / loadedScreenHeight);
        if (!(scale > 0)) return;
        screen.style.width = Math.floor(loadedScreenWidth * scale) + 'px';
        screen.style.height = Math.floor(loadedScreenHeight * scale) + 'px';
      };
      screen.addEventListener('load', fitScreen);
      new ResizeObserver(fitScreen).observe(screen.parentElement);
      let pointerStart = null;
      screen.addEventListener('pointerdown', event => {
        if (event.button !== 0 || pointerStart) return;
        event.preventDefault();
        try {
          pointerStart = { id: event.pointerId, point: pointFromEvent(event), clientX: event.clientX, clientY: event.clientY, at: performance.now() };
          screen.setPointerCapture(event.pointerId);
        } catch (error) { setStatus(error.message || String(error)); }
      });
      screen.addEventListener('pointercancel', () => { pointerStart = null; });
      screen.addEventListener('pointerup', async event => {
        const start = pointerStart;
        if (!start || start.id !== event.pointerId) return;
        pointerStart = null;
        event.preventDefault();
        if (screen.hasPointerCapture(event.pointerId)) screen.releasePointerCapture(event.pointerId);
        try {
          const end = pointFromEvent(event);
          if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 8) {
            await onInput({ type: 'click', x: start.point.x, y: start.point.y });
          } else {
            await onInput({ type: 'drag', fromX: start.point.x, fromY: start.point.y, toX: end.x, toY: end.y },
              { duration: Math.max(0.15, Math.min(1.5, (performance.now() - start.at) / 1000)) });
          }
        } catch (error) { setStatus(error.message || String(error)); }
      });
      let scrolling = false;
      screen.addEventListener('wheel', async event => {
        event.preventDefault();
        if (scrolling || !event.deltaY) return;
        scrolling = true;
        const width = loadedScreenWidth, height = loadedScreenHeight;
        try {
          if (!(width > 0 && height > 0)) throw new Error('Wait for a phone frame before scrolling.');
          const down = event.deltaY > 0;
          await onInput({ type: 'scroll', x: width / 2, y: height * (down ? 0.75 : 0.3),
            deltaY: height * (down ? 0.45 : -0.45) }, { duration: 0.35 });
        } catch (error) { setStatus(error.message || String(error)); }
        finally { scrolling = false; }
      }, { passive: false });
    }
    window.addEventListener('keydown', async event => {
      if (event.target && ['INPUT', 'TEXTAREA'].includes(event.target.tagName)) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      // Backspace is a named browser key, not a printable character. Forward
      // its W3C key code through the same protected, ordered focused input.
      if (['Backspace', 'Enter', 'Tab'].includes(event.key) || event.key.length === 1) {
        event.preventDefault();
        try {
          await onInput({ type: 'key', key: event.key });
        } catch (error) {
          setStatus(error.message || String(error));
        }
      }
    });
    setStatus(streamUrl ? '' : 'No iPhone found');
  </script>
</body>
</html>`
  );
}

async function installAppUnlocked(payload) {
  const { udid, appPath } = payload;
  if (!udid) throw new Error('Missing udid');
  if (!appPath) throw new Error('Missing appPath');
  if (!fs.existsSync(appPath)) throw new Error(`App path does not exist on host: ${appPath}`);
  const targetApp = await readBundleMetadata(appPath);
  const bundleId = targetApp.bundleId;
  console.log(
    `[host-ios-device-bridge] Installing ${bundleId || appPath} build ${
      targetApp.build || 'unknown'
    } to ${udid}`
  );
  if (hasDevicectl()) {
    const result = await run(
      '/usr/bin/xcrun',
      ['devicectl', 'device', 'install', 'app', '--device', udid, appPath],
      { timeoutMs: INSTALL_TIMEOUT_MS }
    );
    if (result.code === 0 || (!hasIdeviceinstaller() && !hasPymobiledevice3())) {
      const installedApp = bundleId ? await getInstalledAppInfo(udid, bundleId) : null;
      return {
        ...resultPayload(result),
        backend: 'devicectl-install',
        bundleId,
        targetApp,
        installedApp,
        verified: installedAppMatchesTarget(installedApp, targetApp),
      };
    }
    console.warn(
      `[host-ios-device-bridge] devicectl install failed for ${bundleId}; trying fallback installer.`
    );
  } else {
    console.warn(
      '[host-ios-device-bridge] devicectl is unavailable on this host; using fallback installer.'
    );
  }
  if (hasIdeviceinstaller()) {
    await killStaleIdeviceinstallerForDevice(udid);
    const ipaPath = await packageIpaFromApp(appPath);
    if (bundleId) {
      await pressHidButtonBestEffort(udid, 'home').catch(() => null);
      await sleep(1000);
    }
    const ideviceResult = await run(
      ideviceinstallerBin,
      ['-u', udid, bundleId ? 'upgrade' : 'install', ipaPath],
      { timeoutMs: FALLBACK_INSTALL_TIMEOUT_MS }
    );
    const installedApp = bundleId ? await getInstalledAppInfo(udid, bundleId) : null;
    if (ideviceResult.code === 0 || installedAppMatchesTarget(installedApp, targetApp)) {
      return {
        ...resultPayload(ideviceResult),
        ok: installedAppMatchesTarget(installedApp, targetApp),
        backend: 'ideviceinstaller-upgrade',
        bundleId,
        targetApp,
        installedApp,
        verified: installedAppMatchesTarget(installedApp, targetApp),
      };
    }
    console.warn(
      `[host-ios-device-bridge] ideviceinstaller failed for ${bundleId}; trying pymobiledevice3 fallback.`
    );
  }
  if (!ALLOW_NON_PRESERVING_INSTALL_FALLBACK) {
    return {
      ok: false,
      backend: 'install-fallback-disabled',
      bundleId,
      error:
        'Host app install failed and the non-preserving pymobiledevice3 install fallback is disabled. ' +
        'Set AGLIT_IOS_ALLOW_NON_PRESERVING_INSTALL_FALLBACK=1 only when replacing app data is acceptable.',
    };
  }
  const pmdResult = await runPymobiledevice3(['apps', 'install', appPath, '--udid', udid], {
    timeoutMs: FALLBACK_INSTALL_TIMEOUT_MS,
  });
  const installedApp = await getInstalledAppInfo(udid, bundleId);
  if (pmdResult.code !== 0) {
    if (installedAppMatchesTarget(installedApp, targetApp)) {
      return {
        ok: true,
        backend: 'pymobiledevice3-apps-install-verified-after-error',
        bundleId,
        targetApp,
        installedApp,
        installResult: resultPayload(pmdResult),
      };
    }
  }
  return {
    ...resultPayload(pmdResult),
    backend: 'pymobiledevice3-apps-install',
    bundleId,
    targetApp,
    installedApp,
    verified: installedAppMatchesTarget(installedApp, targetApp),
  };
}

async function installApp(payload) {
  if (!payload?.udid) throw new Error('Missing udid');
  return await runDeviceOperation(payload.udid, async () => installAppUnlocked(payload));
}

async function installedAppStatusFromUrl(url) {
  const udid = url.searchParams.get('udid');
  const bundleId = url.searchParams.get('bundleId') || 'ai.aglit.mobile';
  const expectedVersion = url.searchParams.get('expectedVersion') || '';
  const expectedBuild = url.searchParams.get('expectedBuild') || '';
  if (!udid) {
    throw new Error('Missing udid');
  }
  const installedApp = await getInstalledAppInfo(udid, bundleId);
  const targetApp = { bundleId, version: expectedVersion, build: expectedBuild };
  return {
    ok: !!installedApp,
    bundleId,
    targetApp,
    installedApp,
    verified: installedAppMatchesTarget(installedApp, targetApp),
  };
}

async function installUploadedApp(req, url) {
  const udid = url.searchParams.get('udid');
  const bundleName = url.searchParams.get('bundleName') || 'AglitAI.app';
  if (!udid) {
    throw new Error('Missing udid');
  }
  if (!bundleName.endsWith('.app') || bundleName.includes('/')) {
    throw new Error('Invalid bundleName');
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-install-'));
  const archivePath = path.join(workDir, 'app.tgz');
  await pipeToFile(req, archivePath);
  console.log(
    `[host-ios-device-bridge] Received install archive ${archivePath} for ${udid} (${bundleName})`
  );

  const unpackResult = await run('/usr/bin/tar', ['-xzf', archivePath, '-C', workDir]);
  if (unpackResult.code !== 0) {
    return {
      ok: false,
      error: unpackResult.stderr.trim() || 'Failed to unpack uploaded app archive',
    };
  }

  const appPath = path.join(workDir, bundleName);
  if (!fs.existsSync(appPath)) {
    return {
      ok: false,
      error: `Uploaded archive did not contain ${bundleName}`,
    };
  }

  return await installApp({ udid, appPath });
}

async function launchAppUnlocked(payload, deadline) {
  const { udid, bundleId } = payload;
  const payloadUrl =
    typeof payload.payloadUrl === 'string' && payload.payloadUrl.trim()
      ? payload.payloadUrl.trim()
      : '';
  const launchArguments = Array.isArray(payload.arguments)
    ? payload.arguments.map(value => String(value))
    : [''];
  const launchEnv =
    payload.env && typeof payload.env === 'object' && !Array.isArray(payload.env)
      ? Object.entries(payload.env)
          .filter(([key, value]) => key && value != null)
          .map(([key, value]) => `${key}=${String(value)}`)
      : [];
  if (!udid) throw new Error('Missing udid');
  if (!bundleId) throw new Error('Missing bundleId');
  // A deliberate dev-client URL launch may replace its automation target.
  // Ordinary foregrounding must preserve the reusable control session.
  const staleWdaRunner = wdaRunnerByUdid.get(udid);
  if (payloadUrl && staleWdaRunner) {
    await stopWdaRunner(udid, staleWdaRunner);
  }
  if (payloadUrl) {
    const result = await run(
      '/usr/bin/xcrun',
      [
        'devicectl',
        'device',
        'process',
        'launch',
        '--device',
        udid,
        '--terminate-existing',
        '--payload-url',
        payloadUrl,
        ...(launchEnv.length
          ? [
              '--environment-variables',
              JSON.stringify(
                Object.fromEntries(
                  launchEnv.map(entry => {
                    const separatorIndex = entry.indexOf('=');
                    return [entry.slice(0, separatorIndex), entry.slice(separatorIndex + 1)];
                  })
                )
              ),
            ]
          : []),
        bundleId,
        ...(launchArguments.length ? launchArguments : []),
      ],
      { timeoutMs: deadline.remaining() }
    );
    if (result.code === 0) {
      return {
        ...resultPayload(result),
        backend: 'devicectl-payload-url-launch',
      };
    }
    if (hasPymobiledevice3()) {
      const initialUrl =
        payload.env && typeof payload.env === 'object'
          ? String(payload.env.AGLIT_EXPO_INITIAL_URL || '')
          : '';
      const coreDeviceArgs = ['developer', 'core-device', 'launch-application'];
      for (const envValue of launchEnv) {
        coreDeviceArgs.push('--env', envValue);
      }
      coreDeviceArgs.push(
        '--tunnel',
        udid,
        bundleId,
        ...(launchArguments.length ? launchArguments : [''])
      );
      const coreDeviceResult = await runPymobiledevice3(coreDeviceArgs, {
        timeoutMs: deadline.remaining(),
      });
      if (coreDeviceResult.code === 0 && initialUrl) {
        return {
          ...resultPayload(coreDeviceResult),
          backend: 'pymobiledevice3-core-device-expo-dev-client',
          launchArgumentsApplied: true,
        };
      }
      const wdaResult = await runWdaAction(udid, {
        action: initialUrl ? 'openExpoDevClient' : 'openUrl',
        url: initialUrl || payloadUrl,
        payloadUrl,
        bundleId,
        authorizeXCTest: payload.authorizeXCTest,
        passcode: payload.passcode,
        timeoutMs: Math.min(deadline.remaining(), WDA_TIMEOUT_MS),
        keepSession: initialUrl.length > 0,
      });
      if (wdaResult.ok) {
        return {
          ...wdaResult,
          backend: initialUrl
            ? 'pymobiledevice3-wda-expo-dev-client'
            : 'pymobiledevice3-wda-open-url',
          devicectlAttempt: resultPayload(result),
          coreDeviceAttempt: resultPayload(coreDeviceResult),
        };
      }
      return {
        ok: false,
        backend: 'payload-url-launch-failed',
        error:
          wdaResult.error ||
          wdaResult.stderr?.trim() ||
          result.stderr.trim() ||
          'Unable to open the requested iPhone URL',
        devicectlAttempt: resultPayload(result),
        coreDeviceAttempt: resultPayload(coreDeviceResult),
        wdaAttempt: wdaResult,
      };
    }
    return {
      ...resultPayload(result),
      ok: false,
      backend: 'devicectl-payload-url-launch',
    };
  }
  if (hasPymobiledevice3()) {
    // CoreDevice defaults to killing the existing process. Ordinary launch is
    // foreground/activate; preserving it is essential for lifecycle and drafts.
    const coreDeviceArgs = ['developer', 'core-device', 'launch-application'];
    if (!payload.restart) coreDeviceArgs.push('--no-kill-existing');
    for (const envValue of launchEnv) {
      coreDeviceArgs.push('--env', envValue);
    }
    coreDeviceArgs.push(
      '--tunnel',
      udid,
      bundleId,
      ...(launchArguments.length ? launchArguments : [''])
    );
    const coreDeviceResult = await runPymobiledevice3(coreDeviceArgs, {
      timeoutMs: deadline.remaining(),
    });
    const coreDevicePayload = resultPayload(coreDeviceResult);
    if (coreDevicePayload.ok) {
      return {
        ...coreDevicePayload,
        backend: 'pymobiledevice3-core-device-launch-application',
      };
    }
    const coreDeviceOutput = `${coreDeviceResult.stdout || ''}\n${coreDeviceResult.stderr || ''}`;
    if (
      /Locked|could not be unlocked/i.test(coreDeviceOutput) ||
      isDisconnectedOutput(coreDeviceOutput)
    ) {
      return {
        ...resultPayload(coreDeviceResult),
        backend: 'pymobiledevice3-core-device-launch-application',
        error:
          coreDeviceResult.stderr.trim() ||
          coreDeviceResult.stdout.trim() ||
          'CoreDevice launch failed',
      };
    }
  }

  const result = await run(
    '/usr/bin/xcrun',
    [
      'devicectl',
      'device',
      'process',
      'launch',
      '--device',
      udid,
      bundleId,
      ...(launchArguments.length ? launchArguments : []),
    ],
    { timeoutMs: deadline.remaining() }
  );
  if (result.code === 0 || !hasPymobiledevice3()) {
    return resultPayload(result);
  }
  if (deadline.expired()) {
    return { ok: false, error: `iPhone launch timed out after ${LAUNCH_TIMEOUT_MS}ms` };
  }
  await mountDeveloperImage(udid, deadline.remaining());
  const dvtArgs = ['developer', 'dvt', 'launch'];
  for (const envValue of launchEnv) {
    dvtArgs.push('--env', envValue);
  }
  dvtArgs.push('--udid', udid, bundleId);
  const pmdResult = await runPymobiledevice3(dvtArgs, {
    timeoutMs: deadline.remaining(),
  });
  return resultPayload(pmdResult);
}

async function launchApp(payload) {
  if (!payload.udid) throw new Error('Missing udid');
  const deadline = createDeadline(LAUNCH_TIMEOUT_MS);
  return await runDeviceOperation(payload.udid, async () => {
    if (deadline.expired()) {
      return { ok: false, error: `iPhone launch timed out after ${LAUNCH_TIMEOUT_MS}ms` };
    }
    if (payload.payloadUrl) {
      await appiumIphoneBackend.invalidate(payload.udid, {
        resetProxy: true,
        timeoutMs: Math.min(5_000, deadline.remaining()),
      });
    }
    if (deadline.expired()) {
      return { ok: false, error: `iPhone launch timed out after ${LAUNCH_TIMEOUT_MS}ms` };
    }
    return await launchAppUnlocked(payload, deadline);
  }, { timeoutMs: deadline.remaining() });
}

const APPIUM_INTERACTIVE_ACTIONS = new Set([
  'tap',
  'type',
  'set-value',
  'setValue',
  'source',
  'swipe',
  'drag',
  'press',
  'pinch',
  'set-orientation',
  'setOrientation',
]);

async function executeAppiumInteractiveAction(payload, deadline) {
  const execute = async args => {
    if (deadline?.expired()) throw new Error(`iPhone ${payload.action} deadline expired; no further input was sent`);
    return await appiumIphoneBackend.execute(payload.udid, {
      ...args, timeoutMs: deadline?.remaining() || payload.timeoutMs,
    });
  };
  const { udid, action } = payload;
  if (!APPIUM_INTERACTIVE_ACTIONS.has(action)) return null;
  const buttonOnly = action === 'press' && (payload.x === undefined || payload.y === undefined) &&
    /^(lock|power|sleep|volume[-_]up|volume[-_]down|mute|siri)$/i.test(String(payload.button || '').trim());
  if (payload.allowXctest !== true && !buttonOnly && await usesCoreDeviceTouch(udid)) {
    const request = touchRequest(payload);
    if (request) return await iphoneTouch.send(udid, request, deadline?.remaining() || 25_000);
    if (!appiumIphoneBackend.sessions.has(udid)) {
      return { ok: false, backend: 'coredevice-touch', error: `iPhone ${action} needs XCTest, which asks for the iPhone passcode. ` +
        'Use a screenshot and coordinates, or set allowXctest when someone can approve it on the phone.' };
    }
  }
  if (payload.allowXctest === true) iphoneTouch.close(udid);
  try {
    if (action === 'tap') {
      if (typeof payload.selector === 'string' && payload.selector.trim()) {
        return await execute({
          action: 'tap',
          selector: payload.selector.trim(),
          using: payload.using || 'accessibility id',
          bundleId: payload.bundleId,
        });
      }
      const point =
        payload.coordinatesArePoints === true
          ? { x: Math.round(Number(payload.x)), y: Math.round(Number(payload.y)) }
          : await toWdaPointCoordinates(
              udid,
              payload.x,
              payload.y,
              payload.coordinateSpaceWidth,
              payload.coordinateSpaceHeight
            );
      return await execute({
        action: 'tap',
        x: point.x,
        y: point.y,
        bundleId: payload.bundleId,
      });
    }
    if (action === 'swipe' || action === 'drag') {
      // Failures are intentionally not cached across requests: probing again
      // within this gesture adds latency and can map its endpoints differently.
      const display = await getInputDisplayInfo(udid);
      const start = await toWdaPointCoordinates(
        udid,
        payload.startX,
        payload.startY,
        payload.coordinateSpaceWidth,
        payload.coordinateSpaceHeight,
        display
      );
      const end = await toWdaPointCoordinates(
        udid,
        payload.endX,
        payload.endY,
        payload.coordinateSpaceWidth,
        payload.coordinateSpaceHeight,
        display
      );
      return await execute({
        action: 'swipe',
        x: start.x,
        y: start.y,
        endX: end.x,
        endY: end.y,
        duration: Number(payload.duration ?? 0.2),
        bundleId: payload.bundleId,
      });
    }
    if (action === 'press') {
      if (payload.x === undefined || payload.y === undefined) {
        const normalizedButton = String(payload.button || 'home')
          .trim()
          .toLowerCase();
        if (normalizedButton === 'keyboard-dismiss') {
          return await execute({
            action: 'hideKeyboard',
            bundleId: payload.bundleId,
          });
        }
        const hidButtonMap = {
          home: 'home',
          lock: 'lock',
          power: 'lock',
          sleep: 'lock',
          'volume-up': 'volume-up',
          volume_up: 'volume-up',
          'volume-down': 'volume-down',
          volume_down: 'volume-down',
          mute: 'mute',
          siri: 'siri',
        };
        const hidButton = hidButtonMap[normalizedButton];
        // Face ID phones can acknowledge legacy Home HID without navigating.
        // Use the persistent native session's system transition for Home.
        if (hidButton && normalizedButton !== 'home') {
          const hid = await pressHidButtonBestEffort(udid, hidButton);
          if (hid.ok) return hid;
        }
        const keyMap = {
          home: 'HOME',
          'volume-up': 'VOLUME_UP',
          volume_up: 'VOLUME_UP',
          'volume-down': 'VOLUME_DOWN',
          volume_down: 'VOLUME_DOWN',
          up: 'UP',
          down: 'DOWN',
          left: 'LEFT',
          right: 'RIGHT',
          menu: 'MENU',
          select: 'SELECT',
          'play-pause': 'PLAY_PAUSE',
        };
        const key = keyMap[normalizedButton];
        if (!key) {
          throw new Error(
            hidButton
              ? `iPhone HID ${normalizedButton} failed`
              : `Unsupported Appium iPhone button: ${payload.button}`
          );
        }
        return await execute({
          action: 'key',
          key,
          bundleId: payload.bundleId,
        });
      }
      const point = await toWdaPointCoordinates(
        udid,
        payload.x,
        payload.y,
        payload.coordinateSpaceWidth,
        payload.coordinateSpaceHeight
      );
      return await execute({
        action: 'longPress',
        x: point.x,
        y: point.y,
        duration: payload.duration,
        bundleId: payload.bundleId,
      });
    }
    if (action === 'pinch') {
      const center = await toWdaPointCoordinates(
        udid,
        payload.centerX,
        payload.centerY,
        payload.coordinateSpaceWidth,
        payload.coordinateSpaceHeight
      );
      const startDistance = Number(payload.startDistance ?? 40);
      const endDistance = Number(payload.endDistance ?? 140);
      if (!(startDistance > 0) || !(endDistance > 0)) {
        throw new Error('pinch distances must be positive');
      }
      return await execute({
        action: 'pinch',
        x: center.x,
        y: center.y,
        scale: endDistance / startDistance,
        duration: payload.duration,
        bundleId: payload.bundleId,
      });
    }
    if (action === 'set-orientation' || action === 'setOrientation') {
      return await execute({
        action: 'orientation',
        orientation: String(payload.orientation || '')
          .trim()
          .toUpperCase(),
        bundleId: payload.bundleId,
      });
    }
    if (action === 'set-value' || action === 'setValue') {
      return await execute({
        action: 'setValue',
        selector: payload.selector,
        using: payload.using,
        text: String(payload.text || ''),
        bundleId: payload.bundleId,
      });
    }
    return await execute({
      action,
      text: payload.text,
      bundleId: payload.bundleId,
    });
  } catch (error) {
    return {
      ok: false,
      backend: 'appium-mcp',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function mobileActionUnlocked(payload, deadline) {
  const { udid, action } = payload;
  if (!udid) throw new Error('Missing udid');
  if (!action) throw new Error('Missing action');
  if (!hasPymobiledevice3()) {
    return { ok: false, error: 'pymobiledevice3 is not available' };
  }
  if (action === 'lock') {
    return await pressHidButtonBestEffort(udid, 'lock');
  }

  if (action === 'wake') {
    return await wakeDevice(udid);
  }

  if (action === 'rotate') {
    const direction = String(payload.direction || 'left')
      .trim()
      .toLowerCase();
    if (direction !== 'left' && direction !== 'right') {
      return { ok: false, error: 'rotate direction must be left or right' };
    }
    if (await usesCoreDeviceTouch(udid)) {
      const rotated = await run('/usr/bin/xcrun',
        ['devicectl', 'device', 'orientation', 'rotate', '--device', udid, direction], { timeoutMs: 15_000 });
      return { ...resultPayload(rotated), backend: 'coredevice-rotate', direction };
    }
    const result = await runPymobiledevice3(
      ['developer', 'core-device', 'rotate', '--tunnel', udid, direction],
      { timeoutMs: Math.min(LAUNCH_TIMEOUT_MS, 30_000) }
    );
    let rotation = null;
    try {
      rotation = JSON.parse(result.stdout || 'null');
    } catch {
      // Preserve the command output below when an older pymobiledevice3 build
      // does not emit JSON.
    }
    return {
      ...resultPayload(result),
      backend: 'pymobiledevice3-core-device-rotate',
      direction,
      rotation,
    };
  }

  if (action === 'unlock' || action === 'unlock-passcode') {
    return await unlockWithPasscode(
      udid,
      String(payload.passcode || process.env.AGLIT_IOS_DEVICE_PASSCODE || ''),
      typeof payload.bundleId === 'string' ? payload.bundleId : ''
    );
  }

  const appiumResult = await executeAppiumInteractiveAction(payload, deadline);
  if (appiumResult) return appiumResult;

  return { ok: false, error: `Unsupported mobile action: ${action}` };
}

async function mobileAction(payload) {
  if (!payload.udid) throw new Error('Missing udid');
  const requestedEmailCodeWaitMs = Math.max(
    30_000,
    Math.min(900_000, Number(payload.codeWaitSeconds || 900) * 1000)
  );
  const operationTimeoutMs =
    payload.action === 'complete-email-login-wait' || payload.action === 'completeEmailLoginWait'
      ? requestedEmailCodeWaitMs + 90_000
      : (payload.action === 'verify-email-code' || payload.action === 'verifyEmailCode') &&
          payload.targetUrl
        ? 120_000
        : 25_000;
  const deadline = createDeadline(operationTimeoutMs);
  // Launch, capture, and input all use the same physical usbmux/CoreDevice
  // transport. Serialize them through one per-device gate.
  return await runDeviceOperation(payload.udid, async () => {
    if (deadline.expired()) throw new Error(`iPhone ${payload.action} expired waiting for the device; no input was sent`);
    activeMobileActionUdids.add(payload.udid);
    try {
      // The subprocess helpers own their deadlines, terminate their child
      // process trees, and wait for exit. An outer Promise.race would release
      // this gate while the device operation kept running.
      return await mobileActionUnlocked({ ...payload, timeoutMs: deadline.remaining() }, deadline);
    } finally {
      activeMobileActionUdids.delete(payload.udid);
    }
  }, { timeoutMs: deadline.remaining() });
}

function checkAuth(req) {
  if (!token) {
    return true;
  }
  const auth = req.headers.authorization || '';
  const headerToken = req.headers['x-aglit-ios-bridge-token'] || '';
  return auth === `Bearer ${token}` || headerToken === token;
}

function mcpManifest() {
  return {
    name: 'aglit-host-ios-device',
    transport: 'http-json',
    resources: ['iphone://devices', 'iphone://screen/current', 'iphone://control'],
    tools: [
      'iphone_list_devices',
      'iphone_get_status',
      'iphone_take_screenshot',
      'iphone_stream_screen',
      'iphone_open_control_page',
      'iphone_install_app',
      'iphone_launch_app',
      'iphone_mobile_action',
      'iphone_start_metro_proxy',
    ],
    notes: [
      'This bridge should run on the physical host that owns the USB iPhone.',
      'Screen streaming is available as an MJPEG fallback at /stream.mjpeg.',
      'A browser-friendly control surface is available at /control and can be streamed through the existing browser live-stream stack.',
      'Lock/wake can use CoreDevice hardware-button HID without WebDriverAgent.',
      'Interactive screenshots, source, touch, gestures, orientation, hardware keys, and text entry use one persistent Appium MCP session with no per-action fallback.',
      'The installed WebDriverAgent is launched only to bootstrap Appium on hosts without full Xcode.',
      'The host can expose a VM Metro server to the physical iPhone through /metro-proxy/start for USB-connected dev-client QA.',
      'Expose to a VM only on a host-only interface and with AGLIT_HOST_IOS_BRIDGE_TOKEN set.',
    ],
  };
}

const simulatorBridge = require('./host-ios-simulators');
const simulatorsOnly = process.env.AGLIT_HOST_IOS_SIMULATORS_ONLY === '1';
const simulatorGuest = process.env.AGLIT_HOST_IOS_BRIDGE_GUEST_ADDRESS;
if (simulatorGuest && !simulatorsOnly) throw new Error('Guest simulator scope requires a simulator-only bridge');
const guestScope = simulatorBridge.simulatorGuestScope({
  bind: configuredBindHost,
  guest: simulatorGuest,
  token,
  simulatorIds: process.env.AGLIT_IOS_SIMULATOR_ALLOWED_UDIDS,
});
if (simulatorsOnly && !guestScope && !isLoopbackBind(configuredBindHost)) {
  throw new Error('The simulator-only bridge requires loopback or its admitted original guest');
}
const server = http.createServer(async (req, res) => {
  // A tool soft-timeout may close its socket while a bounded physical-device
  // operation is still finishing. Never let that expected disconnect crash the
  // LaunchAgent or discard the persistent WDA/XCTest session.
  req.on('error', () => {});
  res.on('error', error => {
    if (error?.code !== 'ECONNRESET' && error?.code !== 'EPIPE') {
      console.warn('[host-ios-device-bridge] Response socket error:', error);
    }
  });
  try {
    if (guestScope && req.socket.remoteAddress !== guestScope.guest) {
      sendJson(res, 403, { ok: false, error: 'Original simulator guest required' });
      return;
    }
    if (req.method === 'OPTIONS') {
      writeCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    if (!checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/simulators') {
      sendJson(res, 200, await simulatorBridge.listSimulators(undefined, guestScope?.allowedUdids));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/simulator/screenshot') {
      sendJson(res, 200, await simulatorBridge.screenshot(await readJson(req), undefined, guestScope?.allowedUdids));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/simulator/action') {
      sendJson(res, 200, await simulatorBridge.action(await readJson(req), undefined, guestScope?.allowedUdids));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (simulatorsOnly) {
      sendJson(res, req.method === 'GET' && url.pathname === '/devices' ? 200 : 503,
        req.method === 'GET' && url.pathname === '/devices'
          ? { ok: true, devices: [] } : { ok: false, error: 'Physical iPhone support is not installed on this simulator-only bridge' });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/mcp/manifest') {
      sendJson(res, 200, mcpManifest());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/devices') {
      const inventory = await listDevices();
      if (url.searchParams.get('includeControl') === '1' && inventory.ok) {
        const tunnels = await readPymobiledeviceTunnelMap();
        await Promise.all(inventory.devices.map(async device => {
          if (!exactUsbDeveloperTunnel(tunnels, device.udid)) {
            device.controlState = 'tunnel-unavailable';
            return;
          }
          const control = await checkControlReadiness(device.udid);
          device.controlState = control.state;
        }));
      }
      sendJson(res, 200, inventory);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/status') {
      const deviceList = await listDevices();
      sendJson(res, 200, {
        ok: true,
        bindHost,
        configuredBindHost,
        port,
        capabilities: await getCapabilities(deviceList.devices),
        appium: appiumIphoneBackend.status(),
        devices: deviceList.devices,
        deviceDiagnostics: deviceList.diagnostics,
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/installed-app') {
      sendJson(res, 200, await installedAppStatusFromUrl(url));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/screenshot') {
      sendJson(res, 200, await screenshot(await readJson(req)));
      return;
    }
    if (req.method === iphoneVideoOperation.method && url.pathname === iphoneVideoOperation.path) {
      streamNativeIphoneVideo(req, res, url);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/stream.mjpeg') {
      await streamMjpeg(req, res, url);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/screen.png') {
      await screenPng(res, url);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/control') {
      await controlPage(res, url);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/install') {
      sendJson(res, 200, await installApp(await readJson(req)));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/install-archive') {
      sendJson(res, 200, await installUploadedApp(req, url));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/launch') {
      sendJson(res, 200, await launchApp(await readJson(req)));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/mobile-action') {
      const payload = await readJson(req);
      const inputDebugId = payload.action === 'tap' && typeof payload.inputDebugId === 'string' &&
        /^(?:click|mouseUp)-[a-z0-9]{1,16}-\d{1,16}$/.test(payload.inputDebugId)
        ? payload.inputDebugId
        : null;
      if (inputDebugId) console.info('[host-ios-device-bridge] Tap received', { inputDebugId });
      let result;
      try {
        result = await mobileAction(payload);
      } catch (error) {
        if (inputDebugId) console.info('[host-ios-device-bridge] Tap failed', { inputDebugId });
        throw error;
      }
      if (inputDebugId) {
        console.info('[host-ios-device-bridge] Tap finished', {
          inputDebugId,
          ok: result.ok === true && !result.error,
        });
      }
      sendJson(res, 200, result);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/mobile-action-code') {
      const payload = await readJson(req);
      const code = String(payload.code || '').trim();
      if (!/^\d{6}$/.test(code)) {
        sendJson(res, 400, { ok: false, error: 'code must be exactly 6 digits' });
        return;
      }
      fs.writeFileSync(emailCodePathForRequest(payload.requestId), code, { mode: 0o600 });
      sendJson(res, 200, { ok: true, accepted: true });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/metro-proxy/start') {
      sendJson(res, 200, await startMetroProxy(await readJson(req)));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/metro-proxy/list') {
      sendJson(res, 200, listMetroProxies());
      return;
    }
    if (req.method === 'POST' && url.pathname === '/metro-proxy/stop') {
      sendJson(res, 200, await stopMetroProxy(await readJson(req)));
      return;
    }

    sendJson(res, 404, { ok: false, error: `No route for ${req.method} ${url.pathname}` });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || String(error) });
  }
});

server.on('clientError', (_error, socket) => {
  if (!socket.destroyed) socket.destroy();
});

let listenStarted = false;
let listenRetryTimer = null;

function startListening() {
  if (listenStarted) {
    return;
  }
  server.listen(port, bindHost);
}

server.on('listening', () => {
  listenStarted = true;
  if (listenRetryTimer) {
    clearTimeout(listenRetryTimer);
    listenRetryTimer = null;
  }
  console.log(`[host-ios-device-bridge] Listening on http://${bindHost}:${port}`);
  if (token) {
    console.log('[host-ios-device-bridge] Token authentication enabled.');
  }
  if (process.env.AGLIT_IOS_VIDEO_CAPTURE_BINDINGS_JSON) retainUsbDiscovery();
  if (!simulatorsOnly) void restoreMetroProxyConfigurations();
  // Registration, live video and bridge restarts must not raise Apple's
  // authorization prompt. The first explicit control action owns driver startup.
});

server.on('error', error => {
  if (listenStarted || !['EADDRNOTAVAIL', 'EADDRINUSE'].includes(error?.code)) {
    throw error;
  }
  if (error.code === 'EADDRNOTAVAIL' && !guestScope && !isLoopbackBind(bindHost)) {
    const previousBindHost = bindHost;
    bindHost = '127.0.0.1';
    console.warn(
      `[host-ios-device-bridge] Bind host ${previousBindHost} is not assigned; falling back to http://${bindHost}:${port}.`
    );
  }
  const retryMs = Math.max(LISTEN_RETRY_MS, 1000);
  console.warn(
    `[host-ios-device-bridge] Unable to listen on http://${bindHost}:${port} (${error.code}); retrying in ${retryMs}ms.`
  );
  if (!listenRetryTimer) {
    listenRetryTimer = setTimeout(() => {
      listenRetryTimer = null;
      startListening();
    }, retryMs);
  }
});

startListening();
