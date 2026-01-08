export interface CustomToolRecord {
  id: string;
  tool: {
    id: string;
    name: string;
    normalizedName?: string;
    description: string;
    categories: string[];
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    type: 'script' | 'actions';
    autoExecute?: boolean | string[];
    appId?: string;
    website?: string;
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
