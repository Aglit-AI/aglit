import type { CodexRequest } from './codex-adapter.cjs';
export type CodexHistoryBinding = {
  version: 1;
  originalDeviceId: string;
  employeeId: string;
  accountNamespace: string;
  threadId: string;
  originalCodexHome: string;
  rolloutPath?: string;
};
/** Issued by the authenticated original runtime; these fields are never HTTP selectors. */
export type CodexHistoryOwner = Omit<CodexHistoryBinding, 'version' | 'threadId' | 'rolloutPath'> & {
  agentName: string;
  assertCurrent(): void | Promise<void>;
  request: CodexRequest;
};
export type CodexHistoryPage = { cursor?: string | null; limit?: number; archived?: boolean };
export function validateCodexHistoryBinding(binding: unknown, scope: Pick<CodexHistoryBinding,
  'originalDeviceId' | 'employeeId' | 'accountNamespace' | 'originalCodexHome'>): Readonly<CodexHistoryBinding>;
export class CodexHistory {
  constructor(owner: CodexHistoryOwner);
  list(options?: CodexHistoryPage & { searchTerm?: string }): Promise<{
    success: true;
    summaries: Array<Record<string, unknown>>;
    nextCursor: string | null;
    hasMore: boolean;
  }>;
  read(threadId: string, options?: CodexHistoryPage): Promise<{
    conversation: Record<string, unknown>;
    nextCursor: string | null;
    hasMore: boolean;
    binding: CodexHistoryBinding;
  }>;
}
