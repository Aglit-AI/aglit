import { resolveEmployeePreviewText } from './EmployeeToolPreview';

describe('resolveEmployeePreviewText', () => {
  it('prefers a distinct backend reason without repeating the action label', () => {
    expect(
      resolveEmployeePreviewText(
        { action: 'get', name: 'reconnection test' },
        { actionLabel: 'Checking details', toolReason: 'Checking reconnection test' }
      )
    ).toBe('Checking reconnection test');
  });

  it('falls back to one horizontal action and subject phrase', () => {
    expect(
      resolveEmployeePreviewText(
        { action: 'get', name: 'reconnection test' },
        { actionLabel: 'Checking details', toolReason: 'Checking details' }
      )
    ).toBe('Checking details reconnection test');
  });
});
