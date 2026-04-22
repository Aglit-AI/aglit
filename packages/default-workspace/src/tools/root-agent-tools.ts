import type { CustomToolRecord } from './crypto-accountant-tools.js';

export const CUSTOM_WEB_WIKIPEDIA_TOOL: CustomToolRecord = {
  id: 'custom_web_wikipedia',
  tool: {
    id: 'custom_web_wikipedia',
    name: 'Wikipedia',
    normalizedName: 'custom_web_wikipedia',
    appIcon: 'W',
    description:
      'Search Wikipedia and open the matching page in a background browser tab for concise factual lookup workflows.',
    categories: ['Search', 'Reference', 'Wikipedia'],
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'The action to run.',
          enum: ['search'],
        },
        query: {
          type: 'string',
          description: 'Wikipedia search query.',
        },
        tabId: {
          description: 'Optional existing browser tab id to reuse.',
          oneOf: [{ type: 'string' }, { type: 'number' }],
        },
        returnView: {
          type: 'boolean',
          description: 'Whether to also capture a desktop view reference.',
        },
      },
      required: ['action', 'query'],
    },
    outputSchema: {
      type: 'object',
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the Wikipedia action succeeded.',
        },
        action: {
          type: 'string',
        },
        query: {
          type: 'string',
        },
        url: {
          type: 'string',
        },
        title: {
          type: 'string',
        },
        tabId: {
          type: 'string',
        },
        appId: {
          type: 'string',
        },
        screenshotPath: {
          type: 'string',
        },
        capturePath: {
          type: 'string',
        },
      },
      required: ['success'],
    },
    type: 'actions',
    isReadOnly: true,
  },
  createdAt: '2026-04-21T00:00:00.000Z',
  updatedAt: '2026-04-21T00:00:00.000Z',
  testCases: [],
  version: 1,
  isLatest: true,
  storage: {
    sessionId: 'default-workspace',
    toolPath: 'default-workspace/custom_web_wikipedia',
  },
};

export const ROOT_AGENT_CUSTOM_TOOLS: CustomToolRecord[] = [CUSTOM_WEB_WIKIPEDIA_TOOL];
