export const isInternalQueuedMessageSource = (source: unknown): boolean =>
  typeof source === 'string' &&
  ['agent_coordination', 'hidden_queued_user_message', 'task_provider_recovery'].includes(source);

/** Legacy task launch scaffolding can supply a human-readable original ask.
 * Internal queued messages remain private even when they quote that scaffolding.
 */
export function canProjectHiddenTaskLaunch(entry: {
  role?: string;
  content?: unknown;
  metadata?: Record<string, unknown>;
}): boolean {
  if (entry.role !== 'user' || typeof entry.content !== 'string') return false;
  const metadata = entry.metadata;
  if (metadata?.completionProofFollowUp === true ||
      isInternalQueuedMessageSource(metadata?.source)) return false;
  return /(?:^|\n)(?:Task title:|User Request:)/i.test(entry.content);
}
