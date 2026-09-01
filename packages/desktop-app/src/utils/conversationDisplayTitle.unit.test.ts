import { describe, expect, it } from '@jest/globals';

import {
  formatTaskConversationTitle,
  isGenericConversationTitle,
  resolveConversationDisplayTitle,
  softenConversationTitleCaps,
  taskLabelFromConversationTitle,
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

  it('uses the public task id and authoritative task title for task-linked chats', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Stale validator chat title',
        taskId: 'internal-task-id',
        sessionContext: {
          ticketId: 'AGLE-2042',
          task: { name: 'Validate recent chat restoration' },
          titleSource: 'explicit',
        },
      })
    ).toEqual({
      title: 'Validate recent chat restoration',
      hasExplicitTitle: true,
    });
  });

  it('removes an existing task prefix from the visible chat title', () => {
    expect(formatTaskConversationTitle('AGLE-2042', 'AGLE-2042: Validate recent chats')).toBe(
      'Validate recent chats'
    );
  });

  it('removes space-delimited task ids from recent chat search titles', () => {
    expect(formatTaskConversationTitle('', 'AGLE-1933 real send validation')).toBe(
      'real send validation'
    );
    expect(taskLabelFromConversationTitle('AGLE-1933 real send validation')).toBe('AGLE-1933');
  });
});
