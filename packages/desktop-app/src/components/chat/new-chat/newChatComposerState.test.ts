import { describe, expect, it } from '@jest/globals';

import { shouldShowNewChatSpeakAction } from './newChatComposerState';

describe('shouldShowNewChatSpeakAction', () => {
  it('hides the speak action once the shared session store reports an active launch', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
        launchingText: false,
        launchingVoice: false,
        initializingSession: false,
        activeSessionLaunch: true,
      })
    ).toBe(false);
  });

  it('shows the speak action for an idle empty composer', () => {
    expect(
      shouldShowNewChatSpeakAction({
        hasTextDraft: false,
        hasPendingAttachments: false,
        launchingText: false,
        launchingVoice: false,
        initializingSession: false,
      })
    ).toBe(true);
  });
});
