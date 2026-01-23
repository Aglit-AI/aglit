#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
const BASE_URL = 'https://app.datadoghq.com';
const DEFAULT_WAIT_MS = 1500;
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
        'view_dashboards',
        'view_alerts',
        'view_monitors',
        'view_logs',
        'view_apm',
        'view_infrastructure',
        'view_incidents',
        'search_logs',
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
const ACTION_URLS = {
    open: BASE_URL,
    view_dashboards: `${BASE_URL}/dashboard/lists`,
    view_alerts: `${BASE_URL}/monitors/triggered`,
    view_monitors: `${BASE_URL}/monitors/manage`,
    view_logs: `${BASE_URL}/logs`,
    view_apm: `${BASE_URL}/apm/traces`,
    view_infrastructure: `${BASE_URL}/infrastructure`,
    view_incidents: `${BASE_URL}/incidents`,
};
const ACTION_REASONS = {
    open: 'Open Datadog',
    view_dashboards: 'View Datadog dashboards',
    view_alerts: 'Check Datadog alerts',
    view_monitors: 'View Datadog monitors',
    view_logs: 'View Datadog logs',
    view_apm: 'View Datadog APM traces',
    view_infrastructure: 'View Datadog infrastructure',
    view_incidents: 'View Datadog incidents',
    search_logs: 'Search Datadog logs',
};
const buildLogsSearchUrl = (query) => {
    const url = new URL(`${BASE_URL}/logs`);
    url.searchParams.set('query', query);
    return url.toString();
};
const run = async () => {
    const rawInput = resolveToolInput();
    const input = normalizeInput(rawInput);
    let targetUrl = ACTION_URLS[input.action] || BASE_URL;
    if (input.action === 'search_logs') {
        if (!input.query) {
            throw new Error('query is required for search_logs action.');
        }
        targetUrl = buildLogsSearchUrl(input.query);
    }
    const reason = ACTION_REASONS[input.action] || 'Open Datadog';
    const nav = await navigateTo(targetUrl, input, reason);
    if (input.waitMs) {
        await sleep(input.waitMs);
    }
    const view = input.returnView ? await captureView(nav.appId, 'Capture Datadog view') : undefined;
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
};
run().catch(error => {
    console.error('[custom_datadog] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = 1;
});
