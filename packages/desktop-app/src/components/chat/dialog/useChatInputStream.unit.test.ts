import { resolveMessageSenderLabel } from '../text/messageAuthor';
import type { SessionConversation } from '@aglit-ai/types';

import { streamProviderInvocation } from '../../../hooks/useProviderInvocationStream';
import {
  buildRecordedUserMessage,
  resolveTurnId,
  resolveCompletedSessionSendGates,
  shouldQueueDurableSessionFollowUp,
} from './chatInputSessionActivity';
import { resolveInvocationAgentId } from './resolveInvocationAgentId';
import { streamSessionProviderInvocation } from './streamSessionProviderInvocation';

jest.mock('../../../hooks/useProviderInvocationStream', () => ({
  streamProviderInvocation: jest.fn(),
}));

describe('streamed follow-up device routing', () => {
  const invocation = {
    deviceId: 'selected-device-b',
    agentId: 'agent-a',
    body: { query: 'follow up', sessionId: 'session-a' },
  } as Parameters<typeof streamProviderInvocation>[0];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(streamProviderInvocation).mockResolvedValue(undefined as never);
  });

  it('dispatches the existing session to persisted owner A while B is selected', async () => {
    const ownerConversation = {
      id: 'session-a',
      sessionContext: { deviceId: 'owner-device-a' },
    } as unknown as SessionConversation;
    await streamSessionProviderInvocation(invocation, ownerConversation, null, true);

    expect(streamProviderInvocation).toHaveBeenCalledWith({
      ...invocation,
      deviceId: 'owner-device-a',
    });
  });

  it('rejects an unbound existing session before dispatch', () => {
    expect(() =>
      streamSessionProviderInvocation({ ...invocation, deviceId: null }, null, null, true)
    ).toThrow('session device could not be resolved');
    expect(streamProviderInvocation).not.toHaveBeenCalled();
  });
});

describe('resolveTurnId', () => {
  it('dispatches the identity generated for an attachment message', () => {
    const message = {
      role: 'user' as const,
      content: 'Inspect this screenshot',
      timestamp: new Date('2026-09-22T08:00:00.000Z'),
      attachments: [{ name: 'image.png', mimeType: 'image/png' }],
    };
    const resolved = resolveTurnId(undefined, message);

    expect(resolved).toBeTruthy();
    expect(message.clientMessageId).toBe(resolved);
  });

  it('preserves an explicitly requested identity', () => {
    expect(resolveTurnId(' client-turn ', null)).toBe('client-turn');
  });
});

describe('buildRecordedUserMessage', () => {
  it('labels composer-owned text, voice and attachment echoes before author hydration', () => {
    const message = buildRecordedUserMessage('hello there', null);
    expect(resolveMessageSenderLabel({ message, isAssistantMessage: false })).toBe('You');
    const hydrated = { ...message, metadata: undefined };
    // A client ID without provenance must never impersonate its task requester.
    expect(resolveMessageSenderLabel({ message: hydrated, isAssistantMessage: false })).toBe('Unknown sender');
  });

  it('preserves an explicit client identity and authenticated server attribution', () => {
    const message = buildRecordedUserMessage('hello there', null, 'request-1');
    expect(message.clientMessageId).toBe('request-1');
    expect(resolveMessageSenderLabel({ message, isAssistantMessage: false })).toBe('You');
    message.metadata = { author: { kind: 'user', id: 'verified-user', displayName: 'Allen' } };
    expect(resolveMessageSenderLabel({ message, isAssistantMessage: false })).toBe('Allen');
  });
  it('keeps attachment metadata on the message that receives the dispatch identity', () => {
    const attachments = [{ name: 'image.png', mimeType: 'image/png' }];
    const message = buildRecordedUserMessage('Inspect this screenshot', attachments as any);

    expect(message).toMatchObject({ content: 'Inspect this screenshot', attachments });
  });
});

describe('resolveInvocationAgentId', () => {
  it('skips empty optimistic conversation agent ids and uses the chat agent', () => {
    expect(
      resolveInvocationAgentId('', '   ', null, undefined, 'aglit-agle-agent', 'root-agent')
    ).toBe('aglit-agle-agent');
  });

  it('returns null when every candidate is empty', () => {
    expect(resolveInvocationAgentId('', ' ', null, undefined)).toBeNull();
  });
});

describe('resolveCompletedSessionSendGates', () => {
  it('clears every stale busy gate for the first follow-up to a completed chat', () => {
    expect(
      resolveCompletedSessionSendGates({
        sessionEnded: true,
        sendInFlight: true,
        sessionStreaming: true,
        pendingApproval: true,
      })
    ).toEqual({
      sendInFlight: false,
      sessionStreaming: false,
      pendingApproval: false,
    });
  });

  it('preserves busy gates for an active chat', () => {
    expect(
      resolveCompletedSessionSendGates({
        sessionEnded: false,
        sendInFlight: true,
        sessionStreaming: true,
        pendingApproval: false,
      })
    ).toEqual({
      sendInFlight: true,
      sessionStreaming: true,
      pendingApproval: false,
    });
  });

  it('clears stale busy gates for the first follow-up to a stopped chat', () => {
    expect(
      resolveCompletedSessionSendGates({
        sessionEnded: false,
        sessionStopped: true,
        sendInFlight: true,
        sessionStreaming: true,
        pendingApproval: true,
      })
    ).toEqual({
      sendInFlight: false,
      sessionStreaming: false,
      pendingApproval: false,
    });
  });
});

describe('shouldQueueDurableSessionFollowUp', () => {
  it.each([
    { sessionEnded: true, sessionStopped: false },
    { sessionEnded: false, sessionStopped: true },
    { sessionEnded: false, sessionStopped: false },
  ])('delivers browser spoken turns through durable follow-up (%o)', terminalState => {
    expect(
      shouldQueueDurableSessionFollowUp({
        ...terminalState,
        hasSessionId: true,
        hasAttachments: false,
        voiceMode: true,
        browserVoice: true,
        recordUserMessage: true,
      })
    ).toBe(true);
  });

  it.each([
    { sessionEnded: true, sessionStopped: false },
    { sessionEnded: false, sessionStopped: true },
  ])('uses durable delivery after a terminal session (%o)', terminalState => {
    expect(
      shouldQueueDurableSessionFollowUp({
        ...terminalState,
        hasSessionId: true,
        hasAttachments: false,
        voiceMode: false,
        recordUserMessage: true,
      })
    ).toBe(true);
  });

  it('delivers text when terminal activity is missing after employee switching', () => {
    expect(
      shouldQueueDurableSessionFollowUp({
        sessionEnded: false,
        sessionStopped: false,
        hasSessionId: true,
        hasAttachments: false,
        voiceMode: false,
        recordUserMessage: true,
      })
    ).toBe(true);
  });

  it.each([
    { hasSessionId: false, hasAttachments: false, voiceMode: false, recordUserMessage: true },
    { hasSessionId: true, hasAttachments: true, voiceMode: false, recordUserMessage: true },
    { hasSessionId: true, hasAttachments: false, voiceMode: true, recordUserMessage: true },
    { hasSessionId: true, hasAttachments: false, voiceMode: false, recordUserMessage: false },
  ])('keeps non-text or internal sends on the provider path (%o)', sendState => {
    expect(
      shouldQueueDurableSessionFollowUp({
        sessionEnded: true,
        sessionStopped: false,
        ...sendState,
      })
    ).toBe(false);
  });
});
