#!/usr/bin/env -S npx ts-node
import type { YoutubeToolInput, YoutubeToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type YoutubeAction = YoutubeToolInput['action'];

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

const BASE_URL = 'https://www.youtube.com';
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

type NormalizedInput = YoutubeToolInput & {
  action: YoutubeAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as YoutubeAction;
  const allowed: YoutubeAction[] = ['open', 'search', 'play'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as YoutubeToolInput['browserType'],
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

const buildSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/results`);
  url.searchParams.set('search_query', query);
  return url.toString();
};

const clickFirstVideo = async (windowId: string) => {
  const script = `(() => {
  const candidates = Array.from(document.querySelectorAll('ytd-video-renderer a#video-title, a#video-title'));
  const link = candidates.find(el => el instanceof HTMLAnchorElement) || null;
  if (!link) {
    return { clicked: false };
  }
  const title = (link.textContent || '').trim();
  link.click();
  return { clicked: true, title };
})()`;

  return runBrowserScript(windowId, script, 'Play first YouTube result');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (input.action === 'search' || input.action === 'play') {
    if (!input.query) {
      throw new Error('query is required for search or play actions.');
    }
    targetUrl = buildSearchUrl(input.query);
  }

  const nav = await navigateTo(targetUrl, input, 'Open YouTube');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: YoutubeToolOutput['data'] | undefined;
  if (input.action === 'play') {
    data = await clickFirstVideo(nav.windowId);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture YouTube view') : undefined;

  const output: YoutubeToolOutput = {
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

  console.log(JSON.stringify(output, null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_youtube] Failed:', error);
  const output: YoutubeToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = 1;
});
