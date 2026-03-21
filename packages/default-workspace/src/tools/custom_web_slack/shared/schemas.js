export const WEBSITE_TOOL_INPUT_SCHEMA = {
    type: 'object',
    properties: {
        url: {
            type: 'string',
            description: 'Full URL override to open instead of the default site URL.',
        },
        baseUrl: {
            type: 'string',
            description: 'Base URL override used when building the final URL.',
        },
        website: {
            type: 'string',
            description: 'Website domain override used for labeling output.',
        },
        path: {
            type: 'string',
            description: 'Path appended to the base URL (e.g., "/login").',
        },
        tabId: {
            oneOf: [{ type: 'string' }, { type: 'number' }],
            description: 'Primary browser target identifier. Reuse this tab ID to continue in the same web context.',
        },
        windowId: {
            type: 'string',
            description: 'Optional legacy browser window ID fallback when tabId is not available from the provider.',
        },
        browserType: {
            type: 'string',
            description: 'Browser type override (chrome, safari, firefox, edge).',
        },
        displayNumber: {
            type: 'number',
            description: 'Display number to open the browser on (0 = primary).',
        },
        javascript: {
            type: 'string',
            description: 'Custom JavaScript to execute after navigation.',
        },
        waitMs: {
            type: 'number',
            description: 'Delay in ms after navigation before running inspection.',
        },
        skipInspect: {
            type: 'boolean',
            description: 'Skip JavaScript inspection after navigation.',
        },
    },
};
export const WEBSITE_TOOL_OUTPUT_SCHEMA = {
    type: 'object',
    properties: {
        success: { type: 'boolean' },
        site: { type: 'string' },
        website: { type: 'string' },
        url: { type: 'string' },
        title: { type: 'string' },
        tabId: {
            type: 'string',
            description: 'Primary browser tab ID for continuing the same web context.',
        },
        windowId: { type: 'string' },
        capturePath: { type: 'string' },
        screenshotPath: { type: 'string' },
        pageInfo: {
            type: 'object',
            additionalProperties: true,
            description: 'Structured page inspection data returned by JavaScript.',
        },
    },
};
export const APP_TOOL_INPUT_SCHEMA = {
    type: 'object',
    properties: {
        appId: {
            type: 'string',
            description: 'Bundle ID of the application to view.',
        },
        windowId: {
            type: 'string',
            description: 'Specific window ID to target when viewing.',
        },
        open: {
            type: 'boolean',
            description: 'Open the application before viewing (default true).',
        },
        waitMs: {
            type: 'number',
            description: 'Delay in ms after opening before capturing a view.',
        },
    },
};
export const APP_TOOL_OUTPUT_SCHEMA = {
    type: 'object',
    properties: {
        success: { type: 'boolean' },
        appId: { type: 'string' },
        appName: { type: 'string' },
        windowId: { type: 'string' },
        indexPath: {
            type: 'string',
            description: 'Path to the latest vision index.json for clickable elements.',
        },
        indexUri: {
            type: 'string',
            description: 'Session asset URI for the latest vision index.json.',
        },
        view: {
            type: 'object',
            additionalProperties: true,
            description: 'Raw view payload from p1_desktop view action.',
        },
    },
};
