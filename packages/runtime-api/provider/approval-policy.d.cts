export type ConsumerToolApprovalMode = 'intelligent' | 'read_only' | 'all';

export interface RuntimeToolApprovalPolicyInput {
  /** Derived from the canonical password action, never from caller approval claims. */
  credentialConsumption?: boolean;
  /** An explicit per-chat choice overrides legacy automatic/hidden bypasses. */
  consumerApprovalMode?: 'intelligent' | 'read_only' | 'all';
  authenticatedEmployeeTaskDelegation: boolean;
  enforceActionPolicy?: boolean;
  requiresApproval: boolean;
  /** Code-owned intelligent policy cannot be disabled by legacy autopilot/hidden flags. */
  enforceActionPolicy?: boolean;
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
  policyRequiresApproval?: boolean | null;
}): boolean;
export function shouldRequireRuntimeToolApproval(input: RuntimeToolApprovalPolicyInput): boolean;
