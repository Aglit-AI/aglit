/**
 * UI E2E for the WebRTC live-stream player.
 *
 * This launches the desktop UI (if needed), opens a dev-only harness page that mounts the real
 * WebRTCLiveStreamWindow, drives DOM pointer/keyboard events through Electron's execute-js bridge,
 * and asserts that the low-latency WebRTC input channels receive the expected messages.
 *
 * Run with:
 *   node packages/desktop-app/api/src/services/live-stream/webrtc-live-stream.ui.e2e.mjs
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

function findDesktopAppRoot() {
  let currentDir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 10; depth += 1) {
    const packageJsonPath = path.join(currentDir, 'package.json');
    if (existsSync(packageJsonPath)) {
      try {
        const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
        if (packageJson?.name === '@aglit-ai/desktop-app') {
          return currentDir;
        }
      } catch {
        // Ignore malformed package.json while walking upward.
      }
    }
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }
  return process.cwd();
}

const DESKTOP_APP_ROOT = findDesktopAppRoot();
const APP_RUNTIME_ROOT = DESKTOP_APP_ROOT;
const WEB_PORT = 5174;
const API_PORT_CANDIDATES = [
  process.env.SERVER_PORT,
  process.env.PORT,
  process.env.AGLIT_E2E_API_PORT,
  '49217',
  '49117',
]
  .map(value => Number.parseInt(String(value ?? '').trim(), 10))
  .filter((value, index, values) => Number.isFinite(value) && values.indexOf(value) === index);
const BRIDGE_PORT_CANDIDATES = [49221, 49121];

const startedChildren = [];
let requestedHarnessUrl = null;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function fail(message) {
  throw new Error(message);
}

function startBackgroundProcess(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: DESKTOP_APP_ROOT,
    env: {
      ...process.env,
      ...options.env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });

  child.stdout.on('data', chunk => {
    const text = String(chunk).trim();
    if (text) {
      console.log(`[${options.label ?? command}] ${text}`);
    }
  });
  child.stderr.on('data', chunk => {
    const text = String(chunk).trim();
    if (text) {
      console.error(`[${options.label ?? command}:err] ${text}`);
    }
  });
  startedChildren.push(child);
  return child;
}

async function isHttpReady(url) {
  try {
    const response = await fetch(url);
    return response.ok;
  } catch {
    return false;
  }
}

async function resolveBridgeBaseUrl() {
  for (const port of BRIDGE_PORT_CANDIDATES) {
    const baseUrl = `http://127.0.0.1:${port}`;
    if (await isHttpReady(`${baseUrl}/bridge/health`)) {
      return baseUrl;
    }
  }
  return null;
}

async function waitForHttp(url, timeoutMs, label) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await isHttpReady(url)) {
      return;
    }
    await sleep(500);
  }
  fail(`Timed out waiting for ${label} at ${url}`);
}

async function resolveApiBaseUrl() {
  for (const port of API_PORT_CANDIDATES) {
    const baseUrl = `http://127.0.0.1:${port}`;
    if (await isHttpReady(`${baseUrl}/health`)) {
      return baseUrl;
    }
  }
  return null;
}

async function waitForApiBaseUrl(timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const apiBaseUrl = await resolveApiBaseUrl();
    if (apiBaseUrl) {
      return apiBaseUrl;
    }
    await sleep(500);
  }
  fail(
    `Timed out waiting for desktop API on ports ${API_PORT_CANDIDATES.join(', ')}`
  );
}

async function ensureDevWeb() {
  if (await isHttpReady(`http://127.0.0.1:${WEB_PORT}`)) {
    return false;
  }
  startBackgroundProcess('pnpm', ['run', 'dev:web'], { label: 'dev:web' });
  await waitForHttp(`http://127.0.0.1:${WEB_PORT}`, 60000, 'desktop web UI');
  return true;
}

async function ensureDesktopApp() {
  const bridgeBaseUrl = await resolveBridgeBaseUrl();
  const bridgeUp = Boolean(bridgeBaseUrl);
  const existingApiBaseUrl = await resolveApiBaseUrl();
  if (bridgeUp && existingApiBaseUrl) {
    globalThis.__apiBaseUrl = existingApiBaseUrl;
    return bridgeBaseUrl;
  }
  startBackgroundProcess('pnpm', ['run', 'start'], {
    label: 'desktop:start',
    env: {
      NODE_ENV: 'development',
      AGLIT_RUNTIME_ROOT: APP_RUNTIME_ROOT,
    },
  });
  globalThis.__apiBaseUrl = await waitForApiBaseUrl(60000);
  const startedAt = Date.now();
  while (Date.now() - startedAt < 60000) {
    const nextBridgeBaseUrl = await resolveBridgeBaseUrl();
    if (nextBridgeBaseUrl) {
      return nextBridgeBaseUrl;
    }
    await sleep(500);
  }
  fail(
    `Timed out waiting for electron bridge on ports ${BRIDGE_PORT_CANDIDATES.join(', ')}`
  );
}

async function getBridgeWindows(bridgeBaseUrl) {
  const response = await fetch(`${bridgeBaseUrl}/bridge/windows`);
  if (!response.ok) {
    fail(`Bridge windows failed with HTTP ${response.status}`);
  }
  const payload = await response.json();
  return Array.isArray(payload?.windows) ? payload.windows : [];
}

async function bridgeExecuteJs(bridgeBaseUrl, code, windowId = null) {
  const response = await fetch(`${bridgeBaseUrl}/bridge/execute-js`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      targetWindow: windowId == null ? 'main' : undefined,
      ...(windowId != null ? { windowId } : {}),
      timeout: 30000,
      code,
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    fail(`Bridge execute-js failed with HTTP ${response.status}${text ? `: ${text}` : ''}`);
  }
  const payload = await response.json();
  if (!payload.success) {
    fail(`Bridge execute-js error: ${payload.error ?? 'unknown error'}`);
  }
  return payload.result;
}

async function waitForHarnessReady() {
  const startedAt = Date.now();
  requestedHarnessUrl = `http://127.0.0.1:${WEB_PORT}/e2e/webrtc-live-stream?run=${Date.now()}`;
  while (Date.now() - startedAt < 30000) {
    let windows;
    try {
      windows = await getBridgeWindows(globalThis.__bridgeBaseUrl);
    } catch {
      await sleep(250);
      continue;
    }
    const harnessWindow = windows.find(window => window?.url?.includes('/e2e/webrtc-live-stream'));

    if (!harnessWindow) {
      const candidateWindow = windows.find(
        window => window?.visible && !String(window?.url ?? '').includes('session-overlay')
      );
      if (candidateWindow) {
        try {
          await bridgeExecuteJs(
            globalThis.__bridgeBaseUrl,
            `
              const nextUrl = ${JSON.stringify(requestedHarnessUrl)};
              window.setTimeout(() => window.location.assign(nextUrl), 0);
              return nextUrl;
            `,
            candidateWindow.id
          );
        } catch {
          // The target window may already be navigating; retry on the next poll.
        }
      }
      await sleep(500);
      continue;
    }

    if (!String(harnessWindow.url ?? '').includes('/e2e/webrtc-live-stream')) {
      await sleep(250);
      continue;
    }

    globalThis.__bridgeWindowId = harnessWindow.id;

    if (requestedHarnessUrl && harnessWindow.url !== requestedHarnessUrl) {
      try {
        await bridgeExecuteJs(
          globalThis.__bridgeBaseUrl,
          `
            const nextUrl = ${JSON.stringify(requestedHarnessUrl)};
            window.setTimeout(() => window.location.replace(nextUrl), 0);
            return nextUrl;
          `,
          globalThis.__bridgeWindowId
        );
      } catch {
        // The target window may already be navigating; retry on the next poll.
      }
      await sleep(500);
      continue;
    }

    let ready = false;
    try {
      ready = await bridgeExecuteJs(
        globalThis.__bridgeBaseUrl,
        `
          return Boolean(
            window.__AGLIT_WEBRTC_E2E__?.ready &&
            document.querySelector('[data-testid="webrtc-live-stream-surface"]') &&
            document.querySelector('[data-testid="webrtc-live-stream-interactive-container"]')
          );
        `,
        globalThis.__bridgeWindowId
      );
    } catch {
      await sleep(250);
      continue;
    }
    if (ready) {
      console.log(`Harness ready in window ${globalThis.__bridgeWindowId}`);
      return;
    }
    await sleep(500);
  }
  fail('Timed out waiting for the WebRTC live-stream E2E harness page');
}

function countInputMessages(snapshot) {
  return snapshot.reliableMessages.filter(
    message => message?.type === 'type' || message?.type === 'key'
  ).length;
}

async function assertVideoAdvances() {
  console.log('Running video frame advancement assertion...');
  const videoStats = await bridgeExecuteJs(globalThis.__bridgeBaseUrl, `
    const findAttachedVideo = () => {
      const videos = Array.from(document.querySelectorAll('video'));
      return videos.find(video => Boolean(video.srcObject)) ?? videos[0] ?? null;
    };

    const waitForAttachedVideo = async () => {
      const startedAt = Date.now();
      while (Date.now() - startedAt < 5000) {
        const candidate = findAttachedVideo();
        if (candidate?.srcObject) {
          return candidate;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return findAttachedVideo();
    };

    const video = await waitForAttachedVideo();
    if (!video) {
      throw new Error('WebRTC video element missing');
    }

    const sample = () => {
      const quality = typeof video.getVideoPlaybackQuality === 'function'
        ? video.getVideoPlaybackQuality()
        : null;
      return {
        readyState: video.readyState,
        paused: video.paused,
        currentTime: video.currentTime,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        hasSrcObject: Boolean(video.srcObject),
        decodedFrames: quality?.totalVideoFrames ?? null,
        droppedFrames: quality?.droppedVideoFrames ?? null,
      };
    };

    const before = sample();
    await new Promise(resolve => setTimeout(resolve, 1500));
    const after = sample();
    return { before, after };
  `, globalThis.__bridgeWindowId);

  if (!videoStats.before.hasSrcObject || !videoStats.after.hasSrcObject) {
    fail(`Expected video srcObject: ${JSON.stringify(videoStats)}`);
  }
  if (videoStats.after.videoWidth <= 0 || videoStats.after.videoHeight <= 0) {
    fail(`Expected non-zero video dimensions: ${JSON.stringify(videoStats)}`);
  }
  if (videoStats.after.currentTime <= videoStats.before.currentTime) {
    fail(`Expected video currentTime to advance: ${JSON.stringify(videoStats)}`);
  }
  if (
    videoStats.before.decodedFrames != null &&
    videoStats.after.decodedFrames != null &&
    videoStats.after.decodedFrames <= videoStats.before.decodedFrames
  ) {
    fail(`Expected decoded video frames to advance: ${JSON.stringify(videoStats)}`);
  }

  return videoStats;
}

async function runUiAssertions() {
  const videoStats = await assertVideoAdvances();

  console.log('Running pre-hover keyboard assertion...');
  await bridgeExecuteJs(globalThis.__bridgeBaseUrl, `
    window.__AGLIT_WEBRTC_E2E__?.reset();
    return true;
  `, globalThis.__bridgeWindowId);

  const preHoverSnapshot = await bridgeExecuteJs(globalThis.__bridgeBaseUrl, `
    const container = document.querySelector('[data-testid="webrtc-live-stream-interactive-container"]');
    if (!container) throw new Error('Interactive container missing');
    container.focus();
    container.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'a',
      code: 'KeyA',
      bubbles: true,
      cancelable: true,
    }));
    return window.__AGLIT_WEBRTC_E2E__?.getSnapshot();
  `, globalThis.__bridgeWindowId);

  if (countInputMessages(preHoverSnapshot) !== 0) {
    fail(`Expected no keyboard/type messages before hover, got ${JSON.stringify(preHoverSnapshot)}`);
  }

  console.log('Running hover/click/type assertion...');
  const interactionSnapshot = await bridgeExecuteJs(globalThis.__bridgeBaseUrl, `
    const surface = document.querySelector('[data-testid="webrtc-live-stream-surface"]');
    const container = document.querySelector('[data-testid="webrtc-live-stream-interactive-container"]');
    if (!surface || !container) {
      throw new Error('Live stream surface missing');
    }
    const rect = surface.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    const dispatchPointer = (type, extra = {}) => {
      const event = new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: x,
        clientY: y,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        ...extra,
      });
      surface.dispatchEvent(event);
    };

    dispatchPointer('pointerenter', { buttons: 0 });
    dispatchPointer('pointermove');
    await new Promise(resolve => setTimeout(resolve, 150));
    dispatchPointer('pointerdown');
    dispatchPointer('pointerup', { buttons: 0 });
    surface.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      button: 0,
    }));

    container.focus();
    container.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'b',
      code: 'KeyB',
      bubbles: true,
      cancelable: true,
    }));
    container.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      bubbles: true,
      cancelable: true,
    }));

    surface.dispatchEvent(new PointerEvent('pointerout', {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x + rect.width + 20,
      clientY: y + rect.height + 20,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      relatedTarget: null,
    }));
    dispatchPointer('pointerleave', {
      buttons: 0,
      clientX: x + rect.width + 20,
      clientY: y + rect.height + 20,
    });

    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      rect: { x, y, width: rect.width, height: rect.height },
      snapshot: window.__AGLIT_WEBRTC_E2E__?.getSnapshot(),
    };
  `, globalThis.__bridgeWindowId);

  const snapshot = interactionSnapshot.snapshot;
  const reliableTypes = snapshot.reliableMessages.map(message => message?.type);
  const volatileTypes = snapshot.volatileMessages.map(message => message?.type);

  if (!reliableTypes.includes('focus')) {
    fail(`Expected focus message on reliable channel: ${JSON.stringify(snapshot)}`);
  }
  if (!snapshot.reliableMessages.some(message => message?.type === 'focus' && message?.focused === true)) {
    fail(`Expected focus=true message: ${JSON.stringify(snapshot)}`);
  }
  if (!snapshot.reliableMessages.some(message => message?.type === 'focus' && message?.focused === false)) {
    fail(`Expected focus=false message after pointerleave: ${JSON.stringify(snapshot)}`);
  }
  if (!reliableTypes.includes('click')) {
    fail(`Expected click message on reliable channel: ${JSON.stringify(snapshot)}`);
  }
  if (!snapshot.reliableMessages.some(message => message?.type === 'type' && message?.text === 'b')) {
    fail(`Expected typed "b" message after hover-focus: ${JSON.stringify(snapshot)}`);
  }
  if (!snapshot.reliableMessages.some(message => message?.type === 'key' && message?.key === 'left')) {
    fail(`Expected ArrowLeft key message after hover-focus: ${JSON.stringify(snapshot)}`);
  }
  if (!volatileTypes.includes('move')) {
    fail(`Expected pointer move message on volatile channel: ${JSON.stringify(snapshot)}`);
  }
  if (!snapshot.volatileMessages.some(message => message?.type === 'move' && message?.target?.appId === 'com.google.Chrome')) {
    fail(`Expected pointer move target appId for browser stream: ${JSON.stringify(snapshot)}`);
  }
  if (!snapshot.reliableMessages.some(message => message?.type === 'key' && message?.target?.appId === 'com.google.Chrome')) {
    fail(`Expected key target appId for browser stream: ${JSON.stringify(snapshot)}`);
  }
  if (snapshot.fallbackCalls.length !== 0) {
    fail(`Expected no fallback tool calls, got ${JSON.stringify(snapshot.fallbackCalls)}`);
  }

  return {
    videoStats,
    rect: interactionSnapshot.rect,
    reliableTypes,
    volatileTypes,
  };
}

async function cleanup() {
  for (const child of startedChildren.splice(0).reverse()) {
    if (child.killed) {
      continue;
    }
    child.kill('SIGINT');
    await sleep(250);
    if (!child.killed) {
      child.kill('SIGKILL');
    }
  }
}

async function main() {
  console.log('WebRTC live-stream UI E2E');
  console.log('='.repeat(32));

  await ensureDevWeb();
  globalThis.__bridgeBaseUrl = await ensureDesktopApp();
  console.log(`Using bridge ${globalThis.__bridgeBaseUrl}`);
  console.log(`Using desktop API ${globalThis.__apiBaseUrl}`);
  await waitForHarnessReady();
  const result = await runUiAssertions();

  console.log(
    `Video currentTime: ${result.videoStats.before.currentTime.toFixed(3)} -> ${result.videoStats.after.currentTime.toFixed(3)}`
  );
  console.log(`Surface center: (${Math.round(result.rect.x)}, ${Math.round(result.rect.y)})`);
  console.log(`Reliable messages: ${result.reliableTypes.join(', ')}`);
  console.log(`Volatile messages: ${result.volatileTypes.join(', ')}`);
  console.log('PASS');
}

main()
  .catch(error => {
    console.error('FAIL');
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
  });
