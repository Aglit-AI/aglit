jest.mock('../../../analytics', () => ({
  analytics: {
    track: jest.fn(),
    identify: jest.fn(),
    reset: jest.fn(),
  },
}));

const {
  isTransientCapacityMessage,
  isTerminalCapacityMessage,
  resolveCompletionApprovalStatus,
  hasAssistantThoughtAfterLastUser,
  shouldQueueTextInputForPendingApproval,
  shouldSuppressSlowTextFillers,
} = require('./useChatDialogController');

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

describe('isTransientCapacityMessage', () => {
  it('returns true for gemini retryable capacity wording', () => {
    expect(
      isTransientCapacityMessage(
        'You have exhausted your capacity on this model. Your quota will reset after 5s.'
      )
    ).toBe(true);
    expect(isTransientCapacityMessage('RetryableQuotaError: capacity throttling')).toBe(true);
  });

  it('returns false for hard plan/upgrade wording', () => {
    expect(
      isTransientCapacityMessage(
        "You've used up your limits for Google for model gemini-2.5-flash. Upgrade your plan."
      )
    ).toBe(false);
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

describe('shouldQueueTextInputForPendingApproval', () => {
  it('returns true only for pending approvals', () => {
    expect(shouldQueueTextInputForPendingApproval('pending')).toBe(true);
    expect(shouldQueueTextInputForPendingApproval('approved')).toBe(false);
    expect(shouldQueueTextInputForPendingApproval('rejected')).toBe(false);
    expect(shouldQueueTextInputForPendingApproval(null)).toBe(false);
  });
});

describe('shouldSuppressSlowTextFillers', () => {
  it('suppresses fillers while an approval is pending', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: 'pending',
        sessionHasPendingApproval: false,
      })
    ).toBe(true);
  });

  it('suppresses fillers when the session still reports a pending approval', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: null,
        sessionHasPendingApproval: true,
      })
    ).toBe(true);
  });

  it('allows fillers when there is no pending approval state', () => {
    expect(
      shouldSuppressSlowTextFillers({
        approvalStatus: 'approved',
        sessionHasPendingApproval: false,
      })
    ).toBe(false);
  });
});

describe('assistant text detection', () => {
  it('treats a final assistant message after the last user as enough to suppress filler', () => {
    const messages = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'done', messageType: 'message' },
    ];
    expect(hasAssistantThoughtAfterLastUser(messages)).toBe(true);
  });
});
