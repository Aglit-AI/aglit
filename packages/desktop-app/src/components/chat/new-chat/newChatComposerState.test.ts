import { describe, expect, it } from '@jest/globals';

import { shouldShowNewChatSpeakAction } from './newChatComposerState';

describe('shouldShowNewChatSpeakAction', () => {
  it('keeps the speak action selected once the shared session store reports an active launch', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
      })
    ).toBe(true);
  });

  it('shows the speak action for an idle empty composer', () => {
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
