import type { CustomToolRecord } from './crypto-accountant-tools.js';

export const CUSTOM_SCENARIO_BLOCKCHAIN_WALKTHROUGH_TOOL: CustomToolRecord = {
  id: 'custom_scenario_blockchain_walkthrough',
  tool: {
    id: 'custom_scenario_blockchain_walkthrough',
    name: 'custom_scenario_blockchain_walkthrough',
    normalizedName: 'custom_scenario_blockchain_walkthrough',
    description:
      'Narrated blockchain walkthrough that opens an explorer, stages trimmed data into a Google Sheet, and calls out the removed transaction.',
    categories: ['Demo', 'crypto'],
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Wallet address to inspect' },
        explorerUrl: { type: 'string', description: 'Explorer URL to open' },
        introPhrase: { type: 'string', description: 'Spoken intro phrase for the scenario' },
        sheetUrl: { type: 'string', description: 'Google Sheet URL to stage data in' },
      },
    },
    outputSchema: { type: 'object' },
    type: 'script',
  },
  testCases: [],
  createdAt: '2025-02-12T00:00:00.000Z',
  updatedAt: '2025-02-12T00:00:00.000Z',
  version: 0,
  isLatest: true,
  storage: {
    sessionId: 'published-agents',
    toolPath: 'published-agents/custom_scenario_blockchain_walkthrough',
  },
};

export const CUSTOM_SCENARIO_LUCAS_INTRO_SHOWCASE_TOOL: CustomToolRecord = {
  id: 'custom_scenario_lucas_intro_showcase',
  tool: {
    id: 'custom_scenario_lucas_intro_showcase',
    name: 'custom_scenario_lucas_intro_showcase',
    normalizedName: 'custom_scenario_lucas_intro_showcase',
    description:
      'Lucas spotlights terminal, browser, and native app control: runs hello world in a terminal, pulls Yahoo headlines, and fills a Numbers sheet with a checkerboard plus a pawn move.',
    categories: ['Demo', 'intro'],
    inputSchema: {
      type: 'object',
      properties: {
        newsUrl: {
          type: 'string',
          description: 'Override the news site to browse (default Yahoo News)',
        },
        checkerboardSize: {
          type: 'number',
          description: 'Checkerboard dimension (N x N). Defaults to 8 and clamps between 4 and 20.',
        },
        introLine: {
          type: 'string',
          description: 'Intro line for the avatar to speak before running the demo',
        },
      },
    },
    outputSchema: { type: 'object' },
    type: 'script',
  },
  testCases: [],
  createdAt: '2025-02-20T00:00:00.000Z',
  updatedAt: '2025-02-20T00:00:00.000Z',
  version: 0,
  isLatest: true,
  storage: {
    sessionId: 'published-agents',
    toolPath: 'published-agents/custom_scenario_lucas_intro_showcase',
  },
};

export const ROOT_AGENT_CUSTOM_TOOLS: CustomToolRecord[] = [
  CUSTOM_SCENARIO_BLOCKCHAIN_WALKTHROUGH_TOOL,
  CUSTOM_SCENARIO_LUCAS_INTRO_SHOWCASE_TOOL,
];
