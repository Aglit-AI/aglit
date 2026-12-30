// Visibility is independent of work status, membership and permission to approve.
export type AgentChatPolicy = { notifications: boolean; requireReview: boolean };

export function agentChatPolicy(input: { notifications?: unknown; require_review?: unknown }): AgentChatPolicy {
  return { notifications: input.notifications === true, requireReview: input.require_review === true };
}

export function readAgentChatPolicy(record: unknown): AgentChatPolicy | undefined {
  const policy = (record as { agentChatPolicy?: Partial<AgentChatPolicy> } | null)?.agentChatPolicy;
  return typeof policy?.notifications === 'boolean' && typeof policy.requireReview === 'boolean'
    ? { notifications: policy.notifications, requireReview: policy.requireReview } : undefined;
}
