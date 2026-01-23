#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
const BASE_URL = 'https://weather.com';
const DEFAULT_WAIT_MS = 1200;
const parseString = (value) => {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
};
const parseNumber = (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return undefined;
    return value;
};
const parseBoolean = (value) => {
    if (typeof value !== 'boolean')
        return undefined;
    return value;
};
const normalizeInput = (raw) => {
    const action = (parseString(raw.action) || 'open');
    const allowed = ['open', 'search'];
    if (!allowed.includes(action)) {
        throw new Error(`Unsupported action "${action}".`);
    }
    const waitMs = parseNumber(raw.waitMs);
    return {
        action,
        query: parseString(raw.query),
        windowId: parseString(raw.windowId),
        browserType: parseString(raw.browserType),
        displayNumber: parseNumber(raw.displayNumber),
        waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
        returnView: parseBoolean(raw.returnView) ?? false,
    };
};
const navigateTo = async (url, input, reason) => {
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
const runBrowserScript = async (windowId, code, reason) => {
    const response = await runTool({
        toolName: 'p1_browser',
        args: { action: 'execute_javascript', windowId, code },
        reason,
    });
    const result = unwrapToolResult(response);
    return result?.result ?? result;
};
const captureView = async (appId, reason) => {
    if (!appId)
        return {};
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
const submitWeatherSearch = async (windowId, query) => {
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
const collectForecast = async (windowId) => {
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
    let data;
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
    const view = input.returnView ? await captureView(nav.appId, 'Capture Weather.com view') : undefined;
    const output = {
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
};
run().catch(error => {
    console.error('[custom_weather] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = 1;
});
