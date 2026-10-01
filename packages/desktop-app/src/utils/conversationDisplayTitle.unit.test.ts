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
  it('replaces a reply notification heading with the first hydrated user request', () => {
    expect(resolveConversationDisplayTitle({
      title: 'Brian replied',
      messages: [
        { role: 'assistant', content: 'Notification excerpt' },
        { role: 'user', content: 'Create a concise launch checklist for the mobile app' },
        { role: 'user', content: 'Later follow-up should not rename the conversation' },
      ],
    })).toEqual({ title: 'Create a concise launch checklist for the mobile', hasExplicitTitle: false });
  });

  it('does not use notification placeholder text as a conversation name', () => {
    expect(resolveConversationDisplayTitle({
      title: 'Approval required',
      sessionContext: { __aglitPlaceholderSnapshot: true },
      fallback: 'Prepare mobile launch',
    }).title).toBe('Prepare mobile launch');
  });

  it('preserves an explicitly chosen title ending in replied and ordinary persisted titles', () => {
    const messages = [{ role: 'user', content: 'Create a launch checklist' }];
    expect(resolveConversationDisplayTitle({
      title: 'Brian replied', sessionContext: { titleSource: 'explicit' }, messages,
    })).toEqual({ title: 'Brian replied', hasExplicitTitle: true });
    expect(resolveConversationDisplayTitle({ title: 'Saved launch plan', messages }).title)
      .toBe('Saved launch plan');
  });

  it('hydrates the current task title over a reply notification label or stale session context', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Mike replied',
        persistedTaskTitle: 'Current release work',
        sessionContext: { taskTitle: 'Old task name', titleSource: 'agent' },
        taskId: 'AGLI-2568',
      })
    ).toEqual({ title: 'Current release work', hasExplicitTitle: true });
    expect(
      resolveConversationDisplayTitle({
        title: 'A normal chat title',
        persistedTaskTitle: '',
      }).title
    ).toBe('A normal chat title');
  });

  it('treats literal chat fallbacks as generic', () => {
    expect(isGenericConversationTitle('Chat')).toBe(true);
    expect(isGenericConversationTitle('New Chat')).toBe(true);
  });

  it('treats browser action and debug output as internal titles', () => {
    expect(isGenericConversationTitle('CLICKED 738 391')).toBe(true);
    expect(isGenericConversationTitle('Clicked at (738, 391)')).toBe(true);
    expect(isGenericConversationTitle('Debug: https://example.com')).toBe(true);
    expect(isGenericConversationTitle('p1_browser session')).toBe(true);
  });

  it('falls back from browser action output to a real conversation title', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'CLICKED 738 391',
        sessionContext: {
          firstUserMessage: 'Review the account settings page',
        },
      })
    ).toEqual({
      title: 'Review the account settings page',
      hasExplicitTitle: false,
    });
  });

  it('prefers a linked task title over a later specific session retitle', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Inspect git status',
        sessionContext: {
          task: { name: 'Revise root agent prompt' },
          titleSource: 'agent',
        },
      })
    ).toEqual({
      title: 'Revise root agent prompt',
      hasExplicitTitle: true,
    });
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

  it('keeps the persisted chat title when recent preview messages change', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Fix Recent Chat Titles',
        sessionContext: {
          recentPreviewFirstMessage: 'Can you fix the recent chats panel?',
          recentPreviewLatestMessage: 'This is the newest message in the chat',
        },
      })
    ).toEqual({
      title: 'Fix recent chat titles',
      hasExplicitTitle: false,
    });
  });

  it('keeps the original chat title instead of a resume or first-message rewrite', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Fix production stream tab retention',
        sessionContext: {
          ticketId: 'AGLE-2105',
          titleSource: 'agent',
          firstUserMessage:
            "To be clear if it switches tabs and changes to black, that's the bug...",
          recentPreviewLatestMessage: 'Resume on the repaired packaged runtime.',
        },
      })
    ).toEqual({
      title: 'Fix production stream tab retention',
      hasExplicitTitle: true,
    });
  });

  it('treats continuation follow-ups as generic titles', () => {
    expect(
      isGenericConversationTitle('Continue this same native session. Verify the stream.')
    ).toBe(true);
    expect(isGenericConversationTitle('Resume on the repaired packaged runtime')).toBe(true);
    expect(isGenericConversationTitle('Continue from where you left off.')).toBe(true);
    expect(isGenericConversationTitle('Continue terminal work')).toBe(true);
  });

  it('keeps the linked task title when the session was retitled Continue...', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Continue terminal work',
        taskId: 'faab5bbd-0dfd-4583-9ee6-73722cc5e559',
        sessionContext: {
          ticketId: 'AGLE-2122',
          task: { name: 'Revise root agent prompt' },
          titleSource: 'agent',
        },
      })
    ).toEqual({
      title: 'Revise root agent prompt',
      hasExplicitTitle: true,
    });
  });

  it('does not keep continuation follow-up text as the visible recents title', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'Continue from where you left off.',
        sessionContext: {
          titleSource: 'first_message',
          firstUserMessage: 'Continue from where you left off.',
        },
        fallback: 'Fix recents titles',
      })
    ).toEqual({
      title: 'Fix recents titles',
      hasExplicitTitle: false,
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

  it('keeps mixed-case titles after stripping a task id prefix', () => {
    expect(
      resolveConversationDisplayTitle({
        title: 'AGLE-2105 Stream Recovery',
        sessionContext: { ticketId: 'AGLE-2105' },
      })
    ).toEqual({
      title: 'Stream Recovery',
      hasExplicitTitle: false,
    });
  });
});
