import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../../../config/app-execution-context', () => ({
  isElectronDesktopContext: () => false,
}));

import { shouldShowNewChatSpeakAction } from './newChatComposerState';

describe('shouldShowNewChatSpeakAction', () => {
  it('offers voice for an empty composer', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
      })
    ).toBe(true);
  });

  it('offers voice while idle', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
      })
    ).toBe(true);
  });

  it('switches to the send action when the composer has text', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: true,
        hasPendingAttachments: false,
      })
    ).toBe(false);
  });
});
