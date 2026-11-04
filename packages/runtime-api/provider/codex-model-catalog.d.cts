export const CODEX_CLIENT_VERSION: string;
export type CodexAccountModel = { id: string; name: string };
export function parseCodexAccountModels(data: unknown, source?: 'app-server' | 'backend'): CodexAccountModel[];
export function readCodexModelCatalog(request: (method: string, params: Record<string, unknown>) => Promise<unknown>): Promise<CodexAccountModel[]>;
