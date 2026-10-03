export interface RuntimeToolApprovalPolicyInput {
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

export const shouldRequireRuntimeToolApproval = (input: RuntimeToolApprovalPolicyInput): boolean =>
  input.requiresApproval &&
  (Boolean(input.consumerApprovalMode) || input.enableDesktopApprovals) &&
  (Boolean(input.consumerApprovalMode) || !input.sessionAutoApprove) &&
  !input.userInitiated &&
  (Boolean(input.consumerApprovalMode) || !input.hiddenToolCallRequested) &&
  !input.executeToolsChildCall;
