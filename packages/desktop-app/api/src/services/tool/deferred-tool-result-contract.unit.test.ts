import {
  buildDeferredActionAudit,
  buildDeferredActionResult,
  buildDeferredPendingReceipt,
  isPendingNativeApprovalRecord,
} from './deferred-tool-result-contract';

describe('deferred tool result contract', () => {
  it('builds one compact pending receipt without raw result-file pointers', () => {
    const receipt = buildDeferredPendingReceipt({
      toolExecutionId: 'exec-123',
      toolName: 'p1_browser',
      timeoutMs: 10_000,
      recoveryTimeoutMs: 90_000,
      sessionAssetPath: '/session-assets/aglit-agle-agent/session-123/tool-use/exec-123.json',
    });

    expect(receipt).toEqual({
      status: 'pending',
      toolExecutionId: 'exec-123',
      toolName: 'p1_browser',
      timeoutMs: 10_000,
      recoveryTimeoutMs: 90_000,
      sessionAssetPath: '/session-assets/aglit-agle-agent/session-123/tool-use/exec-123.json',
      nextAction: {
        tool: 'p1_system',
        action: 'wait',
        tool_execution_id: 'exec-123',
      },
    });
    expect(JSON.stringify(receipt)).not.toContain('toolUseFilePath');
    expect(JSON.stringify(receipt)).not.toContain('/Library/Application Support/');
  });

  it('keeps the full action response in one place and audit metadata compact', () => {
    const result = buildDeferredActionResult({
      status: 'completed',
      toolExecutionId: 'exec-456',
      toolName: 'p1_file',
      isExecuting: false,
      isError: false,
      response: {
        content: [{ type: 'text', text: JSON.stringify({ matches: ['one', 'two'] }) }],
        isError: false,
        _meta: {
          imageAssetUri: '/session-assets/aglit-agle-agent/session-123/proof/result.png',
        },
      },
    });
    const audit = buildDeferredActionAudit(result);

    expect(result.response).toEqual(
      expect.objectContaining({
        content: expect.any(Array),
        _meta: expect.objectContaining({
          imageAssetUri: '/session-assets/aglit-agle-agent/session-123/proof/result.png',
        }),
      })
    );
    expect(audit).toEqual({
      action: 'view_tool_result',
      status: 'completed',
      toolExecutionId: 'exec-456',
      toolName: 'p1_file',
      isExecuting: false,
      isError: false,
    });
    expect(audit).not.toHaveProperty('response');
  });

  it('preserves terminal error details in the canonical response', () => {
    const result = buildDeferredActionResult({
      status: 'failed',
      toolExecutionId: 'exec-error',
      toolName: 'p1_browser',
      isExecuting: false,
      isError: true,
      fallbackHint: 'Reuse tab 42.',
      response: {
        content: [{ type: 'text', text: 'Navigation failed: tab closed.' }],
        isError: true,
      },
    });

    expect(result.response).toEqual(
      expect.objectContaining({
        content: [{ type: 'text', text: 'Navigation failed: tab closed.' }],
        isError: true,
      })
    );
    expect(result.fallbackHint).toBe('Reuse tab 42.');
  });

  it('recognizes pending native approval records as still blocked', () => {
    expect(
      isPendingNativeApprovalRecord({
        content: 'PENDING_APPROVAL',
        metadata: { approvalStatus: 'pending', isExecuting: false },
      })
    ).toBe(true);
    expect(
      isPendingNativeApprovalRecord({
        response: { status: 'pending_approval' },
        metadata: { isExecuting: false },
      })
    ).toBe(true);
    expect(
      isPendingNativeApprovalRecord({
        metadata: { isExecuting: false, approvalStatus: 'approved' },
        response: { content: [{ type: 'text', text: 'pushed' }] },
      })
    ).toBe(false);
  });
});
