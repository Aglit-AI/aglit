#!/usr/bin/env node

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
const os = require('node:os');
const path = require('node:path');
const { URL } = require('node:url');

const DEFAULT_PORT = 51873;
const bindHost = process.env.AGLIT_HOST_IOS_BRIDGE_BIND || '127.0.0.1';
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
const WDA_TIMEOUT_MS = Number.parseInt(process.env.AGLIT_IOS_WDA_TIMEOUT_MS || '8000', 10);
const WDA_RUNNER_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_WDA_RUNNER_TIMEOUT_MS || '30000',
  10
);
const WDA_XCTRUNNER_BUNDLE_ID =
  process.env.AGLIT_IOS_WDA_XCTRUNNER_BUNDLE_ID || 'ai.aglit.WebDriverAgentRunner.xctrunner';
const CORE_DEVICE_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_CORE_DEVICE_TIMEOUT_MS || '6000',
  10
);
const HID_TIMEOUT_MS = Number.parseInt(process.env.AGLIT_IOS_HID_TIMEOUT_MS || '2500', 10);
const CHILD_KILL_GRACE_MS = Number.parseInt(
  process.env.AGLIT_IOS_CHILD_KILL_GRACE_MS || '1500',
  10
);
const SCREENSHOT_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_SCREENSHOT_TIMEOUT_MS || '12000',
  10
);
const INSTALL_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_INSTALL_TIMEOUT_MS || '180000',
  10
);
const LAUNCH_TIMEOUT_MS = Number.parseInt(process.env.AGLIT_IOS_LAUNCH_TIMEOUT_MS || '25000', 10);
const STREAM_FIRST_FRAME_TIMEOUT_MS = Number.parseInt(
  process.env.AGLIT_IOS_STREAM_FIRST_FRAME_TIMEOUT_MS || '25000',
  10
);
const SCREENSHOT_CACHE_DIR =
  process.env.AGLIT_IOS_SCREENSHOT_CACHE_DIR ||
  path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI', 'host-ios-bridge', 'cache');
const SCREENSHOT_STREAM_CACHE_TTL_MS = Number.parseInt(
  process.env.AGLIT_IOS_SCREENSHOT_STREAM_CACHE_TTL_MS || '30000',
  10
);

const screenshotCacheByUdid = new Map();
const screenshotRefreshByUdid = new Map();

const isLoopbackBind = ['127.0.0.1', '::1', 'localhost'].includes(bindHost);
const isTartHostOnlyBind = bindHost === '192.168.64.1';
if (!isLoopbackBind && !isTartHostOnlyBind && !token) {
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
  const body = JSON.stringify(payload, null, 2);
  writeCorsHeaders(res);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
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
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const output = fs.createWriteStream(outputPath, { flags: 'wx' });
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        output.destroy();
        req.destroy(new Error('Upload too large'));
      }
    });
    req.on('error', reject);
    output.on('error', reject);
    output.on('finish', () => resolve(bytes));
    req.pipe(output);
  });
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
            killTimer = setTimeout(() => signalChildTree(child, 'SIGKILL'), CHILD_KILL_GRACE_MS);
            settle({ code: 124, signal: 'SIGTERM', stdout, stderr });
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

async function runPymobiledevice3(args, options = {}) {
  return await run(pymobiledevice3Bin, args, options);
}

function resultPayload(result) {
  const combinedOutput = `${result.stdout || ''}\n${result.stderr || ''}`;
  const hasToolError = /\b(ERROR|Traceback)\b|Unable to connect to Tunneld|DeviceLocked/i.test(
    combinedOutput
  );
  const ok = result.code === 0 && !hasToolError;
  const error = ok ? undefined : result.stderr?.trim() || result.stdout?.trim() || 'iPhone bridge command failed';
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

function safeCacheUdid(udid) {
  return String(udid || '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function screenshotCachePath(udid) {
  return path.join(SCREENSHOT_CACHE_DIR, `${safeCacheUdid(udid)}.json`);
}

function loadScreenshotCache(udid) {
  const memoryCache = screenshotCacheByUdid.get(udid);
  if (memoryCache?.pngBase64) {
    return memoryCache;
  }
  try {
    const raw = fs.readFileSync(screenshotCachePath(udid), 'utf8');
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.pngBase64 === 'string' &&
      parsed.pngBase64.length > 0 &&
      typeof parsed.at === 'number'
    ) {
      screenshotCacheByUdid.set(udid, parsed);
      return parsed;
    }
  } catch {
    // Cold start without a persisted frame is normal.
  }
  return null;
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

function persistScreenshotCache(udid, cacheEntry) {
  try {
    fs.mkdirSync(SCREENSHOT_CACHE_DIR, { recursive: true });
    fs.writeFileSync(screenshotCachePath(udid), JSON.stringify(cacheEntry), 'utf8');
  } catch (error) {
    console.warn('[host-ios-device-bridge] Failed to persist screenshot cache:', error);
  }
}

function withTimeout(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]);
}

function refreshScreenshotCache(udid) {
  const existing = screenshotRefreshByUdid.get(udid);
  if (existing) {
    return existing;
  }
  const refresh = screenshot({ udid })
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

async function pressHidButton(udid, button) {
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
  const swipe = await runWdaCliAction(udid, [
    'swipe',
    '196',
    '830',
    '196',
    '80',
    '--duration',
    '1.0',
  ], WDA_TIMEOUT_MS);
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

async function unlockWithPasscode(udid, passcode) {
  const effectivePasscode = passcode || process.env.AGLIT_IOS_DEVICE_PASSCODE || '';
  if (!effectivePasscode) {
    return {
      ok: false,
      error: 'Unlock requires a caller-supplied passcode or AGLIT_IOS_DEVICE_PASSCODE.',
      note: 'Passcodes should come from the credential tool or host environment; the bridge does not guess passcodes.',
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
    name: 'reveal-passcode-hid-home',
    result: await pressHidButtonBestEffort(udid, 'home'),
  });
  await sleep(500);

  steps.push({
    name: 'unlock-passcode-hid',
    result: await enterPasscodeWithHidKeyboard(udid, passcode),
  });
  await sleep(900);

  steps.push({
    name: 'unlock-passcode-wda',
    result: await unlockPasscodeWithWdaCli(udid, passcode),
  });
  await sleep(1500);

  const display = await getDisplayInfo(udid);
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
  return {
    ok: hardFailures.length === 0 && (display.ok || displayTimedOut),
    steps,
    display,
    verification: display.ok ? 'display-info' : 'sent-unverified-display-timeout',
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

async function waitForWda(udid, startedAt, passcode, getRunnerLogText = () => '') {
  let passcodeAttempt = null;
  let lastStatus = null;
  const isRunnerReadyFromLogs = () => {
    const logText = String(getRunnerLogText() || '').slice(-16000);
    return /testRunnerReadyWithCapabilities|didBeginExecutingTestPlan|testCaseDidStart|Start Test|Set Up|getting screen bounds/i.test(
      logText
    );
  };
  while (Date.now() - startedAt < WDA_RUNNER_TIMEOUT_MS) {
    const rawStatus = await runPymobiledevice3(['developer', 'wda', 'status', '--udid', udid], {
      timeoutMs: Math.min(3000, WDA_TIMEOUT_MS),
    });
    const status = resultPayload(rawStatus);
    try {
      const parsed = JSON.parse(rawStatus.stdout);
      const value = parsed.value || parsed;
      if (value.ready === true || /ready to accept commands/i.test(String(value.message || ''))) {
        return {
          ok: true,
          status: { ...status, ok: true, parsed },
          passcodeAttempt,
        };
      }
    } catch {
      // Keep the structured result below.
    }
    lastStatus = status;
    if (status.ok) {
      return { ok: true, status, passcodeAttempt };
    }
    if (!passcodeAttempt && Date.now() - startedAt > 2500 && passcode) {
      passcodeAttempt = await enterPasscodeWithHidKeyboard(udid, passcode);
    }
    await sleep(300);
  }
  return {
    ok: false,
    error: 'WebDriverAgent did not become reachable before timeout',
    lastStatus,
    runnerLogReady: isRunnerReadyFromLogs(),
    passcodeAttempt,
  };
}

async function withWdaRunner(udid, fn, passcode) {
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
      '--udid',
      udid,
      '--output-log',
      outputLog,
      '--timeout',
      String(Math.ceil(WDA_RUNNER_TIMEOUT_MS / 1000)),
    ],
    {
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', chunk => {
    stdout += chunk.toString();
  });
  child.stderr?.on('data', chunk => {
    stderr += chunk.toString();
  });

  const startedAt = Date.now();
  try {
    const ready = await waitForWda(udid, startedAt, passcode, () =>
      [stdout, stderr, fs.existsSync(outputLog) ? fs.readFileSync(outputLog, 'utf8') : ''].join(
        '\n'
      )
    );
    if (!ready.ok) {
      return { ...ready, stdout, stderr, outputLog };
    }
    const result = await fn();
    return {
      ...result,
      wdaRunner: {
        ok: true,
        outputLog,
        passcodeAttempt: ready.passcodeAttempt,
      },
    };
  } finally {
    signalChildTree(child, 'SIGTERM');
    setTimeout(() => signalChildTree(child, 'SIGKILL'), CHILD_KILL_GRACE_MS).unref?.();
  }
}

async function toWdaPointCoordinates(udid, x, y) {
  const numericX = Number.parseFloat(String(x));
  const numericY = Number.parseFloat(String(y));
  if (!Number.isFinite(numericX) || !Number.isFinite(numericY)) {
    throw new Error('tap requires numeric x and y coordinates');
  }
  const display = await getDisplayInfo(udid);
  const primary =
    display.info?.displays?.find(candidate => candidate.primary) || display.info?.displays?.[0];
  const nativeSize = primary?.nativeSize || primary?.currentMode?.size || [0, 0];
  const pointScale = Number(primary?.pointScale || 1) || 1;
  const pointWidth = nativeSize[0] ? nativeSize[0] / pointScale : 0;
  const pointHeight = nativeSize[1] ? nativeSize[1] / pointScale : 0;
  const fallbackLooksLikeScreenshotPixels =
    pointWidth <= 0 && pointHeight <= 0 && (numericX > 430 || numericY > 932);
  const effectiveScale = fallbackLooksLikeScreenshotPixels ? 3 : pointScale;
  const shouldScale =
    fallbackLooksLikeScreenshotPixels ||
    (pointWidth > 0 && pointHeight > 0 && (numericX > pointWidth || numericY > pointHeight));
  return {
    x: Math.round(shouldScale ? numericX / effectiveScale : numericX),
    y: Math.round(shouldScale ? numericY / effectiveScale : numericY),
    pointScale: effectiveScale,
    usedFallbackScale: fallbackLooksLikeScreenshotPixels,
    input: { x: numericX, y: numericY },
    display: { pointWidth, pointHeight, nativeSize },
  };
}

async function runWdaPythonAction(udid, payload, passcode) {
  const script = `
import asyncio, json, sys
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.wda import WdaServiceClient

async def main():
    payload = json.loads(sys.argv[2])
    service_provider = await create_using_usbmux(sys.argv[1])
    client = WdaServiceClient(service_provider, timeout=float(payload.get("timeout", 10)))
    session_id = await client.start_session(bundle_id=payload.get("bundleId") or None)
    action = payload["action"]
    if action == "tap":
        if "selector" in payload and payload["selector"]:
            element_id = await client.find_element(payload.get("using", "accessibility id"), payload["selector"], session_id=session_id)
            await client.click(element_id, session_id=session_id)
        else:
            await client._request_json("POST", f"/session/{session_id}/wda/tap", {"x": int(payload["x"]), "y": int(payload["y"])})
    elif action == "type":
        await client.send_keys(payload.get("text", ""), session_id=session_id)
    elif action in ("swipe", "drag"):
        await client.swipe(int(payload["startX"]), int(payload["startY"]), int(payload["endX"]), int(payload["endY"]), session_id=session_id)
    elif action == "screenshot":
        output_path = payload.get("outputPath")
        if not output_path:
            raise ValueError("screenshot requires outputPath")
        data = await client.get_screenshot(session_id=session_id)
        with open(output_path, "wb") as f:
            f.write(data)
    elif action == "unlockPasscode":
        await client.swipe(196, 820, 196, 220, session_id=session_id)
        await asyncio.sleep(0.6)
        await client.send_keys(payload.get("passcode", ""), session_id=session_id)
    else:
        raise ValueError(f"Unsupported WDA action: {action}")
    print(json.dumps({"ok": True, "sessionId": session_id}))

asyncio.run(main())
`;
  const actionTimeoutMs = Number.parseInt(String(payload.timeoutMs || WDA_TIMEOUT_MS), 10);
  const effectiveTimeoutMs =
    Number.isFinite(actionTimeoutMs) && actionTimeoutMs > 0 ? actionTimeoutMs : WDA_TIMEOUT_MS;
  const result = resultPayload(
    await run(
      pythonBin(),
      [
        '-c',
        script,
        udid,
        JSON.stringify({ ...payload, timeout: Math.max(1, effectiveTimeoutMs / 1000) }),
      ],
      { timeoutMs: effectiveTimeoutMs + 5000 }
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
  const passcodeForRunner =
    typeof payload.passcode === 'string' && payload.passcode.length > 0 ? payload.passcode : '';
  return await withWdaRunner(
    udid,
    async () => await runWdaPythonAction(udid, payload, payload.passcode),
    payload.authorizeXCTest === false ? '' : passcodeForRunner
  );
}

async function readDeviceKey(udid, key) {
  const result = await run('/opt/homebrew/bin/ideviceinfo', ['-u', udid, '-k', key]);
  if (result.code !== 0) {
    return null;
  }
  return result.stdout.trim() || null;
}

async function listDevices() {
  const ideviceId = fs.existsSync('/opt/homebrew/bin/idevice_id')
    ? '/opt/homebrew/bin/idevice_id'
    : 'idevice_id';
  const diagnostics = {
    host: os.hostname(),
    ideviceId,
    ideviceInfo: fs.existsSync('/opt/homebrew/bin/ideviceinfo')
      ? '/opt/homebrew/bin/ideviceinfo'
      : 'ideviceinfo',
    pymobiledevice3: pymobiledevice3Bin,
  };
  const result = await run(ideviceId, ['-l']);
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

async function getCapabilities() {
  const devicectl = await run('/usr/bin/xcrun', ['-f', 'devicectl']);
  const pmd3 = hasPymobiledevice3();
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
    interactiveControlBackend: pmd3 ? 'pymobiledevice3 WebDriverAgent' : null,
    interactiveControlRequires: pmd3
      ? 'Developer Mode, mounted DeveloperDiskImage, WebDriverAgent for touch/type/unlock, or host-authorized CoreDevice HID for lock/wake/passcode'
      : 'WebDriverAgent/Appium or idb companion on the host',
  };
}

async function mountDeveloperImage(udid) {
  if (!hasPymobiledevice3()) {
    return { ok: false, error: 'pymobiledevice3 is not available' };
  }
  const result = await runPymobiledevice3(['mounter', 'auto-mount', '--udid', udid], {
    timeoutMs: 20000,
  });
  return {
    ok: result.code === 0,
    stdout: result.stdout,
    stderr: result.stderr,
    error: result.code === 0 ? undefined : result.stderr.trim() || result.stdout.trim(),
  };
}

async function screenshot(payload) {
  const udid = payload.udid;
  if (!udid) {
    throw new Error('Missing udid');
  }
  const passwordProtected = await readDeviceKey(udid, 'PasswordProtected');
  if (String(passwordProtected).toLowerCase() === 'true') {
    return {
      ok: false,
      error: 'Device is password protected. Please unlock and retry',
      passwordProtected: true,
      attempts: [],
    };
  }
  const outputPath =
    payload.outputPath || path.join(os.tmpdir(), `aglit-iphone-${Date.now()}-screenshot.png`);
  const attempts = [];
  const returnScreenshot = backend => ({
    ok: true,
    outputPath,
    backend,
    attempts,
    pngBase64: fs.readFileSync(outputPath).toString('base64'),
  });
  const cacheAndReturnScreenshot = backend => {
    const payload = returnScreenshot(backend);
    const cacheEntry = {
      at: Date.now(),
      pngBase64: payload.pngBase64,
      backend,
    };
    screenshotCacheByUdid.set(udid, cacheEntry);
    persistScreenshotCache(udid, cacheEntry);
    return payload;
  };

  const screenshotBin = fs.existsSync('/opt/homebrew/bin/idevicescreenshot')
    ? '/opt/homebrew/bin/idevicescreenshot'
    : 'idevicescreenshot';
  if (commandExists(screenshotBin)) {
    const result = await run(screenshotBin, ['-u', udid, outputPath], {
      timeoutMs: Math.min(SCREENSHOT_TIMEOUT_MS, 6000),
    });
    attempts.push({
      backend: 'idevicescreenshot',
      code: result.code,
      stderr: result.stderr.trim(),
    });
    if (result.code === 0 && fs.existsSync(outputPath)) {
      return cacheAndReturnScreenshot('idevicescreenshot');
    }
  }

  if (hasPymobiledevice3()) {
    const coreDeviceResult = await runPymobiledevice3(
      ['developer', 'core-device', 'screen-capture', 'screenshot', '--tunnel', udid, outputPath],
      { timeoutMs: Math.min(SCREENSHOT_TIMEOUT_MS, 5000) }
    );
    attempts.push({
      backend: 'pymobiledevice3-core-device-screen-capture',
      code: coreDeviceResult.code,
      stderr: coreDeviceResult.stderr.trim(),
    });
    if ((coreDeviceResult.code === 0 || fs.existsSync(outputPath)) && fs.existsSync(outputPath)) {
      return cacheAndReturnScreenshot('pymobiledevice3-core-device-screen-capture');
    }

    await mountDeveloperImage(udid);
    const pmdResult = await runPymobiledevice3(
      ['developer', 'dvt', 'screenshot', outputPath, '--udid', udid],
      {
        timeoutMs: SCREENSHOT_TIMEOUT_MS,
      }
    );
    attempts.push({
      backend: 'pymobiledevice3-dvt-screenshot',
      code: pmdResult.code,
      stderr: pmdResult.stderr.trim(),
    });
    if (pmdResult.code === 0 && fs.existsSync(outputPath)) {
      return cacheAndReturnScreenshot('pymobiledevice3-dvt-screenshot');
    }

    if (payload.allowWda === true) {
      const wdaResult = await runWdaAction(udid, {
        action: 'screenshot',
        outputPath,
        authorizeXCTest: false,
        timeoutMs: SCREENSHOT_TIMEOUT_MS,
      });
      attempts.push({
        backend: 'pymobiledevice3-wda-python-screenshot',
        code: wdaResult.code,
        stderr: wdaResult.stderr?.trim?.() || '',
      });
      if (wdaResult.ok && fs.existsSync(outputPath)) {
        return cacheAndReturnScreenshot('pymobiledevice3-wda-python-screenshot');
      }
    }

    return {
      ok: false,
      error:
        pmdResult.stderr.trim() ||
        pmdResult.stdout.trim() ||
        'iPhone screenshot failed',
      outputPath,
      attempts,
    };
  }

  return {
    ok: false,
    outputPath,
    error: attempts.at(-1)?.stderr || 'No iPhone screenshot backend is available',
    attempts,
  };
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

  res.on('close', () => {
    closed = true;
  });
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
      const frame =
        hasFreshCache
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
      if (hasFreshCache) {
        refreshScreenshotCache(udid);
      }
      if (frame.ok && frame.pngBase64) {
        const bytes = Buffer.from(frame.pngBase64, 'base64');
        res.write(`--${boundary}\r\n`);
        res.write('Content-Type: image/png\r\n');
        res.write(`X-Aglit-Iphone-Frame-Backend: ${frame.backend || 'unknown'}\r\n`);
        if (hasFreshCache) {
          res.write(`X-Aglit-Iphone-Frame-Age-Ms: ${Math.max(0, getScreenshotCacheAgeMs(cached))}\r\n`);
        }
        res.write(`Content-Length: ${bytes.length}\r\n\r\n`);
        res.write(bytes);
        res.write('\r\n');
      } else if (frame && frame.ok === false) {
        const cacheAge = cached?.pngBase64 ? getScreenshotCacheAgeMs(cached) : null;
        const detail = [
          frame.error || 'iPhone stream frame capture failed',
          cacheAge === null
            ? 'No cached frame is available.'
            : `Cached frame is stale (${Math.round(cacheAge / 1000)}s old) and was not used as live proof.`,
        ].join(' ');
        res.write(`--${boundary}\r\nContent-Type: text/plain\r\n\r\n${detail}\r\n`);
      }
    } catch (error) {
      res.write(`--${boundary}\r\nContent-Type: text/plain\r\n\r\n${error.message || error}\r\n`);
    }
    await sleep(intervalMs);
  }
  res.end();
}

async function controlPage(res, url) {
  const requestedUdid = url.searchParams.get('udid');
  const devicesPayload = await listDevices();
  const udid = requestedUdid || devicesPayload.devices?.[0]?.udid || '';
  const fps = Math.min(
    8,
    Math.max(0.25, Number.parseFloat(url.searchParams.get('fps') || '2') || 2)
  );
  const streamUrl = udid
    ? `/stream.mjpeg?udid=${encodeURIComponent(udid)}&fps=${encodeURIComponent(String(fps))}`
    : '';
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
    body { margin: 0; min-height: 100vh; background: #111; color: #f5f5f5; display: grid; grid-template-rows: auto 1fr auto; }
    header, footer { display: flex; gap: 8px; align-items: center; padding: 8px; background: #1b1b1b; border-color: #303030; }
    header { border-bottom: 1px solid #303030; }
    footer { border-top: 1px solid #303030; flex-wrap: wrap; }
    button, input { background: #2a2a2a; color: #f5f5f5; border: 1px solid #444; border-radius: 6px; padding: 7px 10px; font: inherit; }
    button { cursor: pointer; }
    button:hover { background: #383838; }
    input { min-width: 150px; }
    main { min-height: 0; display: grid; place-items: center; overflow: hidden; padding: 8px; }
    #screen { max-width: 100%; max-height: 100%; width: auto; height: auto; background: #000; border: 1px solid #333; user-select: none; touch-action: none; }
    #status { margin-left: auto; color: #bbb; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  </style>
</head>
<body>
  <header>
    <button data-action="wake">Wake</button>
    <button data-action="lock">Lock</button>
    <button data-action="press" data-button="home">Home</button>
    <input id="passcode" value="000000" inputmode="numeric" autocomplete="off" aria-label="Passcode">
    <button id="unlock">Unlock</button>
    <span id="status">${udid ? 'Connected' : 'No iPhone found'}</span>
  </header>
  <main>
    ${streamUrl ? `<img id="screen" draggable="false" alt="iPhone screen" src="${streamUrl}">` : '<div>No connected iPhone.</div>'}
  </main>
  <footer>
    <input id="text" placeholder="Text to type" autocomplete="off">
    <button id="typeText">Type</button>
  </footer>
  <script>
    const udid = ${escapedUdid};
    const streamUrl = ${escapedStreamUrl};
    const screen = document.getElementById('screen');
    const statusEl = document.getElementById('status');
    function setStatus(message) { statusEl.textContent = message; }
    async function mobileAction(payload) {
      if (!udid) throw new Error('No iPhone connected');
      setStatus(payload.action + '...');
      const response = await fetch('/mobile-action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ udid, ...payload }),
      });
      const body = await response.json().catch(() => ({ ok: false, error: response.statusText }));
      if (!response.ok || body.ok === false) throw new Error(body.error || 'Action failed');
      setStatus(payload.action + ' ok');
      return body;
    }
    function pointFromEvent(event) {
      const rect = screen.getBoundingClientRect();
      const scaleX = screen.naturalWidth / rect.width;
      const scaleY = screen.naturalHeight / rect.height;
      return {
        x: Math.round((event.clientX - rect.left) * scaleX),
        y: Math.round((event.clientY - rect.top) * scaleY),
      };
    }
    document.querySelectorAll('button[data-action]').forEach(button => {
      button.addEventListener('click', async () => {
        try {
          await mobileAction({ action: button.dataset.action, button: button.dataset.button });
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
        await mobileAction({ action: 'type', text: document.getElementById('text').value });
      } catch (error) {
        setStatus(error.message || String(error));
      }
    });
    if (screen) {
      screen.addEventListener('click', async event => {
        try {
          await mobileAction({ action: 'tap', ...pointFromEvent(event) });
        } catch (error) {
          setStatus(error.message || String(error));
        }
      });
    }
    window.addEventListener('keydown', async event => {
      if (event.target && ['INPUT', 'TEXTAREA'].includes(event.target.tagName)) return;
      if (event.key.length === 1) {
        try {
          await mobileAction({ action: 'type', text: event.key });
        } catch (error) {
          setStatus(error.message || String(error));
        }
      }
    });
    setStatus(streamUrl ? 'Streaming' : 'No iPhone found');
  </script>
</body>
</html>`
  );
}

async function installApp(payload) {
  const { udid, appPath } = payload;
  if (!udid) throw new Error('Missing udid');
  if (!appPath) throw new Error('Missing appPath');
  if (!fs.existsSync(appPath)) throw new Error(`App path does not exist on host: ${appPath}`);
  const result = await run(
    '/usr/bin/xcrun',
    ['devicectl', 'device', 'install', 'app', '--device', udid, appPath],
    { timeoutMs: INSTALL_TIMEOUT_MS }
  );
  if (result.code === 0 || !hasPymobiledevice3()) {
    return resultPayload(result);
  }
  const pmdResult = await runPymobiledevice3(['apps', 'install', appPath, '--udid', udid], {
    timeoutMs: INSTALL_TIMEOUT_MS,
  });
  return resultPayload(pmdResult);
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

async function launchApp(payload) {
  const { udid, bundleId } = payload;
  if (!udid) throw new Error('Missing udid');
  if (!bundleId) throw new Error('Missing bundleId');
  if (hasPymobiledevice3()) {
    const coreDeviceResult = await runPymobiledevice3(
      ['developer', 'core-device', 'launch-application', '--tunnel', udid, bundleId, ''],
      { timeoutMs: LAUNCH_TIMEOUT_MS }
    );
    if (coreDeviceResult.code === 0) {
      return {
        ...resultPayload(coreDeviceResult),
        backend: 'pymobiledevice3-core-device-launch-application',
      };
    }
    const coreDeviceOutput = `${coreDeviceResult.stdout || ''}\n${coreDeviceResult.stderr || ''}`;
    if (
      /Locked|could not be unlocked|FBSOpenApplication|launchapplication/i.test(coreDeviceOutput)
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
    ['devicectl', 'device', 'process', 'launch', '--device', udid, bundleId],
    { timeoutMs: LAUNCH_TIMEOUT_MS }
  );
  if (result.code === 0 || !hasPymobiledevice3()) {
    return resultPayload(result);
  }
  await mountDeveloperImage(udid);
  const pmdResult = await runPymobiledevice3(
    ['developer', 'dvt', 'launch', bundleId, '--udid', udid],
    {
      timeoutMs: LAUNCH_TIMEOUT_MS,
    }
  );
  return resultPayload(pmdResult);
}

async function mobileAction(payload) {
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

  if (action === 'unlock' || action === 'unlock-passcode') {
    return await unlockWithPasscode(
      udid,
      String(payload.passcode || process.env.AGLIT_IOS_DEVICE_PASSCODE || '')
    );
  }

  await mountDeveloperImage(udid);

  if (action === 'tap') {
    const selector = payload.selector;
    if (typeof selector === 'string' && selector.trim()) {
      return await runWdaAction(udid, {
        action: 'tap',
        selector: selector.trim(),
        using: payload.using || 'accessibility id',
        bundleId: payload.bundleId,
        passcode: payload.passcode,
      });
    }
    const point = await toWdaPointCoordinates(udid, payload.x, payload.y);
    return await runWdaAction(udid, {
      action: 'tap',
      x: point.x,
      y: point.y,
      bundleId: payload.bundleId,
      authorizeXCTest: payload.authorizeXCTest,
      passcode: payload.passcode,
      coordinateConversion: point,
    });
  }

  if (action === 'type') {
    const wdaResult = await runWdaAction(udid, {
      action: 'type',
      text: String(payload.text || ''),
      bundleId: payload.bundleId,
      authorizeXCTest: payload.authorizeXCTest,
      passcode: payload.passcode,
    });
    if (wdaResult.ok) {
      return wdaResult;
    }
    try {
      const hidResult = await typeWithHidKeyboard(udid, String(payload.text || ''));
      return {
        ...hidResult,
        wdaFallbackFrom: wdaResult,
      };
    } catch (error) {
      return {
        ok: false,
        error:
          error.message ||
          wdaResult.stderr?.trim() ||
          wdaResult.stdout?.trim() ||
          'WDA type failed and HID keyboard fallback could not type this text',
        wdaFallbackFrom: wdaResult,
      };
    }
  }

  if (action === 'swipe' || action === 'drag') {
    const start = await toWdaPointCoordinates(udid, payload.startX, payload.startY);
    const end = await toWdaPointCoordinates(udid, payload.endX, payload.endY);
    return await runWdaAction(udid, {
      action: 'swipe',
      startX: start.x,
      startY: start.y,
      endX: end.x,
      endY: end.y,
      bundleId: payload.bundleId,
      authorizeXCTest: payload.authorizeXCTest,
      passcode: payload.passcode,
      coordinateConversion: { start, end },
    });
  }

  if (action === 'press') {
    const button = String(payload.button || 'home')
      .trim()
      .toLowerCase();
    const coreDeviceButtonMap = {
      home: 'home',
      lock: 'lock',
      power: 'lock',
      sleep: 'lock',
    };
    if (coreDeviceButtonMap[button]) {
      return await pressHidButton(udid, coreDeviceButtonMap[button]);
    }
    return resultPayload(
      await runPymobiledevice3(['developer', 'wda', 'press', button, '--udid', udid], {
        timeoutMs: WDA_TIMEOUT_MS,
      })
    );
  }

  if (action === 'wda-status') {
    return resultPayload(
      await runPymobiledevice3(['developer', 'wda', 'status', '--udid', udid], {
        timeoutMs: WDA_TIMEOUT_MS,
      })
    );
  }

  if (action === 'window-size') {
    return resultPayload(
      await runPymobiledevice3(['developer', 'wda', 'window-size', '--udid', udid], {
        timeoutMs: WDA_TIMEOUT_MS,
      })
    );
  }

  return { ok: false, error: `Unsupported mobile action: ${action}` };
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
    ],
    notes: [
      'This bridge should run on the physical host that owns the USB iPhone.',
      'Screen streaming is available as an MJPEG fallback at /stream.mjpeg.',
      'A browser-friendly control surface is available at /control and can be streamed through the existing browser live-stream stack.',
      'Lock/wake can use CoreDevice hardware-button HID without WebDriverAgent.',
      'Unlock can use a caller-supplied passcode through CoreDevice HID where host authorization permits it, then falls back to WebDriverAgent.',
      'General interactive touch/type control should use WebDriverAgent or CoreDevice HID where host authorization permits it.',
      'Expose to a VM only on a host-only interface and with AGLIT_HOST_IOS_BRIDGE_TOKEN set.',
    ],
  };
}

const server = http.createServer(async (req, res) => {
  try {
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
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/mcp/manifest') {
      sendJson(res, 200, mcpManifest());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/devices') {
      sendJson(res, 200, await listDevices());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/status') {
      const deviceList = await listDevices();
      sendJson(res, 200, {
        ok: true,
        bindHost,
        port,
        capabilities: await getCapabilities(),
        devices: deviceList.devices,
        deviceDiagnostics: deviceList.diagnostics,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/screenshot') {
      sendJson(res, 200, await screenshot(await readJson(req)));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/stream.mjpeg') {
      await streamMjpeg(req, res, url);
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
      sendJson(res, 200, await mobileAction(await readJson(req)));
      return;
    }

    sendJson(res, 404, { ok: false, error: `No route for ${req.method} ${url.pathname}` });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || String(error) });
  }
});

server.listen(port, bindHost, () => {
  console.log(`[host-ios-device-bridge] Listening on http://${bindHost}:${port}`);
  if (token) {
    console.log('[host-ios-device-bridge] Token authentication enabled.');
  }
});
