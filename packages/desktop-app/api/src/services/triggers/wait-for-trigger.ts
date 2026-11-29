import { container } from 'tsyringe';

import { PendingUserMessageService } from '../chat/pending-user-message-service';
import type { Trigger, TriggerState } from './trigger';

/** Only for triggers with no change feed. Subscribed triggers wait on events alone. */
const UNSUBSCRIBED_RECHECK_MS = 5000;

export type TriggerWaitResult =
  | { kind: 'triggered' | 'timeout'; state: TriggerState; elapsedSeconds: number }
  | { kind: 'message'; message: string; source?: string }
  | { kind: 'aborted' };

export async function waitForTrigger(
  trigger: Trigger,
  options: { sessionId: string; timeoutSeconds: number; signal?: AbortSignal }
): Promise<TriggerWaitResult> {
  const startedAt = Date.now();
  const deadline = startedAt + options.timeoutSeconds * 1000;
  const pending = container.resolve(PendingUserMessageService);
  let state: TriggerState = { triggered: false, status: 'unknown' };
  // Subscribe before the first check so a change between the two is never missed.
  let changed = false;
  let wake: (() => void) | undefined;
  let release: (() => void) | undefined;
  try {
    if (options.signal?.aborted) return { kind: 'aborted' };
    if (trigger.subscribe) {
      try {
        release = await trigger.subscribe(() => {
          changed = true;
          wake?.();
        });
      } catch (error) {
        if (options.signal?.aborted) return { kind: 'aborted' };
        throw new Error('Task change feed is unavailable; the wait could not start.', { cause: error });
      }
    }

    while (Date.now() < deadline) {
      if (options.signal?.aborted) return { kind: 'aborted' };
      changed = false;
      state = await trigger.check();
      if (state.triggered) {
        return { kind: 'triggered', state, elapsedSeconds: (Date.now() - startedAt) / 1000 };
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      if (changed) continue;
      // A change ends this message wait early (as a null result) so the loop re-checks.
      const round = new AbortController();
      const forwardAbort = () => round.abort();
      options.signal?.addEventListener('abort', forwardAbort, { once: true });
      if (options.signal?.aborted) round.abort();
      wake = forwardAbort;
      let source: string | undefined;
      let message: string | null;
      try {
        message = await pending.waitForMessage(
          options.sessionId,
          release ? remainingMs : Math.min(UNSUBSCRIBED_RECHECK_MS, remainingMs),
          {
            signal: round.signal,
            onEntry: entry => {
              source = entry.source;
            },
          }
        );
      } finally {
        wake = undefined;
        options.signal?.removeEventListener('abort', forwardAbort);
      }
      if (options.signal?.aborted || message === '') return { kind: 'aborted' };
      if (typeof message === 'string') return { kind: 'message', message, source };
    }
    return { kind: 'timeout', state, elapsedSeconds: (Date.now() - startedAt) / 1000 };
  } finally {
    release?.();
  }
}
