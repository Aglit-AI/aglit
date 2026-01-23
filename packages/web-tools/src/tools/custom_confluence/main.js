#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
const FALLBACK_URL = 'https://www.atlassian.com/software/confluence';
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
    const allowed = ['open', 'search', 'open_space', 'open_page'];
    if (!allowed.includes(action)) {
        throw new Error(`Unsupported action "${action}".`);
    }
    const waitMs = parseNumber(raw.waitMs);
    return {
        action,
        siteUrl: parseString(raw.siteUrl),
        query: parseString(raw.query),
        spaceKey: parseString(raw.spaceKey),
        pageId: parseString(raw.pageId),
        pagePath: parseString(raw.pagePath),
        windowId: parseString(raw.windowId),
        browserType: parseString(raw.browserType),
        displayNumber: parseNumber(raw.displayNumber),
        waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
        returnView: parseBoolean(raw.returnView) ?? false,
    };
};
const normalizeSiteUrl = (siteUrl) => siteUrl.replace(/\/$/, '');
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
const run = async () => {
    const rawInput = resolveToolInput();
    const input = normalizeInput(rawInput);
    let targetUrl = FALLBACK_URL;
    if (input.action !== 'open') {
        if (!input.siteUrl) {
            throw new Error('siteUrl is required for Confluence workspace actions.');
        }
        const siteUrl = normalizeSiteUrl(input.siteUrl);
        if (input.action === 'search') {
            if (!input.query) {
                throw new Error('query is required for search action.');
            }
            targetUrl = `${siteUrl}/wiki/search?text=${encodeURIComponent(input.query)}`;
        }
        else if (input.action === 'open_space') {
            if (!input.spaceKey) {
                throw new Error('spaceKey is required for open_space action.');
            }
            targetUrl = `${siteUrl}/wiki/spaces/${encodeURIComponent(input.spaceKey)}`;
        }
        else if (input.action === 'open_page') {
            if (input.pagePath) {
                targetUrl = `${siteUrl}/wiki/${input.pagePath.replace(/^\//, '')}`;
            }
            else if (input.pageId) {
                targetUrl = `${siteUrl}/wiki/pages/${encodeURIComponent(input.pageId)}`;
            }
            else {
                throw new Error('pageId or pagePath is required for open_page action.');
            }
        }
    }
    const nav = await navigateTo(targetUrl, input, 'Open Confluence');
    if (input.waitMs) {
        await sleep(input.waitMs);
    }
    const view = input.returnView
        ? await captureView(nav.appId, 'Capture Confluence view')
        : undefined;
    const output = {
        success: true,
        action: input.action,
        siteUrl: input.siteUrl,
        query: input.query,
        spaceKey: input.spaceKey,
        pageId: input.pageId,
        pagePath: input.pagePath,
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
    console.error('[custom_confluence] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = 1;
});
