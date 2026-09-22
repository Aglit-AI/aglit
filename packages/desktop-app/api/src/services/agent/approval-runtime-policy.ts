export interface RuntimeToolApprovalPolicyInput {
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
  input.enableDesktopApprovals &&
  !input.sessionAutoApprove &&
  !input.userInitiated &&
  !input.hiddenToolCallRequested &&
  !input.executeToolsChildCall;
