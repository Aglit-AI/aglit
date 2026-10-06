import {
  canSendChatMessage,
  deriveChatInputRuntimeState,
  hasActiveToolExecution,
  prepareChatSend,
} from './chatInputRuntimeState';
import type { SetStateAction } from 'react';

describe('attachment preparation draft lifecycle', () => {
  it('clears immediately while file preparation is pending and preserves a newer draft', async () => {
    let draft = 'Message with image';
    const setDraft = (update: SetStateAction<string>) => {
      draft = typeof update === 'function' ? update(draft) : update;
    };
    let finish!: (payload: string[]) => void;
    const preparation = new Promise<string[]>(resolve => {
      finish = resolve;
    });
    const send = prepareChatSend(draft, setDraft, () => preparation);
    expect(draft).toBe('');
    draft = 'Next message';
    finish(['image payload']);
    expect(await send).toEqual(['image payload']);
    expect(draft).toBe('Next message');
  });

  it.each(['', 'Next message'])(
    'recovers failed file preparation without overwriting draft %j',
    async nextDraft => {
      let draft = 'Message with image';
      const setDraft = (update: SetStateAction<string>) => {
        draft = typeof update === 'function' ? update(draft) : update;
      };
      let fail!: (error: Error) => void;
      const preparation = new Promise<string[]>((_resolve, reject) => {
        fail = reject;
      });
      const send = prepareChatSend(draft, setDraft, () => preparation);
      expect(draft).toBe('');
      draft = nextDraft;
      fail(new Error('File read failed'));
      await expect(send).rejects.toThrow('File read failed');
      expect(draft).toBe(nextDraft || 'Message with image');
    }
  );
});

describe('post-tool composer state', () => {
  const executions = [{ metadata: { isExecuting: true } }];

  it.each([false, true])(
    'does not keep Stop active after completion with cached loading %j',
    loading => {
      expect(
        hasActiveToolExecution({
          awaitingUserMessage: false,
          sessionEnded: true,
          sessionStopped: false,
          executions,
        })
      ).toBe(false);
      expect(
        deriveChatInputRuntimeState({
          loading,
          hasExecutingToolExecution: true,
          awaitingUserMessage: false,
          isChatActive: true,
          wasManuallyStoppedSession: false,
          effectivePendingApprovalPending: false,
          isVoiceMode: false,
          message: 'Follow up',
          isVisiblePendingApprovalPending: false,
          canSend: true,
          hasPendingApprovalForMessage: false,
          activeSessionEntry: { status: 'ended', executionStatus: 'completed' },
        })
      ).toMatchObject({ stopAvailable: false, sendDisabled: false });
    }
  );

  it('shows Stop for an explicit new send after completion', () => {
    expect(
      deriveChatInputRuntimeState({
        loading: true,
        localSendPending: true,
        awaitingUserMessage: false,
        isChatActive: true,
        wasManuallyStoppedSession: false,
        effectivePendingApprovalPending: false,
        isVoiceMode: false,
        message: '',
        isVisiblePendingApprovalPending: false,
        canSend: true,
        hasPendingApprovalForMessage: false,
        activeSessionEntry: { status: 'ended', executionStatus: 'completed' },
      })
    ).toMatchObject({ stopAvailable: true });
  });

  it('still keeps Stop available while a tool is actually executing', () => {
    expect(
      hasActiveToolExecution({
        awaitingUserMessage: false,
        sessionEnded: false,
        sessionStopped: false,
        executions,
      })
    ).toBe(true);
  });
});

describe('canSendChatMessage', () => {
  it('keeps an interrupted session resumable while a stale loading flag clears', () => {
    expect(
      canSendChatMessage({
        loading: true,
        queueing: false,
        awaitingUserMessage: false,
        wasManuallyStoppedSession: true,
      })
    ).toBe(true);
  });

  it('accepts requested user input while a stale loading flag clears', () => {
    expect(
      canSendChatMessage({
        loading: true,
        queueing: false,
        awaitingUserMessage: true,
        wasManuallyStoppedSession: false,
      })
    ).toBe(true);
  });

  it('still blocks a normal active send while loading', () => {
    expect(
      canSendChatMessage({
        loading: true,
        queueing: false,
        awaitingUserMessage: false,
        wasManuallyStoppedSession: false,
      })
    ).toBe(false);
  });
});

describe('deriveChatInputRuntimeState durable task status', () => {
  it('keeps interrupted stopped-SSE sessions resumable without exposing Stop', () => {
    expect(
      deriveChatInputRuntimeState({
        loading: false,
        awaitingUserMessage: false,
        isChatActive: false,
        wasManuallyStoppedSession: true,
        effectivePendingApprovalPending: false,
        isVoiceMode: false,
        message: 'Resume this task',
        isVisiblePendingApprovalPending: false,
        canSend: true,
        hasPendingApprovalForMessage: false,
        activeSessionEntry: {
          status: 'stopped',
          executionStatus: 'interrupted',
        },
      })
    ).toMatchObject({
      sessionIsActive: true,
      stopAvailable: false,
      showQueuePendingButton: false,
      sendDisabled: false,
    });
  });
});
