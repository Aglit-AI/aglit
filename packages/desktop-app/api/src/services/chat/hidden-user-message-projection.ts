export const isInternalQueuedMessageSource = (source: unknown): boolean =>
  typeof source === 'string' &&
  [
    'agent_coordination',
    'hidden_queued_user_message',
    'task_provider_recovery',
    'native_user_input_pending',
  ].includes(source);

export function isOriginalBackgroundTaskRequest(entry: {
  role?: string;
  sequence?: number;
  metadata?: Record<string, unknown>;
}): boolean {
  return (
    entry.role === 'user' &&
    entry.sequence === 1 &&
    entry.metadata?.source === 'p1_chat' &&
    entry.metadata?.sourceDetail === 'background_task_execution'
  );
}

/** Legacy task launch scaffolding can supply a human-readable original ask.
 * Internal queued messages remain private even when they quote that scaffolding.
 */
export function canProjectHiddenTaskLaunch(entry: {
  role?: string;
  content?: unknown;
  metadata?: Record<string, unknown>;
  sequence?: number;
}): boolean {
  if (entry.role !== 'user' || typeof entry.content !== 'string') return false;
  const metadata = entry.metadata;
  if (metadata?.completionProofFollowUp === true || isInternalQueuedMessageSource(metadata?.source))
    return false;
  // Older scheduler launches stored the plain task objective as the first entry,
  // without legacy scaffold labels. Expose that original ask, never later mailbox input.
  if (isOriginalBackgroundTaskRequest(entry)) return true;
  return /(?:^|\n)(?:Task title:|User Request:)/i.test(entry.content);
}
