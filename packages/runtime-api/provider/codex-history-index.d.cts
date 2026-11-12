import type { CodexRequest } from './codex-adapter.cjs';
export function createCodexHistoryIndexReader(signal?: AbortSignal): {
  request(home: string, method: string, input: Record<string, unknown>): ReturnType<CodexRequest>;
  close(): Promise<void>;
};
