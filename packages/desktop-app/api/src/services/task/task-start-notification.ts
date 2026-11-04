import type { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import type { TaskProgressCheckpoint } from './task-progress-update-contract';

/** Start speech is handled here even when delivery fails or another caller owns it. */
export async function deliverTaskStartNotification(
  runtime: Pick<
    DurableTaskRuntimeStore,
    'claimProgressUpdate' | 'releaseProgressUpdate' | 'appendEvent'
  >,
  checkpoint: TaskProgressCheckpoint,
  payload: Record<string, unknown>,
  deliver: () => Promise<boolean>
): Promise<'delivered' | 'deduplicated' | 'retryable'> {
  const eventKey = `task-start-speak:${checkpoint.taskId}:${checkpoint.runId}`;
  const claimed = await runtime.claimProgressUpdate({ runId: checkpoint.runId, eventKey, payload });
  // A lost claim is not delivery evidence. Do not write the interval-zero marker or
  // fall through to a generic speech push while the winning caller is still delivering.
  if (!claimed) return 'deduplicated';
  let delivered = false;
  try {
    delivered = await deliver();
    if (delivered) {
      await runtime.appendEvent({
        runId: checkpoint.runId,
        type: 'task.progress_interval_delivered',
        idempotencyKey: checkpoint.eventKey,
        payload: { ...payload, contentEventKey: eventKey },
      });
      return 'delivered';
    }
    return 'retryable';
  } finally {
    // Keep a successful delivery claim even if recording the marker fails: it
    // must not be sent again. Failed delivery leaves no interval-zero marker.
    if (!delivered)
      await runtime.releaseProgressUpdate({
        eventKey,
        nudgeEventKey: `task-progress-nudge:${checkpoint.taskId}:${checkpoint.runId}:0`,
      });
  }
}
