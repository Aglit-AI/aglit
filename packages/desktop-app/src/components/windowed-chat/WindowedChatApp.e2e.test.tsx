import { act, render } from '@testing-library/react';

import { WindowedChatApp } from './WindowedChatApp';

let lastProps: any = null;

jest.mock('../chat/dialog/ChatDialog', () => ({
  ChatDialog: (props: any) => {
    lastProps = props;
    return null;
  },
}));

describe('WindowedChatApp session wiring', () => {
  let initCallbacks: Array<(state: any) => void> = [];
  let sessionUpdateCallbacks: Array<(sessionId: string) => void> = [];
  const updateSession = jest.fn().mockResolvedValue({ success: true });

  beforeEach(() => {
    initCallbacks = [];
    sessionUpdateCallbacks = [];
    updateSession.mockClear();
    lastProps = null;

    (window as any).avatarOverlayAPI = {
      exit: jest.fn(),
      minimize: jest.fn(),
      updateSession,
      onInit: (callback: (state: any) => void) => {
        initCallbacks.push(callback);
        return () => {
          initCallbacks = initCallbacks.filter(cb => cb !== callback);
        };
      },
      onSessionUpdate: (callback: (sessionId: string) => void) => {
        sessionUpdateCallbacks.push(callback);
        return () => {
          sessionUpdateCallbacks = sessionUpdateCallbacks.filter(cb => cb !== callback);
        };
      },
      getState: jest.fn().mockResolvedValue({
        isActive: false,
        agentId: null,
        sessionId: null,
      }),
    };
  });

  it('keeps the initial session id when a null update is reported', () => {
    render(<WindowedChatApp />);

    act(() => {
      initCallbacks.forEach(cb =>
        cb({
          agentId: 'agent-1',
          sessionId: 'session-1',
          mode: 'voice',
        })
      );
    });

    expect(lastProps?.initialSession?.id).toBe('session-1');

    act(() => {
      lastProps.onSessionIdChange(null);
    });

    expect(lastProps?.initialSession?.id).toBe('session-1');
  });

  it('clears stale session id when a new init arrives with null session', () => {
    render(<WindowedChatApp />);

    act(() => {
      initCallbacks.forEach(cb =>
        cb({
          agentId: 'agent-1',
          sessionId: 'session-1',
          mode: 'voice',
        })
      );
    });

    expect(lastProps?.initialSession?.id).toBe('session-1');

    act(() => {
      initCallbacks.forEach(cb =>
        cb({
          agentId: 'agent-1',
          sessionId: null,
          mode: 'voice',
        })
      );
    });

    expect(lastProps?.initialSession).toBeNull();
  });

  it('updates the overlay session when a new session id is reported', () => {
    render(<WindowedChatApp />);

    act(() => {
      initCallbacks.forEach(cb =>
        cb({
          agentId: 'agent-1',
          sessionId: 'session-1',
          mode: 'voice',
        })
      );
    });

    act(() => {
      lastProps.onSessionIdChange('session-2');
    });

    expect(updateSession).toHaveBeenCalledTimes(1);
    expect(updateSession).toHaveBeenCalledWith('session-2');
  });

  it('does not log maximum update depth errors during init', () => {
    render(<WindowedChatApp />);

    act(() => {
      initCallbacks.forEach(cb =>
        cb({
          agentId: 'agent-1',
          sessionId: 'session-1',
          mode: 'voice',
        })
      );
    });

    const errorCalls = (console.error as jest.Mock).mock.calls.filter(call =>
      String(call[0]).includes('Maximum update depth exceeded')
    );
    expect(errorCalls.length).toBe(0);
  });
});
