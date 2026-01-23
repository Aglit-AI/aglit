#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
const BASE_URL = 'https://linear.app';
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
        'open_workspace',
        'view_my_issues',
        'search_issues',
        'open_issue',
        'open_project',
    ];
    if (!allowed.includes(action)) {
        throw new Error(`Unsupported action "${action}".`);
    }
    const waitMs = parseNumber(raw.waitMs);
    return {
        action,
        workspaceSlug: parseString(raw.workspaceSlug),
        query: parseString(raw.query),
        issueId: parseString(raw.issueId),
        projectId: parseString(raw.projectId),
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
const requireWorkspace = (input) => {
    if (!input.workspaceSlug) {
        throw new Error('workspaceSlug is required for this action.');
    }
    return input.workspaceSlug;
};
const run = async () => {
    const rawInput = resolveToolInput();
    const input = normalizeInput(rawInput);
    let targetUrl = BASE_URL;
    if (input.action !== 'open') {
        const slug = requireWorkspace(input);
        if (input.action === 'open_workspace') {
            targetUrl = `${BASE_URL}/${slug}`;
        }
        else if (input.action === 'view_my_issues') {
            targetUrl = `${BASE_URL}/${slug}/my-issues`;
        }
        else if (input.action === 'search_issues') {
            if (!input.query) {
                throw new Error('query is required for search_issues action.');
            }
            targetUrl = `${BASE_URL}/${slug}/search?query=${encodeURIComponent(input.query)}`;
        }
        else if (input.action === 'open_issue') {
            if (!input.issueId) {
                throw new Error('issueId is required for open_issue action.');
            }
            targetUrl = `${BASE_URL}/${slug}/issue/${encodeURIComponent(input.issueId)}`;
        }
        else if (input.action === 'open_project') {
            if (!input.projectId) {
                throw new Error('projectId is required for open_project action.');
            }
            targetUrl = `${BASE_URL}/${slug}/project/${encodeURIComponent(input.projectId)}`;
        }
    }
    const nav = await navigateTo(targetUrl, input, 'Open Linear');
    if (input.waitMs) {
        await sleep(input.waitMs);
    }
    const view = input.returnView ? await captureView(nav.appId, 'Capture Linear view') : undefined;
    const output = {
        success: true,
        action: input.action,
        workspaceSlug: input.workspaceSlug,
        query: input.query,
        issueId: input.issueId,
        projectId: input.projectId,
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
    console.error('[custom_linear] Failed:', error);
    const output = {
        success: false,
        action: 'open',
        error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = 1;
});
