import { container } from 'tsyringe';

import { PendingUserMessageService } from '../chat/pending-user-message-service';
import type { Trigger, TriggerState } from './trigger';

const POLL_INTERVAL_MS = 5000;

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

  while (Date.now() < deadline) {
    if (options.signal?.aborted) return { kind: 'aborted' };
    state = await trigger.check();
    if (state.triggered) {
      return { kind: 'triggered', state, elapsedSeconds: (Date.now() - startedAt) / 1000 };
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    let source: string | undefined;
    const message = await pending.waitForMessage(
      options.sessionId,
      Math.min(POLL_INTERVAL_MS, remainingMs),
      {
        signal: options.signal,
        onEntry: entry => {
          source = entry.source;
        },
      }
    );
    if (options.signal?.aborted || message === '') return { kind: 'aborted' };
    if (typeof message === 'string') return { kind: 'message', message, source };
  }
  return { kind: 'timeout', state, elapsedSeconds: (Date.now() - startedAt) / 1000 };
}
