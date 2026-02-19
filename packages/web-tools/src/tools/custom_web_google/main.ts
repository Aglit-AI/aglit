#!/usr/bin/env -S npx ts-node
import type { GoogleToolInput, GoogleToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type GoogleAction = GoogleToolInput['action'] | 'google_login_assist' | 'latest_news';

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

const BASE_URL = 'https://www.google.com';
const NEWS_TOP_STORIES_URL = 'https://news.google.com/topstories';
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

type NormalizedInput = Omit<GoogleToolInput, 'action'> & {
  action: GoogleAction;
  waitMs: number;
  returnView: boolean;
  continueUrl?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GoogleAction;
  const allowed: GoogleAction[] = [
    'open',
    'search',
    'search_images',
    'search_news',
    'latest_news',
    'search_maps',
    'open_gmail',
    'open_calendar',
    'switch_account',
    'google_login_assist',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    continueUrl: parseString((raw as any).continueUrl),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as GoogleToolInput['browserType'],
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
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  return url.toString();
};

const buildImageSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('tbm', 'isch');
  return url.toString();
};

const buildNewsSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('tbm', 'nws');
  return url.toString();
};

const buildMapsSearchUrl = (query: string): string =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (
    input.action === 'search' ||
    input.action === 'search_images' ||
    input.action === 'search_news'
  ) {
    if (!input.query) {
      throw new Error('query is required for search action.');
    }
    if (input.action === 'search_images') {
      targetUrl = buildImageSearchUrl(input.query);
    } else if (input.action === 'search_news') {
      targetUrl = buildNewsSearchUrl(input.query);
    } else {
      targetUrl = buildSearchUrl(input.query);
    }
  } else if (input.action === 'latest_news') {
    targetUrl = NEWS_TOP_STORIES_URL;
  } else if (input.action === 'search_maps') {
    if (!input.query) {
      throw new Error('query is required for search_maps action.');
    }
    targetUrl = buildMapsSearchUrl(input.query);
  } else if (input.action === 'open_gmail') {
    targetUrl = 'https://mail.google.com';
  } else if (input.action === 'open_calendar') {
    targetUrl = 'https://calendar.google.com';
  } else if (input.action === 'switch_account') {
    targetUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(BASE_URL)}`;
  } else if (input.action === 'google_login_assist') {
    const continueUrl = input.continueUrl || BASE_URL;
    targetUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`;
  }

  const nav = await navigateTo(targetUrl, input, 'Open Google');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Google view') : undefined;

  const output: GoogleToolOutput = {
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
    ...(input.action === 'google_login_assist'
      ? ({
          data: {
            loginAssist: 'google_account_chooser_opened',
            continueUrl: input.continueUrl || BASE_URL,
            needsUserAction: 'true',
          },
        } as any)
      : {}),
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_google] Failed:', error);
  const output: GoogleToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
