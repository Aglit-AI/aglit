#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
const BASE_URL = 'https://www.google.com';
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
    const allowed = [
        'open',
        'search',
        'search_images',
        'search_news',
        'search_maps',
        'open_gmail',
        'open_calendar',
        'switch_account',
    ];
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
const buildSearchUrl = (query) => {
    const url = new URL(`${BASE_URL}/search`);
    url.searchParams.set('q', query);
    return url.toString();
};
const buildImageSearchUrl = (query) => {
    const url = new URL(`${BASE_URL}/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('tbm', 'isch');
    return url.toString();
};
const buildNewsSearchUrl = (query) => {
    const url = new URL(`${BASE_URL}/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('tbm', 'nws');
    return url.toString();
};
const buildMapsSearchUrl = (query) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
const run = async () => {
    const rawInput = resolveToolInput();
    const input = normalizeInput(rawInput);
    let targetUrl = BASE_URL;
    if (input.action === 'search' ||
        input.action === 'search_images' ||
        input.action === 'search_news') {
        if (!input.query) {
            throw new Error('query is required for search action.');
        }
        if (input.action === 'search_images') {
            targetUrl = buildImageSearchUrl(input.query);
        }
        else if (input.action === 'search_news') {
            targetUrl = buildNewsSearchUrl(input.query);
        }
        else {
            targetUrl = buildSearchUrl(input.query);
        }
    }
    else if (input.action === 'search_maps') {
        if (!input.query) {
            throw new Error('query is required for search_maps action.');
        }
        targetUrl = buildMapsSearchUrl(input.query);
    }
    else if (input.action === 'open_gmail') {
        targetUrl = 'https://mail.google.com';
    }
    else if (input.action === 'open_calendar') {
        targetUrl = 'https://calendar.google.com';
    }
    else if (input.action === 'switch_account') {
        targetUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(BASE_URL)}`;
    }
    const nav = await navigateTo(targetUrl, input, 'Open Google');
    if (input.waitMs) {
        await sleep(input.waitMs);
    }
    const view = input.returnView ? await captureView(nav.appId, 'Capture Google view') : undefined;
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
    };
    console.log(JSON.stringify(output, null, 2));
    process.exit(0);
};
run().catch(error => {
    console.error('[custom_google] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = 1;
});
