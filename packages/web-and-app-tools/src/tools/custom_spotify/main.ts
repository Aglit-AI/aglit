#!/usr/bin/env -S npx ts-node
import type { SpotifyToolInput, SpotifyToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type SpotifyAction = SpotifyToolInput['action'];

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

type VisionElement = {
  label: string;
  type?: string;
  bounds?: [number, number, number, number];
  center?: { x: number; y: number };
};

const BASE_URL = 'https://open.spotify.com';
const APP_ID = 'com.spotify.client';
const DEFAULT_WAIT_MS = 1200;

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

type NormalizedInput = SpotifyToolInput & {
  action: SpotifyAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as SpotifyAction;
  const allowed: SpotifyAction[] = ['open', 'search', 'play'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as SpotifyToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      ...(input.windowId ? { windowId: input.windowId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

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
  });
  const result = unwrapToolResult(response);
  return result?.result ?? result;
};

const runAppleScript = async (script: string): Promise<Record<string, unknown>> => {
  const openResult = await runTool({
    toolName: 'p1_terminal',
    args: { action: 'open' },
    reason: 'Open terminal for Spotify AppleScript',
  });
  const openMeta = unwrapToolResult(openResult) || {};
  const terminalWindowId = openMeta.windowId as string | undefined;
  if (!terminalWindowId) {
    return { success: false, error: 'Terminal windowId missing.' };
  }

  const command = `osascript -e ${JSON.stringify(script)}`;
  const runResult = await runTool({
    toolName: 'p1_terminal',
    args: { action: 'type', windowId: terminalWindowId, text: command, submit_command: true },
    reason: 'Run Spotify AppleScript',
  });
  const runMeta = unwrapToolResult(runResult) || {};

  await runTool({
    toolName: 'p1_terminal',
    args: { action: 'close', windowId: terminalWindowId },
    reason: 'Close AppleScript terminal',
  });

  return { terminalWindowId, ...runMeta };
};

const tryPlayInSpotifyApp = async (query: string) => {
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId: APP_ID },
    reason: 'Open Spotify app',
  });

  const script = `tell application \"Spotify\"\n  activate\n  play track \"spotify:search:${query}\"\nend tell`;
  return runAppleScript(script);
};

const playDiscoverWeeklyInApp = async () => {
  const script = `tell application "Spotify"
  activate
  set results to search "Discover Weekly" in playlists
  if (count of results) > 0 then
    play item 1 of results
    return "played"
  end if
  return "not_found"
end tell`;
  return runAppleScript(script);
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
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

const getAppViewElements = async (): Promise<{ elements: VisionElement[]; windowId?: string }> => {
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId: APP_ID },
    reason: 'View Spotify app',
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || {};
  const rawElements: Array<{
    b?: [number, number, number, number];
    t?: string;
    l?: string;
    k?: string;
  }> = vision.elements || vision.e || [];
  const elements = rawElements.map(el => {
    const bounds = el.b;
    const center = bounds
      ? { x: bounds[0] + bounds[2] / 2, y: bounds[1] + bounds[3] / 2 }
      : undefined;
    return {
      label: (el.l || el.t || '').toString(),
      type: el.k,
      bounds,
      center,
    };
  });
  return {
    elements,
    windowId: window?.windowId || viewResult.windowId,
  };
};

const clickPlayButtonInApp = async (): Promise<{ clicked: boolean; label?: string }> => {
  const view = await getAppViewElements();
  const candidates = view.elements.filter(el => {
    const label = el.label.toLowerCase();
    if (!label) return false;
    if (label.includes('playlist')) return false;
    return label.includes('play');
  });
  const target = candidates.find(el => el.label.toLowerCase() === 'play') || candidates[0];
  if (!target?.center) {
    return { clicked: false };
  }
  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'click',
      appId: APP_ID,
      x: Math.round(target.center.x),
      y: Math.round(target.center.y),
      ...(view.windowId ? { windowId: view.windowId } : {}),
    },
    reason: 'Click Spotify play button',
  });
  return { clicked: true, label: target.label };
};

const buildSearchUrl = (query: string): string => {
  return `${BASE_URL}/search/${encodeURIComponent(query)}`;
};

const clickFirstPlay = async (windowId: string) => {
  const script = `(() => {
  const buttons = Array.from(document.querySelectorAll('[data-testid="play-button"], button[aria-label^="Play"]'));
  const button = buttons.find(el => el instanceof HTMLButtonElement) || null;
  if (!button) {
    return { clicked: false };
  }
  const label = button.getAttribute('aria-label') || '';
  button.click();
  return { clicked: true, label };
})()`;

  return runBrowserScript(windowId, script, 'Play Spotify result');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (input.action === 'search') {
    if (!input.query) {
      throw new Error('query is required for search action.');
    }
  }
  if (input.action === 'search' || (input.action === 'play' && input.query)) {
    targetUrl = buildSearchUrl(input.query);
  }

  let nav: NavigationResult | null = null;

  let data: SpotifyToolOutput['data'] | undefined;
  if (input.action === 'play') {
    if (input.query) {
      nav = await navigateTo(targetUrl, input, 'Open Spotify');
      if (input.waitMs) {
        await sleep(input.waitMs);
      }
      const appResult = await tryPlayInSpotifyApp(input.query);
      if (appResult?.success === false) {
        data = { ...appResult, fallback: 'web' };
        data = await clickFirstPlay(nav.windowId);
      } else {
        data = { ...appResult, playedInApp: true };
      }
    } else {
      await runTool({
        toolName: 'p1_desktop',
        args: { action: 'open', appId: APP_ID },
        reason: 'Open Spotify app',
      });
      const clickResult = await clickPlayButtonInApp();
      if (clickResult.clicked) {
        data = { ...clickResult, playedInApp: true };
      } else {
        const discoverResult = await playDiscoverWeeklyInApp();
        data = { ...discoverResult, playedInApp: true, fallback: 'discover_weekly' };
      }
    }
  } else {
    nav = await navigateTo(targetUrl, input, 'Open Spotify');
    if (input.waitMs) {
      await sleep(input.waitMs);
    }
  }

  const view = input.returnView
    ? await captureView(nav?.appId || (input.action === 'play' && !input.query ? APP_ID : undefined), 'Capture Spotify view')
    : undefined;

  const output: SpotifyToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    url: nav?.url,
    title: nav?.title,
    windowId: nav?.windowId,
    appId: nav?.appId || (input.action === 'play' && !input.query ? APP_ID : undefined),
    capturePath: nav?.capturePath,
    screenshotPath: nav?.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(output, null, 2));
};

run().catch(error => {
  console.error('[custom_spotify] Failed:', error);
  const output: SpotifyToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = 1;
});
