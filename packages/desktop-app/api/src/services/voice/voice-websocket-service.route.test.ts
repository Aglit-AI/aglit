/// <reference types="jest" />

import { ReadableStream as NodeReadableStream } from 'stream/web';
import {
  MessageChannel as NodeMessageChannel,
  MessagePort as NodeMessagePort,
} from 'worker_threads';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = NodeReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = NodeMessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = NodeMessageChannel;
}

const { voiceWebSocketService } = require('./voice-websocket-service');
const VoiceWebSocketServiceCtor = (voiceWebSocketService as any).constructor;
const { voiceTTSService } = require('./voice-tts-service');

describe('VoiceWebSocketService speech intent', () => {
  it('keeps progress silent and speaks only explicit conversation actions', async () => {
    const queue = jest.spyOn(voiceTTSService, 'queueSpeech').mockResolvedValue(undefined);
    const fakeService = {
      chatSessionIndex: new Map([['chat-1', 'voice-1']]),
      sessions: new Map([['voice-1', { ws: { readyState: 1 } }]]),
      ensureTtsRouting: jest.fn(),
    } as any;
    const queueSpeech = VoiceWebSocketServiceCtor.prototype.queueSpeech;
    try {
      await queueSpeech.call(fakeService, 'chat-1', 'Ordinary tool progress');
      await queueSpeech.call(fakeService, 'chat-1', 'Automatic filler', 'progress');
      expect(queue).not.toHaveBeenCalled();
      expect(fakeService.ensureTtsRouting).not.toHaveBeenCalled();

      for (const intent of ['speak', 'reply', 'approval']) {
        await queueSpeech.call(fakeService, 'chat-1', intent, intent);
      }
      expect(queue.mock.calls).toEqual([
        ['chat-1', 'speak'],
        ['chat-1', 'reply'],
        ['chat-1', 'approval'],
      ]);
    } finally {
      queue.mockRestore();
    }
  });
});

describe('VoiceWebSocketService resolveInvocationRoute', () => {
  it('forces prewarm routing for wake-word summon listener and ignores suggested sessionId', () => {
    const session = {
      config: {
        sessionId: 'wake-word-summon-listener',
        agentId: 'wake-word-summon-listener',
        activeAgentId: 'root-agent',
      },
    } as any;

    const route = { sessionId: 'prewarm-session-1', agentId: 'root-agent' };
    const fakeService = {
      isWakeWordSummonListenerSession: jest.fn(() => true),
      resolveAwaitingPrewarmRoute: jest.fn(() => route),
      resolvePendingApprovalRoute: jest.fn(() => ({
        sessionId: 'pending-1',
        agentId: 'root-agent',
      })),
    } as any;

    const result = (VoiceWebSocketServiceCtor as any).prototype.resolveInvocationRoute.call(
      fakeService,
      session,
      {
        suggestedSessionId: 'fresh-session-should-not-be-used',
        suggestedAgentId: 'root-agent',
      }
    );

    expect(fakeService.resolveAwaitingPrewarmRoute).toHaveBeenCalledWith(session, {
      preferredAgentId: 'root-agent',
    });
    expect(fakeService.resolvePendingApprovalRoute).not.toHaveBeenCalled();
    expect(result).toEqual(route);
  });

  it('returns null for wake-word summon listener when no prewarm session exists', () => {
    const session = {
      config: {
        sessionId: 'wake-word-summon-listener',
        agentId: 'wake-word-summon-listener',
      },
    } as any;

    const fakeService = {
      isWakeWordSummonListenerSession: jest.fn(() => true),
      resolveAwaitingPrewarmRoute: jest.fn(() => null),
      resolvePendingApprovalRoute: jest.fn(() => ({
        sessionId: 'pending-1',
        agentId: 'root-agent',
      })),
    } as any;

    const result = (VoiceWebSocketServiceCtor as any).prototype.resolveInvocationRoute.call(
      fakeService,
      session,
      {
        suggestedSessionId: 'fresh-session-should-not-be-used',
        suggestedAgentId: 'root-agent',
      }
    );

    expect(fakeService.resolveAwaitingPrewarmRoute).toHaveBeenCalledWith(session, {
      preferredAgentId: 'root-agent',
    });
    expect(fakeService.resolvePendingApprovalRoute).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it('keeps normal suggested-session routing for non-summon sessions', () => {
    const session = {
      config: {
        sessionId: 'normal-session',
        agentId: 'root-agent',
      },
    } as any;

    const fakeService = {
      isWakeWordSummonListenerSession: jest.fn(() => false),
      resolveAwaitingPrewarmRoute: jest.fn(() => null),
      resolvePendingApprovalRoute: jest.fn(() => null),
    } as any;

    const result = (VoiceWebSocketServiceCtor as any).prototype.resolveInvocationRoute.call(
      fakeService,
      session,
      {
        suggestedSessionId: 'normal-target-session',
        suggestedAgentId: 'root-agent',
      }
    );

    expect(result).toEqual({
      sessionId: 'normal-target-session',
      agentId: 'root-agent',
    });
    expect(fakeService.resolveAwaitingPrewarmRoute).not.toHaveBeenCalled();
    expect(fakeService.resolvePendingApprovalRoute).not.toHaveBeenCalled();
  });
});
