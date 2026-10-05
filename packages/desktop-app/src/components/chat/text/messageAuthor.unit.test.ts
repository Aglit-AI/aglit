import {
  getMessageAuthor,
  getPersistedMessageSpeaker,
  resolveFallbackRequestMetadata,
  resolveMessageSenderLabel,
} from './messageAuthor';

describe('message author presentation', () => {
  it.each([true, false])(
    'labels generated previews without inventing a sender (task=%s)',
    isTask => {
      const message = {
        metadata: resolveFallbackRequestMetadata(undefined, isTask),
      };
      expect(
        resolveMessageSenderLabel({
          message,
          isAssistantMessage: false,
          requesterEmail: 'allen@aglit.ai',
        })
      ).toBe(isTask ? 'Task preview' : 'Chat preview');
      expect(getPersistedMessageSpeaker(message)).toBeNull();
    }
  );

  it('preserves a hidden request author and excludes internal prompt metadata', () => {
    const author = { kind: 'agent', id: 'mike', displayName: 'Mike' };
    const metadata = resolveFallbackRequestMetadata(
      { metadata: { author, source: 'p1_chat', internalOnly: 'secret' } },
      true
    );
    expect(metadata).toEqual({ author, source: 'p1_chat' });
    expect(
      resolveMessageSenderLabel({
        message: { metadata },
        isAssistantMessage: false,
      })
    ).toBe('Mike · Agent follow-up');
  });

  it('keeps an unattributed hidden authored message unknown even inside a task', () => {
    const metadata = resolveFallbackRequestMetadata({ metadata: {} }, true);
    expect(
      resolveMessageSenderLabel({
        message: { metadata },
        isAssistantMessage: false,
      })
    ).toBe('Unknown sender');
  });
  it('distinguishes a same-agent handoff from the receiving assistant reply', () => {
    const message = {
      metadata: {
        source: 'manager_task_follow_up',
        author: { kind: 'agent', id: 'aglit-agle-agent', displayName: 'Agle' },
      },
    };
    expect(
      resolveMessageSenderLabel({
        message,
        isAssistantMessage: false,
        agentName: 'Agle',
      })
    ).toBe('Agle · Agent follow-up');
    expect(
      resolveMessageSenderLabel({
        message,
        isAssistantMessage: true,
        agentName: 'Agle',
      })
    ).toBe('Agle');
  });
  it('renders the backend speaker independently of the provider message role', () => {
    expect(
      getMessageAuthor({
        metadata: {
          author: {
            kind: 'agent',
            id: 'reviewer',
            displayName: 'Song (Reviewer)',
            role: 'reviewer',
          },
        },
      })
    ).toEqual({
      id: 'reviewer',
      displayName: 'Song (Reviewer)',
      role: 'reviewer',
    });
  });

  it('does not infer an author from routing fields or prose', () => {
    expect(
      getMessageAuthor({
        metadata: { agentId: 'reviewer', source: 'reviewer' },
      })
    ).toBeNull();
    expect(getMessageAuthor({ metadata: { author: { id: 'reviewer' } } })).toBeNull();
  });

  it('keeps human senders out of agent follow-up attribution', () => {
    const message = {
      metadata: {
        author: { kind: 'user', id: 'allen@aglit.ai', displayName: 'Allen' },
      },
    };
    expect(getMessageAuthor(message)).toBeNull();
    expect(getPersistedMessageSpeaker(message)).toEqual({
      kind: 'user',
      id: 'allen@aglit.ai',
      displayName: 'Allen',
    });
  });

  it('labels authenticated human and manager speakers without falling back to You', () => {
    expect(
      resolveMessageSenderLabel({
        message: {
          metadata: {
            author: {
              kind: 'user',
              id: 'allen@aglit.ai',
              displayName: 'Allen',
            },
          },
        },
        isAssistantMessage: false,
        requesterEmail: 'other@aglit.ai',
      })
    ).toBe('Allen');
    expect(
      resolveMessageSenderLabel({
        message: {
          metadata: {
            source: 'manager_task_follow_up',
            author: {
              kind: 'agent',
              id: 'aglit-mike-agent',
              displayName: 'Mike',
            },
          },
        },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Mike · Agent follow-up');
  });

  it('does not infer an unlabeled sender from the task requester', () => {
    expect(
      resolveMessageSenderLabel({
        message: { metadata: { source: 'display_user_request' } },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Unknown sender');
    expect(
      resolveMessageSenderLabel({
        message: { metadata: { source: 'tool_rejection_reason' } },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Unknown sender');
    expect(
      resolveMessageSenderLabel({
        message: { metadata: { source: 'manager_task_follow_up' } },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Unknown sender');
    expect(
      resolveMessageSenderLabel({
        message: { metadata: { source: 'display_user_request' } },
        isAssistantMessage: false,
      })
    ).toBe('Unknown sender');
  });

  it('keeps a generic queued event unattributed', () => {
    expect(
      resolveMessageSenderLabel({
        message: { metadata: { source: 'queued_user_message' } },
        isAssistantMessage: false,
      })
    ).toBe('Unknown sender');
  });

  it('labels a local optimistic text send as the current user', () => {
    expect(
      resolveMessageSenderLabel({
        message: { metadata: { source: 'local_optimistic_text_send' } },
        isAssistantMessage: false,
      })
    ).toBe('You');
  });

  it.each(['remote_new_chat_handoff', 'remote_scoped_launch'])(
    'labels a %s optimistic new-chat send as the current user',
    source => {
      expect(
        resolveMessageSenderLabel({
          message: { metadata: { source } },
          isAssistantMessage: false,
        })
      ).toBe('You');
    }
  );

  it('does not attribute persisted coordination from a client ID alone', () => {
    expect(
      resolveMessageSenderLabel({
        message: {
          clientMessageId: 'local-optimistic-session-1-abc',
          metadata: { source: 'manager_task_follow_up' },
        },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Unknown sender');
  });

  it('presents the internally marked background task origin without inventing an author', () => {
    const message = {
      clientMessageId: 'local-optimistic-untrusted-id',
      metadata: {
        source: 'p1_chat',
        sourceDetail: 'background_task_execution',
      },
    };
    expect(
      resolveMessageSenderLabel({
        message,
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Task automation');
    expect(getPersistedMessageSpeaker(message)).toBeNull();
  });

  it.each(['user', 'agent'] as const)('keeps a verified %s author ahead of task origin', kind => {
    expect(
      resolveMessageSenderLabel({
        message: {
          metadata: {
            source: 'p1_chat',
            sourceDetail: 'background_task_execution',
            author: {
              kind,
              id: 'verified-speaker',
              displayName: 'Verified speaker',
            },
          },
        },
        isAssistantMessage: false,
      })
    ).toBe(kind === 'agent' ? 'Verified speaker · Agent follow-up' : 'Verified speaker');
  });

  it.each([
    { source: 'p1_chat' },
    { sourceDetail: 'background_task_execution' },
    {
      source: 'manager_task_follow_up',
      sourceDetail: 'background_task_execution',
    },
  ])('retains unknown identity without the complete task-origin marker', metadata => {
    expect(
      resolveMessageSenderLabel({
        message: { metadata },
        isAssistantMessage: false,
      })
    ).toBe('Unknown sender');
  });
});
