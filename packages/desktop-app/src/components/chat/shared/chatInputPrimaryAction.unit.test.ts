import { describe, expect, it } from '@jest/globals';

import { resolveChatInputPrimaryActionMode } from './chatInputPrimaryAction';

describe('resolveChatInputPrimaryActionMode', () => {
  it('keeps the microphone control through running and completed voice replies', () => {
    for (const hasAbortAction of [true, false]) {
      expect(
        resolveChatInputPrimaryActionMode({
          hasAbortAction,
          canEnqueueMessage: false,
          showSpeakAction: true,
          keepVoiceAction: true,
        })
      ).toBe('speak');
    }
    expect(
      resolveChatInputPrimaryActionMode({
        hasAbortAction: true,
        canEnqueueMessage: false,
        showSpeakAction: false,
        keepVoiceAction: false,
      })
    ).toBe('stop');
  });
  it('shows Send for queued text while an active request can be stopped', () => {
    expect(
      resolveChatInputPrimaryActionMode({
        hasAbortAction: true,
        canEnqueueMessage: true,
        showSpeakAction: false,
      })
    ).toBe('enqueue');
  });

  it('keeps Stop when an active request has no queued text', () => {
    expect(
      resolveChatInputPrimaryActionMode({
        hasAbortAction: true,
        canEnqueueMessage: false,
        showSpeakAction: false,
      })
    ).toBe('stop');
  });

  it('preserves speak and normal send modes when no request is active', () => {
    expect(
      resolveChatInputPrimaryActionMode({
        hasAbortAction: false,
        canEnqueueMessage: false,
        showSpeakAction: true,
      })
    ).toBe('speak');
    expect(
      resolveChatInputPrimaryActionMode({
        hasAbortAction: false,
        canEnqueueMessage: false,
        showSpeakAction: false,
      })
    ).toBe('send');
  });
});
