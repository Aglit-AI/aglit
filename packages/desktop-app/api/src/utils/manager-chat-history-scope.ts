/** Apply only to the authoritative loaded manager configuration, before history reads. */
export function scopeManagerChatHistory(input: {
  role?: string;
  agentId: string;
  toolId: string;
  args: Record<string, unknown>;
}): string | null {
  if (input.role !== 'manager' || input.toolId !== 'p1_chat' ||
      !['list', 'get', 'search'].includes(String(input.args.action))) return null;
  const requested = input.args.agent_id;
  if (requested !== undefined && requested !== input.agentId) {
    return 'Manager chat history is limited to its owning agent. Use p1_employee for authorized employee task evidence.';
  }
  input.args.agent_id = input.agentId;
  return null;
}
