import {
  isTerminalCapacityMessage,
  resolveCompletionApprovalStatus,
} from './useChatDialogController';

describe('isTerminalCapacityMessage', () => {
  it('returns true for terminal capacity indicators', () => {
    expect(isTerminalCapacityMessage('TerminalQuotaError: capacity reached')).toBe(true);
    expect(isTerminalCapacityMessage('Terminal quota exceeded')).toBe(true);
    expect(isTerminalCapacityMessage('terminal capacity limit hit')).toBe(true);
  });

  it('returns false for generic capacity or 429 errors', () => {
    expect(isTerminalCapacityMessage('You have exhausted your capacity on this model.')).toBe(
      false
    );
    expect(isTerminalCapacityMessage('HTTP 429 Too Many Requests')).toBe(false);
  });
});

describe('resolveCompletionApprovalStatus', () => {
  it('marks previously pending approvals as approved on successful completion', () => {
    expect(
      resolveCompletionApprovalStatus({
        completionApprovalStatus: undefined,
        previousApprovalStatus: 'pending',
        isError: false,
      })
    ).toBe('approved');
  });

  it('marks previously pending approvals as rejected on error completion', () => {
    expect(
      resolveCompletionApprovalStatus({
        completionApprovalStatus: undefined,
        previousApprovalStatus: 'pending',
        isError: true,
      })
    ).toBe('rejected');
  });

  it('prefers explicit completion approval status when provided', () => {
    expect(
      resolveCompletionApprovalStatus({
        completionApprovalStatus: 'approved',
        previousApprovalStatus: 'pending',
        isError: true,
      })
    ).toBe('approved');
  });
});
