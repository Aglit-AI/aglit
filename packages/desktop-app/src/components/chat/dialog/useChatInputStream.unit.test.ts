import {
  resolveCompletedSessionSendGates,
  shouldQueueCompletedSessionFollowUp,
} from './chatInputSessionActivity';
import { resolveInvocationAgentId } from './resolveInvocationAgentId';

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

describe('shouldQueueCompletedSessionFollowUp', () => {
  it.each([
    { sessionEnded: true, sessionStopped: false },
    { sessionEnded: false, sessionStopped: true },
  ])('uses durable delivery after a terminal session (%o)', terminalState => {
    expect(
      shouldQueueCompletedSessionFollowUp({
        ...terminalState,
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
      shouldQueueCompletedSessionFollowUp({
        sessionEnded: true,
        sessionStopped: false,
        ...sendState,
      })
    ).toBe(false);
  });
});
