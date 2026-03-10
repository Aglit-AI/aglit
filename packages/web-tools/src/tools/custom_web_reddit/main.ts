#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runSearchAction } from './actions/search';
import { runOpenSubredditAction } from './actions/open-subreddit';
import { runViewPopularAction } from './actions/view-popular';

type BrowserType = 'chrome' | 'safari' | 'firefox' | 'edge';

type RedditAction = 'open' | 'search' | 'open_subreddit' | 'view_popular';

type RedditToolInput = {
  action: RedditAction;
  query?: string;
  subreddit?: string;
  windowId?: string;
  browserType?: BrowserType;
  displayNumber?: number;
  waitMs?: number;
  returnView?: boolean;
};

type RedditToolOutput = {
  success: boolean;
  action: RedditAction;
  query?: string;
  subreddit?: string;
  url?: string;
  title?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  error?: string;
};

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

const BASE_URL = 'https://www.reddit.com';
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

type NormalizedInput = RedditToolInput & {
  action: RedditAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeSubreddit = (value: string): string =>
  value
    .replace(/^https?:\/\/www\.reddit\.com\//i, '')
    .replace(/^r\//i, '')
    .replace(/^\/+|\/+$/g, '');

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as RedditAction;
  const allowed: RedditAction[] = ['open', 'search', 'open_subreddit', 'view_popular'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const subredditRaw = parseString(raw.subreddit);

  return {
    action,
    query: parseString(raw.query),
    subreddit: subredditRaw ? normalizeSubreddit(subredditRaw) : undefined,
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as BrowserType | undefined,
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean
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
  const url = new URL(`${BASE_URL}/search/`);
  url.searchParams.set('q', query);
  return url.toString();
};

const buildSubredditUrl = (subreddit: string): string =>
  `${BASE_URL}/r/${encodeURIComponent(subreddit)}`;

const ACTION_URLS: Record<Exclude<RedditAction, 'search' | 'open_subreddit'>, string> = {
  open: BASE_URL,
  view_popular: `${BASE_URL}/r/popular`,
};

const ACTION_REASONS: Record<RedditAction, string> = {
  open: 'Open Reddit',
  search: 'Search Reddit',
  open_subreddit: 'Open Reddit subreddit',
  view_popular: 'Open Reddit popular feed',
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  const targetUrl = resolveTargetUrl(input, ACTION_URLS, buildSearchUrl, buildSubredditUrl);

  const reason = ACTION_REASONS[input.action] || 'Open Reddit';
  const nav = await navigateTo(targetUrl, input, reason, input.action === 'open');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  if (input.action === 'open') await runOpenAction();
  if (input.action === 'search') await runSearchAction();
  if (input.action === 'open_subreddit') await runOpenSubredditAction();
  if (input.action === 'view_popular') await runViewPopularAction();

  const view = input.returnView ? await captureView(nav.appId, 'Capture Reddit view') : undefined;

  const output: RedditToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    subreddit: input.subreddit,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_reddit] Failed:', error);
  const output: RedditToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
