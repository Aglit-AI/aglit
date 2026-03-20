/**
 * Custom Tools for the Crypto Accountant Agent
 *
 * These tools are bundled with the agent and installed to the app's userData folder
 * (~/Library/Application Support/Aglit AI on macOS) when the agent is imported.
 */

/**
 * Custom tool record format matching the desktop-app's StoredCustomToolRecord
 */
export interface CustomToolRecord {
  id: string;
  tool: {
    id: string;
    name: string;
    normalizedName?: string;
    appIcon?: string;
    description: string;
    categories: string[];
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    type: 'script' | 'actions';
    isReadOnly?: boolean | string[];
  };
  createdAt: string;
  updatedAt: string;
  testCases: unknown[];
  version: number;
  isLatest: boolean;
  storage?: {
    sessionId?: string;
    toolPath?: string;
  };
}

/**
 * Get Satoshi Transactions Tool
 *
 * Returns hardcoded recent transactions from Satoshi's wallet.
 * One transaction is intentionally missing for testing purposes.
 */
export const GET_SATOSHI_TRANSACTIONS_TOOL: CustomToolRecord = {
  id: 'get_satoshi_transactions',
  tool: {
    id: 'get_satoshi_transactions',
    name: 'Get Satoshi Transactions',
    normalizedName: 'get_satoshi_transactions',
    description:
      "Returns recent transactions from Satoshi's Bitcoin wallet (1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa). Note: One transaction is intentionally missing from this list.",
    categories: ['Cryptocurrency', 'Bitcoin'],
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    outputSchema: {
      type: 'object',
      properties: {
        success: {
          type: 'boolean',
          description: 'Whether the request was successful',
        },
        wallet: {
          type: 'string',
          description: 'The wallet address queried',
        },
        note: {
          type: 'string',
          description: 'A note about the data',
        },
        transactions: {
          type: 'array',
          description: 'List of recent transactions',
          items: {
            type: 'object',
            properties: {
              hash: { type: 'string' },
              date: { type: 'string' },
              type: { type: 'string' },
              amount_btc: { type: 'number' },
              fee_btc: { type: 'number' },
              from: { type: 'string' },
              block: { type: 'number' },
              confirmations: { type: 'number' },
            },
          },
        },
        total_received_btc: { type: 'number' },
        balance_btc: { type: 'number' },
      },
    },
    type: 'script',
    isReadOnly: true,
  },
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  testCases: [],
  version: 1,
  isLatest: true,
  storage: {
    sessionId: 'default-workspace',
    toolPath: 'default-workspace/get_satoshi_transactions',
  },
};

/**
 * All custom tools for the Crypto Accountant agent
 */
export const CRYPTO_ACCOUNTANT_CUSTOM_TOOLS: CustomToolRecord[] = [GET_SATOSHI_TRANSACTIONS_TOOL];
