import { describe, expect, it } from '@jest/globals';

import { resolveChatInputPrimaryActionMode } from './chatInputPrimaryAction';

describe('resolveChatInputPrimaryActionMode', () => {
  it('keeps Stop while an active request can be stopped, even with queued text', () => {
    expect(
      resolveChatInputPrimaryActionMode({
        hasAbortAction: true,
        canEnqueueMessage: true,
        showSpeakAction: false,
      })
    ).toBe('stop');
  });

  it('shows the enqueue action for queued text when no request is active', () => {
    expect(
      resolveChatInputPrimaryActionMode({
        hasAbortAction: false,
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
