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

  it('requires native credential approval despite all legacy bypasses', () => {
    expect(
      shouldRequireRuntimeToolApproval({
        ...approvalRequest,
        credentialConsumption: true,
        requiresApproval: false,
        enableDesktopApprovals: false,
        sessionAutoApprove: true,
        userInitiated: true,
        hiddenToolCallRequested: true,
        executeToolsChildCall: true,
      })
    ).toBe(true);
  });

  it.each(['intelligent', 'read_only', 'all'] as const)(
    'honors explicit %s despite legacy automatic and hidden settings',
    consumerApprovalMode => {
      expect(
        shouldRequireRuntimeToolApproval({
          ...approvalRequest,
          consumerApprovalMode,
          sessionAutoApprove: true,
          hiddenToolCallRequested: true,
          enableDesktopApprovals: false,
        })
      ).toBe(true);
      expect(
        shouldRequireRuntimeToolApproval({
          ...approvalRequest,
          consumerApprovalMode,
          requiresApproval: false,
        })
      ).toBe(false);
      expect(
        shouldRequireRuntimeToolApproval({
          ...approvalRequest,
          consumerApprovalMode,
          userInitiated: true,
        })
      ).toBe(false);
    }
  );

  it.each([
    ['session auto-approval', { sessionAutoApprove: true }],
    ['user initiation', { userInitiated: true }],
    ['hidden execution', { hiddenToolCallRequested: true }],
    ['approved batch child', { executeToolsChildCall: true }],
  ])('preserves the %s bypass', (_name, patch) => {
    expect(shouldRequireRuntimeToolApproval({ ...approvalRequest, ...patch })).toBe(false);
  });
});
