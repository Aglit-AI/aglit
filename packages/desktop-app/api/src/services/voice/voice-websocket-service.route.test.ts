/// <reference types="jest" />

// Keep these bounded route checks independent of the application bootstrap.
jest.mock('../chat/chat-orchestrator-service', () => ({}));
jest.mock('../agent/agent-management-service', () => ({}));
jest.mock('../agent/agent-learning-service', () => ({}));
jest.mock('../chat/pending-user-message-service', () => ({}));
jest.mock('../chat/chat-history-service', () => ({}));
jest.mock('../chat/session-init-service', () => ({}));
jest.mock('../core/warm-session-manager', () => ({}));
jest.mock('../live-stream/live-stream-controller-service', () => ({}));
jest.mock('../tool/first-party-providers/file/file-tool-service', () => ({}));
jest.mock('../system-settings-service', () => ({}));
jest.mock('../tool/first-party-providers/system/tools/avatar-tool', () => ({}));
jest.mock('./voice-tts-service', () => ({ voiceTTSService: { queueSpeech: jest.fn() } }));
jest.mock('./voice-stt-service', () => ({
  filterGibberish: require('./gibberish-filter').filterGibberish,
  VAD_CONFIG: {},
  VAD_TIMING_CONFIG: {},
}));
jest.mock('./voice-wake-word-service', () => ({}));
jest.mock('./cartesia-speech-service', () => ({}));
jest.mock('../../utils/path-manager', () => ({
  PathManager: { getUserDataPath: () => '/private/tmp/agli-2711-voice-route-tests' },
}));

// These route checks do not consume bundled workspace prompts.
jest.mock(
  '@aglit-ai/root-workspace',
  () => ({
    ROOT_ASSISTANT_SYSTEM_PROMPT: '',
    ROOT_MANAGER_ROLE_PROMPT: '',
  }),
  { virtual: true }
);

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
  it('permits a new-turn filler without consulting earlier assistant history', async () => {
    const service = {
      resolveSessionChatProvider: jest.fn().mockResolvedValue('codex'),
      hasAnyAssistantMessage: jest.fn().mockReturnValue(true),
    };
    expect(
      await VoiceWebSocketServiceCtor.prototype.shouldUseVoiceFiller.call(service, 'agle', 'chat-1')
    ).toBe(true);
    expect(service.hasAnyAssistantMessage).not.toHaveBeenCalled();
  });

  it('routes an automatic filler using its dedicated speech intent', async () => {
    const service = { queueSpeech: jest.fn().mockResolvedValue(undefined) };
    await VoiceWebSocketServiceCtor.prototype.speakFiller.call(
      service,
      { config: { sessionId: 'chat-1' }, ws: { readyState: 1 } },
      'One moment.',
      'en'
    );
    expect(service.queueSpeech).toHaveBeenCalledWith('chat-1', 'One moment.', 'filler');
  });

  it('keeps tool progress silent while allowing conversation actions and short fillers', async () => {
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

      for (const intent of ['speak', 'reply', 'approval', 'filler']) {
        await queueSpeech.call(fakeService, 'chat-1', intent, intent);
      }
      expect(queue.mock.calls).toEqual([
        ['chat-1', 'speak'],
        ['chat-1', 'reply'],
        ['chat-1', 'approval'],
        ['chat-1', 'filler'],
      ]);
    } finally {
      queue.mockRestore();
    }
  });
});

describe('VoiceWebSocketService transcription-only capture', () => {
  const prototype = VoiceWebSocketServiceCtor.prototype as any;

  it.each(['[sniff', '[chuckle]', 'Um', 'uh, um'])('does not route non-speech %s', async text => {
    const session = { ws: {}, config: {}, isProcessing: true } as any;
    const service = { sendJson: jest.fn(), resolveInvocationRoute: jest.fn() };
    await prototype.processCompleteUtterance.call(service, session, text, 'timeout');
    expect(service.resolveInvocationRoute).not.toHaveBeenCalled();
    expect(service.sendJson).not.toHaveBeenCalled();
    expect(session.isProcessing).toBe(false);
  });

  it('acknowledges capture without assigning a chat or enabling dispatch', async () => {
    const session = { ws: {}, config: {}, isConfigured: false } as any;
    const service = { sendJson: jest.fn(), stopWakeWordListening: jest.fn() };
    await prototype.handleJsonMessage.call(service, session, {
      type: 'config',
      agentId: 'root-agent',
      transcriptionOnly: true,
    });
    expect(session.config.sessionId).toBeUndefined();
    expect(session.config.serverLoop).toBe(false);
    expect(session.config.saveUserAudioClips).toBe(false);
    expect(session.isConfigured).toBe(true);
    expect(service.sendJson).toHaveBeenCalledWith(session.ws, {
      type: 'config_ack',
      config: session.config,
    });
  });

  it.each([
    { sessionId: 'existing-chat' },
    { activeSessionId: 'existing-chat' },
    { serverLoop: true },
    { agentId: '' },
  ])('rejects mixed capture configuration %p without mutating the session', async extra => {
    const session = { ws: {}, config: {}, isConfigured: false } as any;
    const service = { sendJson: jest.fn(), stopWakeWordListening: jest.fn() };
    await prototype.handleJsonMessage.call(service, session, {
      type: 'config',
      agentId: 'root-agent',
      transcriptionOnly: true,
      ...extra,
    });
    expect(session.isConfigured).toBe(false);
    expect(session.config).toEqual({});
    expect(service.sendJson).toHaveBeenCalledWith(
      session.ws,
      expect.objectContaining({ type: 'error' })
    );
  });

  it('returns a final transcript without resolving a chat route', async () => {
    const session = { ws: {}, config: { transcriptionOnly: true }, isProcessing: true } as any;
    const service = { sendJson: jest.fn(), resolveInvocationRoute: jest.fn() };
    await prototype.processCompleteUtterance.call(service, session, '  Hello Miki  ', 'complete');
    expect(service.sendJson).toHaveBeenCalledWith(
      session.ws,
      expect.objectContaining({
        type: 'transcription',
        text: 'Hello Miki',
      })
    );
    expect(service.resolveInvocationRoute).not.toHaveBeenCalled();
    expect(session.isProcessing).toBe(false);
  });

  it('ignores silence without emitting or routing a turn', async () => {
    const session = { ws: {}, config: { transcriptionOnly: true }, isProcessing: true } as any;
    const service = { sendJson: jest.fn(), resolveInvocationRoute: jest.fn() };
    await prototype.processCompleteUtterance.call(service, session, '  ', 'timeout');
    expect(service.sendJson).not.toHaveBeenCalled();
    expect(service.resolveInvocationRoute).not.toHaveBeenCalled();
    expect(session.isProcessing).toBe(false);
  });

  it.each([
    { type: 'text_message', text: 'Hello', sessionId: 'existing-chat' },
    { type: 'config', agentId: 'root-agent', sessionId: 'existing-chat' },
  ])('cannot convert capture into dispatch through %p', async message => {
    const session = { ws: {}, config: { transcriptionOnly: true } } as any;
    const service = { sendJson: jest.fn(), resolveInvocationRoute: jest.fn() };
    await prototype.handleJsonMessage.call(service, session, message);
    expect(service.resolveInvocationRoute).not.toHaveBeenCalled();
    expect(session.config).toEqual({ transcriptionOnly: true });
    expect(service.sendJson).toHaveBeenCalledWith(
      session.ws,
      expect.objectContaining({ type: 'error' })
    );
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
