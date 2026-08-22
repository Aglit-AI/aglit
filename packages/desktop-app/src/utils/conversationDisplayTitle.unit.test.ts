import { describe, expect, it } from '@jest/globals';

import { softenConversationTitleCaps } from './conversationDisplayTitle';

describe('softenConversationTitleCaps', () => {
  it('leaves mixed-case sentences alone', () => {
    expect(softenConversationTitleCaps('Show the original user request')).toBe(
      'Show the original user request'
    );
  });

  it('converts title case lists into sentence case', () => {
    expect(softenConversationTitleCaps('Fix Mini Chat User Message')).toBe(
      'Fix mini chat user message'
    );
  });

  it('keeps ticket ids when softening all-caps titles', () => {
    expect(softenConversationTitleCaps('AGLE-1863 MINI CHAT USER MESSAGE')).toBe(
      'AGLE-1863 mini chat user message'
    );
  });
});
