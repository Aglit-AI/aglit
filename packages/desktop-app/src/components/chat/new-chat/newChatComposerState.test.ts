import { describe, expect, it } from '@jest/globals';

import { shouldShowNewChatSpeakAction } from './newChatComposerState';

describe('shouldShowNewChatSpeakAction', () => {
  it('keeps voice entry disabled for an empty composer', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
      })
    ).toBe(false);
  });

  it('keeps voice entry disabled while idle', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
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
