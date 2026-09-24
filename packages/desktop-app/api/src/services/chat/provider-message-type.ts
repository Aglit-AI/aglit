/** Older Codex adapters mislabeled public agent messages as reasoning. Restore
 * their visibility without promoting reasoning or declaring task completion. */
export function providerMessageType(
  role: unknown,
  metadata?: Record<string, unknown>
): 'thought' | 'message' | undefined {
  const type = metadata?.messageType as 'thought' | 'message' | undefined;
  if (
    role === 'assistant' &&
    type === 'thought' &&
    metadata?.provider === 'codex' &&
    metadata.isReasoning !== true &&
    metadata.providerItemType === 'agent_message'
  ) {
    return 'message';
  }
  return type;
}
