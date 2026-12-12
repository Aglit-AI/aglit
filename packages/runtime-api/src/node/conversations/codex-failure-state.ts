import fs from 'node:fs';
import path from 'node:path';
import { replaceJsonFileDurablySync } from '../approvals/native-mcp-durable-json';

type FailureKind = 'auth' | 'quota';
const statePath = (sessionPath: string): string => path.join(sessionPath, '.codex-home', '.codex', 'aglit-failure.json');
const turnFailurePath = (sessionPath: string): string => path.join(sessionPath, '.codex-home', '.codex', 'aglit-turn-failure.json');

// Model-side outages (team-pool 503s, provider route exhaustion, dropped streams) that
// clear by themselves. Auth and quota failures are classified first and never match.
// A failed context compaction (422) is not one: it repeats on every retry of a long thread.
const TRANSIENT_FAILURE = /native import verification timed out \(initialize\)|\b50[0234]\b|service unavailable|bad gateway|gateway time-?out|internal server error|server_error|overloaded|model connection unavailable|provider invocation failed|provider[_ ]unavailable|provider request unavailable|stream disconnected|stream (?:closed|ended) before|connection (?:reset|closed|refused|error)|econnreset|etimedout|econnrefused|eai_again|socket hang up|network error|fetch failed|temporarily unavailable|upstream (?:error|connect)/i;

// Codex strips the proxy error code from some native 404s. Match only our explicit
// pre-inference pool rejection on the local Responses route, never a generic 404.
const POOL_ROUTE_REJECTION = /^unexpected status 404 Not Found: (?:This route is not available for the Aglit Account Pool\.|Unsupported team pool request\.), url: http:\/\/127\.0\.0\.1:\d+\/connections\/local(?:%3A|:)(?:aglit-account-pool|team-pool(?:%3A|:)[a-f0-9]{32})\/v1\/responses$/i;

export type CodexTurnFailure = { at: number; message: string; transient: boolean };

/** Recovery needs a small terminal status, never a second provider transcript. */
export function recordCodexFailureEvent(sessionPath: string, event: any): void {
  if (event?.type === 'turn.completed') {
    fs.rmSync(statePath(sessionPath), { force: true });
    fs.rmSync(turnFailurePath(sessionPath), { force: true });
    return;
  }
  if (event?.type !== 'turn.failed' && event?.type !== 'error') return;
  const error = JSON.stringify(event.error ?? event.message ?? '');
  const kind: FailureKind | null = /token_expired|authentication|signing in|sign in|token.*expired|device_not_allowed|device is not enabled/i.test(error)
    ? 'auth' : /\b429\b|too many requests|rate limit|quota|usage limit|purchase more credits|try again at/i.test(error)
      ? 'quota' : null;
  if (event.type === 'turn.failed' || event.willRetry !== true) {
    // The last failure of a turn decides post-failure recovery (retry or todo hint).
    const message = typeof event.error?.message === 'string' ? event.error.message
      : typeof event.message === 'string' ? event.message : error;
    const failurePath = turnFailurePath(sessionPath);
    fs.mkdirSync(path.dirname(failurePath), { recursive: true });
    replaceJsonFileDurablySync(failurePath, JSON.stringify({
      at: Date.now(), message: message.slice(0, 500), transient: !kind && (TRANSIENT_FAILURE.test(error) ||
        event.error?.code === 'team_pool_route_unavailable' || POOL_ROUTE_REJECTION.test(message)),
    } satisfies CodexTurnFailure) + '\n');
  }
  if (!kind) return;
  const file = statePath(sessionPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceJsonFileDurablySync(file, JSON.stringify({ kind, at: Date.now() }) + '\n');
}

export function codexFailureCooldownRemaining(sessionPath: string, maxAgeMs: number, kind?: FailureKind): number {
  try {
    const state = JSON.parse(fs.readFileSync(statePath(sessionPath), 'utf8'));
    const now = Date.now();
    if (!['auth', 'quota'].includes(state.kind) || (kind && state.kind !== kind) ||
        !Number.isFinite(state.at) || state.at > now) return 0;
    return Math.max(0, state.at + maxAgeMs - now);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

export function hasRecentCodexFailure(sessionPath: string, kind: FailureKind, maxAgeMs: number): boolean {
  return codexFailureCooldownRemaining(sessionPath, maxAgeMs, kind) > 0;
}

/** The latest failed turn's error, if no turn has completed since. */
export function readCodexTurnFailure(sessionPath: string, maxAgeMs: number): CodexTurnFailure | null {
  try {
    const state = JSON.parse(fs.readFileSync(turnFailurePath(sessionPath), 'utf8'));
    const now = Date.now();
    if (!Number.isFinite(state.at) || state.at > now || state.at + maxAgeMs < now ||
        typeof state.message !== 'string' || typeof state.transient !== 'boolean') return null;
    return { at: state.at, message: state.message, transient: state.transient };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Native completions bypass the provider event recorder, so the turn owner clears this. */
export function clearCodexTurnFailure(sessionPath: string): void {
  fs.rmSync(turnFailurePath(sessionPath), { force: true });
}
