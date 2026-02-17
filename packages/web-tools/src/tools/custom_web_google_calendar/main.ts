#!/usr/bin/env -S npx ts-node
import type { GoogleCalendarToolInput, GoogleCalendarToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type GoogleCalendarAction = GoogleCalendarToolInput['action'];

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

type NormalizedInput = GoogleCalendarToolInput & {
  action: GoogleCalendarAction;
  accountIndex: number;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GoogleCalendarAction;
  const allowed: GoogleCalendarAction[] = [
    'open',
    'view_day',
    'view_week',
    'view_month',
    'search_events',
    'create_event',
    'switch_account',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const accountIndex = parseNumber(raw.accountIndex);

  return {
    action,
    query: parseString(raw.query),
    accountIndex: accountIndex !== undefined ? accountIndex : 0,
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as GoogleCalendarToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const buildBaseUrl = (accountIndex: number): string =>
  `https://calendar.google.com/calendar/u/${accountIndex}/r`;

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

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const baseUrl = buildBaseUrl(input.accountIndex);
  let targetUrl = baseUrl;

  if (input.action === 'view_day') {
    targetUrl = `${baseUrl}/day`;
  } else if (input.action === 'view_week') {
    targetUrl = `${baseUrl}/week`;
  } else if (input.action === 'view_month') {
    targetUrl = `${baseUrl}/month`;
  } else if (input.action === 'search_events') {
    if (!input.query) {
      throw new Error('query is required for search_events action.');
    }
    targetUrl = `${baseUrl}/search?q=${encodeURIComponent(input.query)}`;
  } else if (input.action === 'create_event') {
    targetUrl = `${baseUrl}/eventedit`;
  } else if (input.action === 'switch_account') {
    const continueUrl = baseUrl;
    targetUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`;
  }

  const nav = await navigateTo(targetUrl, input, 'Open Google Calendar');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Google Calendar view')
    : undefined;

  const output: GoogleCalendarToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    accountIndex: input.accountIndex,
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
  console.error('[custom_web_google_calendar] Failed:', error);
  const output: GoogleCalendarToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
