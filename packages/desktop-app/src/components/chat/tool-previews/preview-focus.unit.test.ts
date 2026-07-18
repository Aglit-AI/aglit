import { describe, expect, it } from '@jest/globals';

import { resolveToolPreviewFocusTarget } from './preview-focus-target';

describe('resolveToolPreviewFocusTarget', () => {
  it('uses the exact backend browser tab and window identifiers', () => {
    expect(
      resolveToolPreviewFocusTarget({
        metadata: { tabId: 41, windowId: '1973', displayName: 'Example' },
      })
    ).toEqual({ kind: 'browser-tab', tabId: 41, windowId: '1973' });
  });

  it('uses the exact backend app and window identifiers', () => {
    expect(
      resolveToolPreviewFocusTarget({
        metadata: { appId: 'com.apple.Preview', windowId: 1736 },
      })
    ).toEqual({
      kind: 'desktop-target',
      appId: 'com.apple.Preview',
      windowId: 1736,
    });
  });

  it('prefers an explicit backend focus target over legacy execution fields', () => {
    expect(
      resolveToolPreviewFocusTarget({
        metadata: {
          tabId: 1,
          windowId: 2,
          previewFocusTarget: { kind: 'browser-tab', tabId: 9, windowId: 10 },
        },
      })
    ).toEqual({ kind: 'browser-tab', tabId: 9, windowId: 10 });
  });

  it('does not infer a focus target from provider, app name, or URL', () => {
    expect(
      resolveToolPreviewFocusTarget({
        metadata: {
          provider: 'playwright',
          appName: 'Google Chrome',
          website: 'example.com',
          url: 'https://example.com',
        },
      })
    ).toBeNull();
  });
});
