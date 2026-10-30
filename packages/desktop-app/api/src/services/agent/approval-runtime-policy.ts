export interface RuntimeToolApprovalPolicyInput {
  /** Derived from the canonical password action, never from caller approval claims. */
  credentialConsumption?: boolean;
  /** An explicit per-chat choice overrides legacy automatic/hidden bypasses. */
  consumerApprovalMode?: 'intelligent' | 'read_only' | 'all';
  authenticatedEmployeeTaskDelegation: boolean;
  requiresApproval: boolean;
  /** Code-owned intelligent policy cannot be disabled by legacy autopilot/hidden flags. */
  enforceActionPolicy?: boolean;
  enableDesktopApprovals: boolean;
  sessionAutoApprove: boolean;
  userInitiated: boolean;
  hiddenToolCallRequested: boolean;
  executeToolsChildCall: boolean;
}

export const shouldRequireRuntimeToolApproval = (input: RuntimeToolApprovalPolicyInput): boolean =>
  Boolean(input.credentialConsumption) ||
  (input.requiresApproval &&
    (Boolean(input.enforceActionPolicy) || Boolean(input.consumerApprovalMode) || input.enableDesktopApprovals) &&
    (Boolean(input.enforceActionPolicy) || Boolean(input.consumerApprovalMode) || !input.sessionAutoApprove) &&
    !input.userInitiated &&
    (Boolean(input.enforceActionPolicy) || Boolean(input.consumerApprovalMode) || !input.hiddenToolCallRequested) &&
    !input.executeToolsChildCall);
