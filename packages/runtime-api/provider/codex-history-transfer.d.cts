import type { CodexHistoryBinding } from './codex-history.cjs';
export type TransferHistoryScope = Pick<CodexHistoryBinding, 'originalDeviceId' | 'employeeId' | 'accountNamespace' | 'originalCodexHome'> & { assertCurrent(): Promise<void> };
export type CodexHistorySnapshot = { version: 1; sourceThreadId: string; sha256: string } &
  ({ bytes: string; text?: undefined } | { text: string; bytes?: undefined });
export const MAX_HISTORY_BYTES: number;
export function checkCodexHistoryTransfer(scope: TransferHistoryScope, binding: CodexHistoryBinding): Promise<import('node:fs').Stats>;
export function exportCodexHistory(scope: TransferHistoryScope, binding: CodexHistoryBinding, options?: { text?: boolean }): Promise<CodexHistorySnapshot>;
export function importCodexHistory(scope: TransferHistoryScope, snapshot: CodexHistorySnapshot, threadId: string): Promise<CodexHistoryBinding>;
