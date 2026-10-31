import fs from 'node:fs';
import path from 'node:path';
import { replaceJsonFileDurablySync } from '../approvals/native-mcp-durable-json';

type FailureKind = 'auth' | 'quota';
const statePath = (sessionPath: string): string => path.join(sessionPath, '.codex-home', '.codex', 'aglit-failure.json');

/** Recovery needs a small terminal status, never a second provider transcript. */
export function recordCodexFailureEvent(sessionPath: string, event: any): void {
  if (event?.type === 'turn.completed') {
    fs.rmSync(statePath(sessionPath), { force: true });
    return;
  }
  if (event?.type !== 'turn.failed' && event?.type !== 'error') return;
  const error = JSON.stringify(event.error ?? event.message ?? '');
  const kind: FailureKind | null = /token_expired|authentication|signing in|sign in|token.*expired|device_not_allowed|device is not enabled/i.test(error)
    ? 'auth' : /\b429\b|too many requests|rate limit|quota|usage limit|purchase more credits|try again at|exceeded retry limit/i.test(error)
      ? 'quota' : null;
  if (!kind) return;
  const file = statePath(sessionPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceJsonFileDurablySync(file, JSON.stringify({ kind, at: Date.now() }) + '\n');
}

export function hasRecentCodexFailure(sessionPath: string, kind: FailureKind, maxAgeMs: number): boolean {
  try {
    const state = JSON.parse(fs.readFileSync(statePath(sessionPath), 'utf8'));
    return state.kind === kind && Number.isFinite(state.at) && state.at <= Date.now() && Date.now() - state.at < maxAgeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
