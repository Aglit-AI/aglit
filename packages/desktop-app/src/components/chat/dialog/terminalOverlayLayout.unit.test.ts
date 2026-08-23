import { shouldFillParentTerminalOverlay } from './terminalOverlayLayout';

describe('terminal overlay layout', () => {
  it('fills only the embedded pane and uses a dialog overlay everywhere else', () => {
    expect(shouldFillParentTerminalOverlay({ embedded: true })).toBe(true);
    expect(
      shouldFillParentTerminalOverlay({
        embedded: false,
        isPublicLayout: true,
        useUniversalWindowedSizing: true,
      })
    ).toBe(false);
  });
});
