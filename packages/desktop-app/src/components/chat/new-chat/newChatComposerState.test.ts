import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../../../config/app-execution-context', () => ({
  isElectronDesktopContext: () => false,
}));

import { shouldShowNewChatSpeakAction } from './newChatComposerState';

describe('shouldShowNewChatSpeakAction', () => {
  it('offers voice entry for an empty web composer', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
      })
    ).toBe(true);
  });

  it('keeps send available for attachments', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: true,
      })
    ).toBe(false);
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
