/// <reference types="jest" />
/** @jest-environment node */

import { shouldRequireRuntimeToolApproval } from './approval-runtime-policy';

describe('runtime approval policy', () => {
  const approvalRequest = {
    authenticatedEmployeeTaskDelegation: true,
    requiresApproval: true,
    enableDesktopApprovals: true,
    sessionAutoApprove: false,
    userInitiated: false,
    hiddenToolCallRequested: false,
    executeToolsChildCall: false,
  };

  it('does not let authenticated employee-task delegation bypass approval', () => {
    expect(shouldRequireRuntimeToolApproval(approvalRequest)).toBe(true);
  });

  it.each([
    ['session auto-approval', { sessionAutoApprove: true }],
    ['user initiation', { userInitiated: true }],
    ['hidden execution', { hiddenToolCallRequested: true }],
    ['approved batch child', { executeToolsChildCall: true }],
  ])('preserves the %s bypass', (_name, patch) => {
    expect(shouldRequireRuntimeToolApproval({ ...approvalRequest, ...patch })).toBe(false);
  });
});
