export type ConsumerToolApprovalMode = 'intelligent' | 'read_only' | 'all';

export const consumerToolApprovalMode = (value: unknown): ConsumerToolApprovalMode | null =>
  value === 'intelligent' || value === 'read_only' || value === 'all' ? value : null;

export function consumerToolRequiresApproval(input: {
  mode: ConsumerToolApprovalMode;
  readOnly: boolean;
  riskScore: number | null;
  sensitive: boolean;
  /** Decision from the code-owned action policy; never from the agent score. */
  policyRequiresApproval?: boolean | null;
}): boolean {
  if (input.mode === 'all') return true;
  if (input.sensitive) return true;
  if (input.mode === 'read_only') return !input.readOnly;
  // An agent-supplied score may increase caution, never authorize a write.
  if (input.riskScore !== null && input.riskScore > 75) return true;
  return !input.readOnly && input.policyRequiresApproval !== false;
}
