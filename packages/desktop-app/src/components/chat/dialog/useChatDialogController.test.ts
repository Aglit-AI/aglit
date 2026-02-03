import { isTerminalCapacityMessage } from './useChatDialogController';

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
