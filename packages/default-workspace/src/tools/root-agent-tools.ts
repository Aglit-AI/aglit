import type { CustomToolRecordDef } from '@aglit-ai/types';

export const CUSTOM_WEB_WIKIPEDIA_TOOL: CustomToolRecordDef = {
  id: 'custom_web_wikipedia',
  tool: {
    id: 'custom_web_wikipedia',
    name: 'Wikipedia',
    normalizedName: 'custom_web_wikipedia',
    displayName: 'Wikipedia',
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
  },
  createdAt: '2026-04-21T00:00:00.000Z',
  updatedAt: '2026-04-21T00:00:00.000Z',
  testCases: [],
  version: 1,
  isLatest: true,
  storage: {
    sessionId: 'default-workspace',
    relativePath: 'tools/custom_web_wikipedia',
  },
};

export const P1_VM_TOOL: CustomToolRecordDef = {
  id: 'p1_vm',
  tool: {
    id: 'p1_vm',
    name: 'P1 VM',
    normalizedName: 'p1_vm',
    displayName: 'VM Manager',
    description:
      'Manage local virtual machines through a provider interface. The current implementation supports Windows Hyper-V lifecycle actions plus guest terminal execution, and macOS Tart lifecycle actions.',
    categories: ['System', 'Virtualization'],
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'stop', 'delete', 'sleep', 'wakeup', 'run_terminal'],
        },
        osType: {
          type: 'string',
          enum: ['windows', 'linux', 'macos'],
        },
        provider: {
          type: 'string',
          enum: ['windows-hyperv', 'macos-tart'],
        },
        vmName: { type: 'string' },
        sourceImagePath: { type: 'string' },
        imageStoreDir: { type: 'string' },
        differencingDiskPath: { type: 'string' },
        memoryStartupBytes: { type: 'number' },
        minimumMemoryBytes: { type: 'number' },
        maximumMemoryBytes: { type: 'number' },
        processorCount: { type: 'number' },
        switchName: { type: 'string' },
        generation: { type: 'number', enum: [1, 2] },
        deleteDisks: { type: 'boolean' },
        username: { type: 'string' },
        password: { type: 'string' },
        command: { type: 'string' },
        timeoutMs: { type: 'number' },
      },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        success: { type: 'boolean' },
        action: { type: 'string' },
        osType: { type: 'string' },
        provider: { type: 'string' },
        platform: { type: 'string' },
        vmName: { type: 'string' },
        state: { type: 'string' },
        status: { type: 'string' },
        diskPath: { type: 'string' },
        message: { type: 'string' },
        error: { type: 'string' },
        stdout: { type: 'string' },
        stderr: { type: 'string' },
        exitCode: { type: 'number' },
        remoteComputerName: { type: ['string', 'null'] },
        remoteUserName: { type: ['string', 'null'] },
        remoteIsAdmin: { type: ['boolean', 'null'] },
      },
    },
    type: 'script',
  },
  createdAt: '2026-04-29T17:15:00.000Z',
  updatedAt: '2026-04-29T17:15:00.000Z',
  testCases: [],
  version: 1,
  isLatest: true,
  storage: {
    sessionId: 'default-workspace',
    relativePath: 'tools/p1_vm',
  },
};

export const ROOT_AGENT_CUSTOM_TOOLS: CustomToolRecordDef[] = [
  CUSTOM_WEB_WIKIPEDIA_TOOL,
  P1_VM_TOOL,
];
