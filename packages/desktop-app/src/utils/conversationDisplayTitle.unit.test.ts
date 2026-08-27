import { describe, expect, it } from '@jest/globals';

import {
  isGenericConversationTitle,
  resolveConversationDisplayTitle,
  softenConversationTitleCaps,
} from './conversationDisplayTitle';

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

describe('resolveConversationDisplayTitle', () => {
  it('treats literal chat fallbacks as generic', () => {
    expect(isGenericConversationTitle('Chat')).toBe(true);
    expect(isGenericConversationTitle('New Chat')).toBe(true);
  });

  it('prefers a persisted task title over the generic session title', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Chat',
        taskId: 'task-123',
        sessionContext: {
          task: { title: 'Repair customer invoice export' },
        },
      })
    ).toEqual({
      title: 'Repair customer invoice export',
      hasExplicitTitle: true,
    });
  });

  it('keeps a hydrated task title while a generic session payload catches up', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Chat',
        taskId: 'task-123',
        fallback: 'Repair customer invoice export',
      })
    ).toEqual({
      title: 'Repair customer invoice export',
      hasExplicitTitle: true,
    });
  });
});
