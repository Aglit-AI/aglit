#!/usr/bin/env -S npx ts-node
import type { WeatherToolInput, WeatherToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type WeatherAction = WeatherToolInput['action'];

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

const BASE_URL = 'https://weather.com';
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

type NormalizedInput = WeatherToolInput & {
  action: WeatherAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as WeatherAction;
  const allowed: WeatherAction[] = ['open', 'search'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as WeatherToolInput['browserType'],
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
  return result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;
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

const submitWeatherSearch = async (windowId: string, query: string) => {
  const script = `(() => {
  const candidates = Array.from(document.querySelectorAll('input[type="search"], input[aria-label*="Search"], input[placeholder*="Search"], input[aria-label*="Location"]'));
  const input = candidates.find(el => el instanceof HTMLInputElement) || null;
  if (!input) {
    return { submitted: false };
  }
  input.focus();
  input.value = ${JSON.stringify(query)};
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { submitted: true };
})()`;

  return runBrowserScript(windowId, script, 'Search Weather.com');
};

const collectForecast = async (windowId: string) => {
  const script = `(() => {
  const normalize = value => (value || '').toString().trim().replace(/\\s+/g, ' ');
  const pickText = selectors => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el && normalize(el.textContent)) return normalize(el.textContent);
    }
    return null;
  };
  const temperature = pickText([
    '[data-testid=\"TemperatureValue\"]',
    '.CurrentConditions--tempValue--zUBSz',
    '.CurrentConditions--primary--2DOqs [data-testid=\"TemperatureValue\"]'
  ]);
  const condition = pickText([
    '[data-testid=\"wxPhrase\"]',
    '.CurrentConditions--phraseValue--mZC_p'
  ]);
  const hi = pickText([
    '[data-testid=\"TemperatureValue\"] + [data-testid=\"TemperatureValue\"]',
    '.CurrentConditions--tempHiLoValue--3T1DG'
  ]);
  const low = pickText([
    '.CurrentConditions--tempHiLoValue--3T1DG'
  ]);
  return { temperature, condition, hi, low };
})()`;

  return runBrowserScript(windowId, script, 'Collect Weather.com forecast');
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const nav = await navigateTo(BASE_URL, input, 'Open Weather.com');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: WeatherToolOutput['data'] | undefined;
  if (input.action === 'search') {
    if (!input.query) {
      throw new Error('query is required for search action.');
    }
    data = await submitWeatherSearch(nav.windowId, input.query);
    await sleep(1200);
    data = {
      ...(data || {}),
      ...(await collectForecast(nav.windowId)),
    };
  }

  if (input.action === 'open') {
    data = await collectForecast(nav.windowId);
  }

  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Weather.com view')
    : undefined;

  const output: WeatherToolOutput = {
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
  console.error('[custom_web_weather] Failed:', error);
  const output: WeatherToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
