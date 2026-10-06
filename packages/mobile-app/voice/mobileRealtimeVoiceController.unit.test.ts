/// <reference types="jest" />
import type {
  RealtimeVoiceEvent,
  RealtimeVoiceSession,
  SessionConversation,
} from '@aglit-ai/types';
import {
  MobileRealtimeVoiceController,
  type MobileVoiceScope,
} from './mobileRealtimeVoiceController';

const scope: MobileVoiceScope = {
  deviceId: 'authorized-device',
  workspaceId: null,
  agentId: 'employee',
  sessionId: 'chat',
};
const conversation = (
  target = scope,
  messages: SessionConversation['messages'] = []
): SessionConversation => ({
  id: target.sessionId,
  agentId: target.agentId,
  agentName: 'Employee',
  sessionPath: '',
  startTime: new Date(0),
  lastActivity: new Date(0),
  title: '',
  messages,
  toolExecutions: [],
  sessionContext: {} as SessionConversation['sessionContext'],
});

describe('native microphone owner and audited dispatch', () => {
  let account: string;
  let controller: MobileRealtimeVoiceController;
  let callbacks: ((event: RealtimeVoiceEvent) => void)[];
  let calls: { start: jest.Mock; stop: jest.Mock; speak: jest.Mock }[];
  let read: jest.Mock,
    dispatch: jest.Mock,
    startAudio: jest.Mock,
    stopAudio: jest.Mock,
    emit: jest.Mock;
  beforeEach(() => {
    jest.useFakeTimers();
    account = 'account-a';
    callbacks = [];
    calls = [];
    read = jest.fn(async (target: MobileVoiceScope) => conversation(target));
    dispatch = jest.fn(async () => {});
    startAudio = jest.fn(async () => {});
    stopAudio = jest.fn(async () => {});
    emit = jest.fn();
    controller = new MobileRealtimeVoiceController({
      getAccountId: () => account,
      createCall: callback => {
        callbacks.push(callback);
        const call = { start: jest.fn(async () => {}), stop: jest.fn(), speak: jest.fn() };
        calls.push(call);
        return call as unknown as RealtimeVoiceSession;
      },
      readConversation: read,
      dispatchTurn: dispatch,
      createRequestId: () => 'canonical-request-id',
      startAudioSession: startAudio,
      stopAudioSession: stopAudio,
      onEvent: emit,
    });
  });
  afterEach(async () => {
    await controller.stop();
    jest.useRealTimers();
  });

  it('dispatches endpointed speech through native authorization after Stop without invoking a WebView sender', async () => {
    await controller.start(scope);
    callbacks[0]({ type: 'request', text: 'Create a reminder' });
    await controller.stop();
    await Promise.resolve();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(scope, 'Create a reminder', 'canonical-request-id');
    callbacks[0]({ type: 'request', text: 'Late speech' });
    await Promise.resolve();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('never saves a completed turn into a replacement native account', async () => {
    await controller.start(scope);
    callbacks[0]({ type: 'request', text: 'Original account request' });
    account = 'account-b';
    await jest.advanceTimersByTimeAsync(1);
    expect(dispatch).not.toHaveBeenCalled();
    expect(calls[0].stop).toHaveBeenCalledTimes(1);
  });

  it('seeds history and speaks only fresh final audited replies once', async () => {
    const history = [
      { role: 'user' as const, content: 'Old request', timestamp: new Date(1000) },
      {
        role: 'assistant' as const,
        content: 'Old reply',
        messageType: 'message' as const,
        timestamp: new Date(2000),
      },
    ];
    read.mockResolvedValue(conversation(scope, history));
    await controller.start(scope);
    await jest.advanceTimersByTimeAsync(1);
    expect(calls[0].speak).not.toHaveBeenCalled();
    const fresh = [
      ...history,
      {
        role: 'user' as const,
        content: 'New request',
        clientMessageId: 'new-request',
        timestamp: new Date(3000),
      },
      {
        role: 'assistant' as const,
        content: 'Thinking',
        messageType: 'thought' as const,
        timestamp: new Date(3500),
      },
      {
        role: 'assistant' as const,
        content: 'New reply',
        messageType: 'message' as const,
        toolUseId: 'speak-1',
        timestamp: new Date(4000),
      },
    ];
    read.mockResolvedValue(conversation(scope, fresh));
    await jest.advanceTimersByTimeAsync(4_000);
    expect(calls[0].speak.mock.calls).toEqual([['New reply']]);
    await controller.stop();
    await jest.advanceTimersByTimeAsync(4_000);
    expect(calls[0].speak).toHaveBeenCalledTimes(1);
  });

  it('waits for canceled audio activation to clean up before another chat owns the mic', async () => {
    // Native session identity comes from the authorized conversation, not caller text.
    let finishActivation!: () => void;
    startAudio.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finishActivation = resolve;
        })
    );
    const first = controller.start(scope);
    await jest.advanceTimersByTimeAsync(1);
    const stopped = controller.stop();
    const nextScope = { ...scope, sessionId: 'second-chat' };
    const second = controller.start(nextScope);
    finishActivation();
    await Promise.all([first, stopped, second]);
    expect(calls[0].start).not.toHaveBeenCalled();
    expect(calls[0].stop).toHaveBeenCalledTimes(1);
    expect(calls[1].start).toHaveBeenCalledTimes(1);
    expect(stopAudio.mock.invocationCallOrder[2]).toBeLessThan(
      startAudio.mock.invocationCallOrder[1]
    );
  });

  it('keeps listening after a final reply and accepts another turn until explicit Stop', async () => {
    await controller.start(scope);
    await jest.advanceTimersByTimeAsync(1);
    expect(startAudio).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({ agentName: 'Employee' })
    );
    callbacks[0]({ type: 'request', text: 'How is it going?' });
    read.mockResolvedValue(
      conversation(scope, [
        {
          role: 'assistant',
          content: 'All good.',
          messageType: 'message',
          timestamp: new Date(1000),
        },
      ])
    );
    await jest.advanceTimersByTimeAsync(500);
    expect(calls[0].speak).toHaveBeenCalledWith('All good.');
    expect(calls[0].stop).not.toHaveBeenCalled();
    callbacks[0]({ type: 'request', text: 'What is next?' });
    await jest.advanceTimersByTimeAsync(500);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(calls[0].stop).not.toHaveBeenCalled();
    await controller.stop();
    expect(calls[0].stop).toHaveBeenCalledTimes(1);
  });

  it('never overlaps slow conversation reads during expedited reply pickup', async () => {
    await controller.start(scope);
    await jest.advanceTimersByTimeAsync(1);
    let finish!: (value: SessionConversation) => void;
    read.mockImplementationOnce(
      () =>
        new Promise(resolveRead => {
          finish = resolveRead;
        })
    );
    callbacks[0]({ type: 'request', text: 'Hello' });
    await jest.advanceTimersByTimeAsync(250);
    const reads = read.mock.calls.length;
    await jest.advanceTimersByTimeAsync(5_000);
    expect(read).toHaveBeenCalledTimes(reads);
    finish(conversation());
    await jest.advanceTimersByTimeAsync(501);
    expect(read).toHaveBeenCalledTimes(reads + 1);
  });

  it('stops native capture when a later snapshot belongs to another chat', async () => {
    await controller.start(scope);
    read.mockResolvedValue(conversation({ ...scope, sessionId: 'other-chat' }));
    await jest.advanceTimersByTimeAsync(2_001);
    expect(calls[0].stop).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      type: 'error',
      message: expect.stringContaining('access changed'),
    });
  });
});
