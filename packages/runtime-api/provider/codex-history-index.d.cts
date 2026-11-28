import type { CodexRequest } from './codex-adapter.cjs';
export function createCodexHistoryIndexReader(signal?: AbortSignal): {
  request(home: string, method: string, input: Record<string, unknown>, rolloutRoots?: readonly string[], indexHome?: string): ReturnType<CodexRequest>;
  close(): Promise<void>;
};
export function createCodexHistoryListProjection(): (
  scope: readonly string[], home: string, method: string, input: Record<string, unknown>,
  load: () => ReturnType<CodexRequest>, signal?: AbortSignal, indexHome?: string
) => ReturnType<CodexRequest>;
