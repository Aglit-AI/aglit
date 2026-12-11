import type { CodexRequest } from './codex-adapter.cjs';
export function scopedCodexHistoryRequest(request: CodexRequest, home: string): CodexRequest;
export function normalizeNativeRolloutPath(value: string): string;
export function originalWindowsRollout(home: string, value: unknown): string | undefined;
export function sameNativeRollout(home: string, left: unknown, right: unknown): boolean;
