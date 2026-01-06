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

export const ROOT_AGENT_CUSTOM_TOOLS: CustomToolRecord[] = [
  CUSTOM_SCENARIO_BLOCKCHAIN_WALKTHROUGH_TOOL,
];
