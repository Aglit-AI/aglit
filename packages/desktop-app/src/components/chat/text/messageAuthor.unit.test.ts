import {
  getMessageAuthor,
  getPersistedMessageSpeaker,
  resolveMessageSenderLabel,
} from './messageAuthor';

describe('message author presentation', () => {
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
    ).toEqual({ id: 'reviewer', displayName: 'Song (Reviewer)', role: 'reviewer' });
  });

  it('does not infer an author from routing fields or prose', () => {
    expect(getMessageAuthor({ metadata: { agentId: 'reviewer', source: 'reviewer' } })).toBeNull();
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
          metadata: { author: { kind: 'user', id: 'allen@aglit.ai', displayName: 'Allen' } },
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
            author: { kind: 'agent', id: 'aglit-mike-agent', displayName: 'Mike' },
          },
        },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Mike');
  });

  it('uses the requester name for unlabeled original asks and never inherits it for unknown senders', () => {
    expect(
      resolveMessageSenderLabel({
        message: { metadata: { source: 'display_user_request' } },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('Allen');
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

  it('keeps a reconciled local echo labeled while authenticated author metadata is loading', () => {
    expect(
      resolveMessageSenderLabel({
        message: {
          clientMessageId: 'local-optimistic-session-1-abc',
          metadata: { source: 'manager_task_follow_up' },
        },
        isAssistantMessage: false,
        requesterEmail: 'allen@aglit.ai',
      })
    ).toBe('You');
  });
});
