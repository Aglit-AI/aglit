"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.APP_TOOL_OUTPUT_SCHEMA = exports.APP_TOOL_INPUT_SCHEMA = exports.WEBSITE_TOOL_OUTPUT_SCHEMA = exports.WEBSITE_TOOL_INPUT_SCHEMA = void 0;
exports.WEBSITE_TOOL_INPUT_SCHEMA = {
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
        windowId: {
            type: 'string',
            description: 'Reuse an existing browser session window ID.',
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
exports.WEBSITE_TOOL_OUTPUT_SCHEMA = {
    type: 'object',
    properties: {
        success: { type: 'boolean' },
        site: { type: 'string' },
        website: { type: 'string' },
        url: { type: 'string' },
        title: { type: 'string' },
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
exports.APP_TOOL_INPUT_SCHEMA = {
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
exports.APP_TOOL_OUTPUT_SCHEMA = {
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
