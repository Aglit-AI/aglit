export type ConsumerToolApprovalMode = 'intelligent' | 'read_only' | 'all';

export interface RuntimeToolApprovalPolicyInput {
  /** Derived from the canonical password action, never from caller approval claims. */
  credentialConsumption?: boolean;
  /** An explicit per-chat choice overrides legacy automatic/hidden bypasses. */
  consumerApprovalMode?: 'intelligent' | 'read_only' | 'all';
  authenticatedEmployeeTaskDelegation: boolean;
  requiresApproval: boolean;
  enableDesktopApprovals: boolean;
  sessionAutoApprove: boolean;
  userInitiated: boolean;
  hiddenToolCallRequested: boolean;
  executeToolsChildCall: boolean;
}

export function consumerToolApprovalMode(value: unknown): ConsumerToolApprovalMode | null;
export function consumerToolRequiresApproval(input: {
  mode: ConsumerToolApprovalMode;
  readOnly: boolean;
  riskScore: number | null;
  sensitive: boolean;
}): boolean;
export function shouldRequireRuntimeToolApproval(input: RuntimeToolApprovalPolicyInput): boolean;
