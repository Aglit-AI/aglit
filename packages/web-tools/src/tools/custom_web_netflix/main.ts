#!/usr/bin/env -S npx ts-node
import type { NetflixToolInput, NetflixToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runSearchAction } from './actions/search';
import { runPlayAction } from './actions/play';
import { runAlwaysPlayAction } from './actions/always-play';
import { runStopAlwaysPlayAction } from './actions/stop-always-play';

type NetflixAction = NetflixToolInput['action'];

// Netflix Android TV package name
const NETFLIX_ANDROID_PACKAGE = 'com.netflix.ninja';

type NavigationResult = {
  windowId: string;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

const BASE_URL = 'https://www.netflix.com';
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 8000;
const NAVIGATION_TOOL_TIMEOUT_MS = 10000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return normalized.includes('timed out') || normalized.includes('timeout');
};

type NormalizedInput = NetflixToolInput & {
  action: NetflixAction;
  waitMs: number;
  returnView: boolean;
  deviceId?: string;
  monitorId?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as NetflixAction;
  const allowed: NetflixAction[] = ['open', 'search', 'play', 'always_play', 'stop_always_play'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    deviceId: parseString(raw.deviceId),
    monitorId: parseString(raw.monitorId),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as NetflixToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean = false
): Promise<NavigationResult> => {
  let navResponse: unknown;
  try {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        ...(input.windowId ? { windowId: input.windowId } : {}),
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      return {
        windowId: input.windowId || 'pending',
        url,
      };
    }
    throw error;
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response);
  return result?.result ?? result;
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: window?.windowId || viewResult.windowId,
  };
};

const buildSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  return url.toString();
};

const clickFirstTitle = async (windowId: string) => {
  const script = `(() => {
  const link = document.querySelector('a[href*="/title/"]');
  if (!link) {
    return { clicked: false };
  }
  const title = (link.textContent || '').trim();
  link.click();
  return { clicked: true, title };
})()`;

  return runBrowserScript(windowId, script, 'Play Netflix result');
};

/**
 * Check if the deviceId is an ADB device (Android TV).
 * ADB devices are typically in the format IP:PORT or serial number.
 */
const isAdbDevice = (deviceId: string | undefined): boolean => {
  if (!deviceId) return false;
  // Check for IP:PORT format or typical ADB serial patterns
  const ipPortPattern = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?$/;
  const serialPattern = /^[a-zA-Z0-9]+$/;
  return ipPortPattern.test(deviceId) || serialPattern.test(deviceId);
};

/**
 * Start always_play mode using p1_tv continuous_play for ADB devices.
 * This monitors the device and ensures Netflix keeps playing.
 */
const startAlwaysPlay = async (input: NormalizedInput): Promise<NetflixToolOutput> => {
  const { deviceId, query } = input;

  if (!deviceId) {
    throw new Error('deviceId is required for always_play action (Android TV ADB device ID).');
  }

  if (!isAdbDevice(deviceId)) {
    throw new Error(`Invalid deviceId format: "${deviceId}". Expected IP:PORT or ADB serial.`);
  }

  // Build Netflix deep link URL for the query
  // Netflix uses netflix://www.netflix.com/search?q=<query> for search
  // or netflix://www.netflix.com/watch/<id> for direct playback
  const netflixAppLink = query
    ? `netflix://www.netflix.com/search?q=${encodeURIComponent(query)}`
    : undefined;

  // Call p1_tv with continuous_play action
  const tvResponse = await runTool({
    toolName: 'p1_tv',
    args: {
      action: 'continuous_play',
      mode: 'start',
      deviceId,
      packageName: NETFLIX_ANDROID_PACKAGE,
      appLink: netflixAppLink,
      intervalMs: 3000, // Check every 3 seconds
    },
    reason: 'Start Netflix continuous playback on Android TV',
  });

  const result = unwrapToolResult(tvResponse) || {};

  return {
    success: result.success ?? true,
    action: 'always_play',
    query,
    deviceId,
    monitorId: result.monitorId,
    status: result.status || 'running',
    data: result,
  };
};

/**
 * Stop always_play mode by stopping the continuous_play monitor.
 */
const stopAlwaysPlay = async (input: NormalizedInput): Promise<NetflixToolOutput> => {
  const { deviceId, monitorId } = input;

  // Call p1_tv with continuous_play stop action
  const tvResponse = await runTool({
    toolName: 'p1_tv',
    args: {
      action: 'continuous_play',
      mode: 'stop',
      deviceId,
      monitorId,
    },
    reason: 'Stop Netflix continuous playback',
  });

  const result = unwrapToolResult(tvResponse) || {};

  return {
    success: result.success ?? true,
    action: 'stop_always_play',
    deviceId,
    monitorId,
    status: 'stopped',
    data: result,
  };
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  // Handle ADB-based always_play actions
  if (input.action === 'always_play') {
    const output = await runAlwaysPlayAction(() => startAlwaysPlay(input));
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
  }

  if (input.action === 'stop_always_play') {
    const output = await runStopAlwaysPlayAction(() => stopAlwaysPlay(input));
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
  }

  // Browser-based actions
  const targetUrl = resolveTargetUrl(input, BASE_URL, buildSearchUrl);

  const nav = await navigateTo(targetUrl, input, 'Open Netflix');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: NetflixToolOutput['data'] | undefined;
  if (input.action === 'play') {
    data = await runPlayAction(nav.windowId, clickFirstTitle);
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'search') await runSearchAction();

  const view = input.returnView ? await captureView(nav.appId, 'Capture Netflix view') : undefined;

  const output: NetflixToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_netflix] Failed:', error);
  const output: NetflixToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
