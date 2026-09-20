import { resolveCompletedSessionSendGates } from './chatInputSessionActivity';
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
