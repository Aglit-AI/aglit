export type ExternalProviderHistory = { key: string; provider: string; sourcePath: string; sourceFormat: string; startedAt: string; files: Record<string, Buffer> };
export function discoverExternalProviderHistory(userHome: string, options?: { excludeKeys?: Set<string> }): Promise<{ candidates: ExternalProviderHistory[]; failures: Array<{provider: string; reason: string}> }>;
export function geminiToClaude(bytes: Buffer, key: string): Buffer;
