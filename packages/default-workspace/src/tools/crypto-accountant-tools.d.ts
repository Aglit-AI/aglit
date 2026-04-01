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
export declare const GET_SATOSHI_TRANSACTIONS_TOOL: CustomToolRecord;
/**
 * All custom tools for the Crypto Accountant agent
 */
export declare const CRYPTO_ACCOUNTANT_CUSTOM_TOOLS: CustomToolRecord[];
