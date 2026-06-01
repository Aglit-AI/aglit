/// <reference types="jest" />
/**
 * avatar-tool.test.ts
 *
 * Unit tests for AvatarTool - spawn objects and avatar actions.
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/jest.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/avatar-tool.test.ts --runInBand
 *
 * For E2E tests with a running server, see:
 *   packages/desktop-app/tests/e2e/avatar-scene-e2e.test.ts
 */

import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { ReadableStream } from 'stream/web';
import { MessageChannel, MessagePort } from 'worker_threads';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

const { AvatarTool } = require('./avatar-tool');
const { container } = require('tsyringe');

// Mock dependencies
jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn(),
    isRegistered: jest.fn().mockReturnValue(false),
    register: jest.fn(),
    registerSingleton: jest.fn(),
  },
  singleton: () => (target: any) => target,
  inject: () => () => {},
  injectable: () => (target: any) => target,
  delay: () => () => {},
  Lifecycle: { Singleton: 'Singleton' },
}));

jest.mock('../../../../chat/chat-orchestrator-service', () => ({
  emitEventToSession: jest.fn(),
}));

jest.mock('../../../../chat/chat-history-service', () => ({
  addSpawnedObjectToSession: jest.fn(),
  removeSpawnedObjectFromSession: jest.fn(),
  updateSessionBackground: jest.fn(),
  updateSessionLighting: jest.fn(),
  updateSessionDialogContent: jest.fn(),
}));

jest.mock('../../../../core/motion/motion-recording-service', () => ({
  MotionRecordingService: jest.fn(),
}));

jest.mock('../../../../voice/cartesia-speech-service', () => ({
  speak: jest.fn().mockResolvedValue({ success: true }),
  getVoiceForLanguage: jest.fn().mockReturnValue({ voice: 'af_heart', lang: 'en-us' }),
  isLanguageSupported: jest.fn().mockReturnValue(true),
  resolveVoiceAndLanguage: jest
    .fn()
    .mockReturnValue({ voice: 'af_heart', lang: 'en-us', blended: false }),
  parseActionMarkers: jest.fn().mockReturnValue([]),
  prewarmCartesiaSpeech: jest.fn(),
}));

jest.mock('../../../../voice/voice-tts-service', () => ({
  generateSpeechWithSentenceSplitting: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../../../voice/voice-websocket-service', () => ({
  voiceWebSocketService: {
    hasVoiceSession: jest.fn().mockReturnValue(false),
    sendTextToDialog: jest.fn().mockReturnValue(true),
  },
}));

jest.mock('../../../utils/session-desktop-artifacts', () => ({
  resolveSessionDirectories: jest.fn().mockReturnValue(null),
}));

jest.mock('../../../../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn().mockReturnValue(path.join(os.tmpdir(), 'test-user-data')),
  },
}));

jest.mock('../../../../agent/agent-management-service');

describe('AvatarTool', () => {
  let tool: AvatarTool;

  beforeEach(() => {
    jest.clearAllMocks();
    tool = new AvatarTool();
  });

  describe('Basic properties', () => {
    it('should have correct id', () => {
      expect(tool.id).toBe('p1_avatar');
    });

    it('should have correct name', () => {
      expect(tool.name).toBe('p1_avatar');
    });

    it('should auto-execute spawn_object', () => {
      expect(tool.isReadOnly).toContain('spawn_object');
    });

    it('should auto-execute test_avatar', () => {
      expect(tool.isReadOnly).toContain('test_avatar');
    });

    it('should auto-execute list_avatars', () => {
      expect(tool.isReadOnly).toContain('list_avatars');
    });
  });

  describe('speak email relay', () => {
    it('posts spoken progress text to an email-bound session', async () => {
      const postSessionMessage = jest.fn().mockResolvedValue({ sent: true });
      (container.resolve as jest.Mock).mockImplementation((token: any) => {
        if (token?.name === 'TaskEmailRelayService') {
          return {
            claimProgressMessageRelay: jest.fn().mockReturnValue(true),
            createWorkspaceLink: jest.fn().mockResolvedValue('https://app.aglit.ai/workspace'),
            createAuditLink: jest.fn().mockResolvedValue('https://app.aglit.ai/audit'),
            postSessionMessage,
          };
        }
        if (token?.name === 'AgentManagementService') {
          return {
            getAgent: jest.fn().mockResolvedValue({
              name: 'Merdy',
              examplePhrases: ['Run QA'],
            }),
          };
        }
        throw new Error(`Unexpected token ${token?.name || String(token)}`);
      });

      const result = await tool.execute(
        {
          action: 'speak',
          text: 'OK.',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-email-relay-speak.wav'),
        },
        { sessionId: 'email-session', agentId: 'merdy-agent', id: 'tool-call-1' }
      );

      expect(result.isError).toBe(false);
      expect(postSessionMessage).toHaveBeenCalledWith('email-session', 'OK.', {
        auditLinkLabel: 'View task',
      });
    });

    it('does not repost internal email relay speech playback', async () => {
      const postSessionMessage = jest.fn().mockResolvedValue({ sent: true });
      (container.resolve as jest.Mock).mockImplementation((token: any) => {
        if (token?.name === 'TaskEmailRelayService') {
          return {
            claimProgressMessageRelay: jest.fn().mockReturnValue(true),
            createWorkspaceLink: jest.fn(),
            createAuditLink: jest.fn(),
            postSessionMessage,
          };
        }
        throw new Error(`Unexpected token ${token?.name || String(token)}`);
      });

      const result = await tool.execute(
        {
          action: 'speak',
          text: 'Already emailed.',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-email-relay-internal.wav'),
        },
        { sessionId: 'email-session', agentId: 'merdy-agent', id: 'system:email_relay_speak' }
      );

      expect(result.isError).toBe(false);
      expect(postSessionMessage).not.toHaveBeenCalled();
    });

    it('does not post spoken progress text when the email relay target disables progress messages', async () => {
      const postSessionMessage = jest.fn().mockResolvedValue({ sent: true });
      (container.resolve as jest.Mock).mockImplementation((token: any) => {
        if (token?.name === 'TaskEmailRelayService') {
          return {
            claimProgressMessageRelay: jest.fn().mockReturnValue(false),
            postSessionMessage,
          };
        }
        throw new Error(`Unexpected token ${token?.name || String(token)}`);
      });

      const result = await tool.execute(
        {
          action: 'speak',
          text: "I'll run that now.",
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-email-relay-progress-disabled.wav'),
        },
        { sessionId: 'email-session', agentId: 'merdy-agent', id: 'tool-call-1' }
      );

      expect(result.isError).toBe(false);
      expect(postSessionMessage).not.toHaveBeenCalled();
    });
  });

  describe('spawn_object action', () => {
    it('should default position to floor (y=0, z=-1) when not provided', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'sphere',
            color: '#ff8c00',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('position (0, 0, -1)');

      // Check event emission
      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.position).toEqual({ x: 0, y: 0, z: -1 });
    });

    it('should use provided position when specified', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'box',
            color: '#00ff00',
            position: { x: 1, y: 2, z: 3 },
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('position (1, 2, 3)');

      // Check event emission
      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.position).toEqual({ x: 1, y: 2, z: 3 });
    });

    it('should default scale to (1, 1, 1) when not provided', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'cylinder',
            color: '#0000ff',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.scale).toEqual({ x: 1, y: 1, z: 1 });
    });

    it('should generate unique object ID', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: {
            type: 'plane',
            color: '#888888',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toMatch(/ID: obj_\d+_\w+/);
    });

    it('should use provided object ID when specified', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');

      await tool.execute(
        {
          action: 'spawn_object',
          object: {
            id: 'my-custom-id',
            type: 'sphere',
            color: '#ff0000',
          },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(emitEventToSession).toHaveBeenCalled();
      const emittedEvent = emitEventToSession.mock.calls[0][1];
      expect(emittedEvent.payload.object.id).toBe('my-custom-id');
    });

    it('should require object parameter', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
    });

    it('should require object.type parameter', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: { color: '#ff0000' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
    });

    it('should require modelUrl for model type', async () => {
      const result = await tool.execute(
        {
          action: 'spawn_object',
          object: { type: 'model' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('modelUrl is required');
    });
  });

  describe('list_avatars action', () => {
    it('should list available avatars', async () => {
      const result = await tool.execute(
        {
          action: 'list_avatars',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('available avatars');
    });
  });

  describe('remove_object action', () => {
    it('should require object.id parameter', async () => {
      const result = await tool.execute(
        {
          action: 'remove_object',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
    });

    it('should not allow removing protected objects (desk)', async () => {
      const result = await tool.execute(
        {
          action: 'remove_object',
          object: { id: 'office-desk-top' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      // The protected object check returns success=false in the result data
      const meta = (result as any)._meta;
      expect(meta?.result?.success).toBe(false);
      expect(meta?.result?.message).toContain('Cannot remove protected object');
    });

    it('should not allow removing protected objects (monitor)', async () => {
      const result = await tool.execute(
        {
          action: 'remove_object',
          object: { id: 'office-monitor' },
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      // The protected object check returns success=false in the result data
      const meta = (result as any)._meta;
      expect(meta?.result?.success).toBe(false);
      expect(meta?.result?.message).toContain('Cannot remove protected object');
    });
  });

  describe('action validation', () => {
    it('should require action parameter', async () => {
      const result = await tool.execute({}, { sessionId: 'test-session', agentId: 'test-agent' });

      expect(result.isError).toBe(true);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('action parameter is required');
    });

    it('should reject invalid action', async () => {
      const result = await tool.execute(
        {
          action: 'invalid_action',
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
      const content = result.content as any[];
      const textContent = content.find(c => c.type === 'text');
      expect(textContent?.text).toContain('Invalid action');
    });
  });

  describe('speak action motion params', () => {
    it('skips audio generation for text-mode speak acknowledgements', async () => {
      const {
        generateSpeechWithSentenceSplitting,
      } = require('../../../../voice/voice-tts-service');
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');
      const { voiceWebSocketService } = require('../../../../voice/voice-websocket-service');
      const {
        updateSessionDialogContent,
      } = require('../../../../chat/chat-history-service');

      voiceWebSocketService.hasVoiceSession.mockReturnValue(false);
      generateSpeechWithSentenceSplitting.mockClear();

      const result = await tool.execute(
        {
          action: 'speak',
          text: 'I will ask before viewing that file.',
          speak_action: 'nod',
          speak_emotion: 'neutral',
        },
        { sessionId: 'text-mode-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      expect(generateSpeechWithSentenceSplitting).not.toHaveBeenCalled();
      const meta = (result as any)._meta;
      expect(meta?.result?.text).toBe('I will ask before viewing that file.');
      expect(meta?.result?.audioSkipped).toBe(true);
      expect(meta?.result?.audioSkipReason).toBe('text_mode');
      expect(meta?.result?.audioPath).toBeUndefined();

      const speakEvents = emitEventToSession.mock.calls
        .map((call: any[]) => call?.[1])
        .filter((event: any) => event?.payload?.action === 'speak');
      expect(speakEvents.length).toBeGreaterThan(0);
      expect(speakEvents.some((event: any) => event?.payload?.audioPath)).toBe(false);
      expect(updateSessionDialogContent).toHaveBeenCalledWith(
        expect.any(String),
        'I will ask before viewing that file.',
        expect.objectContaining({ audioPath: null, kind: 'spoken' })
      );
    });

    it('recovers when file TTS times out after writing audio', async () => {
      const {
        generateSpeechWithSentenceSplitting,
      } = require('../../../../voice/voice-tts-service');
      const timeoutPath = path.join(os.tmpdir(), `avatar-speak-timeout-${Date.now()}.wav`);
      fs.writeFileSync(timeoutPath, Buffer.from('fake-wav-data'));
      generateSpeechWithSentenceSplitting.mockImplementation(() => new Promise(() => {}));

      const previousTimeout = process.env.AGLIT_AVATAR_FILE_TTS_TIMEOUT_MS;
      process.env.AGLIT_AVATAR_FILE_TTS_TIMEOUT_MS = '5';

      try {
        const result = await tool.execute(
          {
            action: 'speak',
            text: 'Recover from a stuck TTS promise.',
            speak_action: 'wave',
            force_file: true,
            output_path: timeoutPath,
          },
          { sessionId: 'test-session', agentId: 'test-agent' }
        );

        expect(result.isError).toBe(false);
        const meta = (result as any)._meta;
        expect(meta?.result?.ttsRecoveredFromTimeout).toBe(true);
        expect(meta?.result?.ttsTimeoutMs).toBe(5);
        expect(meta?.result?.audioPath).toBe(timeoutPath);
      } finally {
        process.env.AGLIT_AVATAR_FILE_TTS_TIMEOUT_MS = previousTimeout;
        generateSpeechWithSentenceSplitting.mockReset();
        generateSpeechWithSentenceSplitting.mockResolvedValue({});
        try {
          fs.unlinkSync(timeoutPath);
        } catch {
          // ignore cleanup errors in test
        }
      }
    });

    it('defaults speak_action when motion metadata is omitted', async () => {
      const result = await tool.execute(
        {
          action: 'speak',
          text: 'Missing motion metadata.',
          speak_emotion: 'happy',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-missing-action-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const meta = (result as any)._meta;
      expect(meta?.result?.speak_action).toBe('nod');
      expect(meta?.result?.speak_emotion).toBe('happy');
    });

    it('defaults speak_emotion when emotion metadata is omitted', async () => {
      const result = await tool.execute(
        {
          action: 'speak',
          text: 'Missing emotion metadata.',
          speak_action: 'wave',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-missing-emotion-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const meta = (result as any)._meta;
      expect(meta?.result?.speak_action).toBe('wave');
      expect(meta?.result?.speak_emotion).toBe('neutral');
    });

    it('applies dedicated speak_action and speak_emotion params', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');
      const { parseActionMarkers } = require('../../../../voice/cartesia-speech-service');

      parseActionMarkers.mockReturnValue([]);

      const result = await tool.execute(
        {
          action: 'speak',
          text: 'Hello from the avatar.',
          speak_action: 'wave',
          speak_emotion: 'happy',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-motion-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const meta = (result as any)._meta;
      expect(meta?.result?.speak_action).toBe('wave');
      expect(meta?.result?.speak_emotion).toBe('happy');
      expect(meta?.result?.animations?.[0]?.name).toBe('wave');
      expect(meta?.result?.emotions?.[0]?.name).toBe('happy');

      const emittedPayloadActions = emitEventToSession.mock.calls.map((call: any[]) => {
        return call?.[1]?.payload?.action;
      });
      expect(emittedPayloadActions).toContain('animation');
      expect(emittedPayloadActions).toContain('emotion');
    });

    it('falls back to legacy animation/emotion params for speak', async () => {
      const result = await tool.execute(
        {
          action: 'speak',
          text: 'Legacy params still work.',
          animation: 'dance',
          emotion: 'happy',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-legacy-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const meta = (result as any)._meta;
      expect(meta?.result?.speak_action).toBe('dance');
      expect(meta?.result?.speak_emotion).toBe('happy');
      expect(meta?.result?.animations?.[0]?.name).toBe('dance');
      expect(meta?.result?.emotions?.[0]?.name).toBe('happy');
    });

    it('accepts jump as a dedicated speak_action', async () => {
      const result = await tool.execute(
        {
          action: 'speak',
          text: 'Jump demo.',
          speak_action: 'jump',
          speak_emotion: 'happy',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-jump-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const meta = (result as any)._meta;
      expect(meta?.result?.speak_action).toBe('jump');
      expect(meta?.result?.animations?.[0]?.name).toBe('jump');
    });

    it('does not duplicate leading animation when marker already schedules same action', async () => {
      const { parseActionMarkers } = require('../../../../voice/cartesia-speech-service');

      parseActionMarkers.mockReturnValue([{ name: 'wave', time: 0, duration: 2.5 }]);

      const result = await tool.execute(
        {
          action: 'speak',
          text: 'Hello ${action:wave}',
          speak_action: 'wave',
          speak_emotion: 'happy',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-dedupe-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const meta = (result as any)._meta;
      const waveAnimations = (meta?.result?.animations || []).filter((a: any) => a.name === 'wave');
      expect(waveAnimations.length).toBe(1);
    });
  });

  describe('speak DiP motion', () => {
    it('accepts dip_action/dip_emotion as required speak motion metadata', async () => {
      const result = await tool.execute(
        {
          action: 'speak',
          text: 'DiP metadata only.',
          dip_action: 'wave',
          dip_emotion: 'happy',
          motion_engine: 'dip',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-dip-metadata-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      expect(result.isError).toBe(false);
      const meta = (result as any)._meta;
      expect(meta?.result?.speak_action).toBe('wave');
      expect(meta?.result?.speak_emotion).toBe('happy');
      expect(meta?.result?.motion_engine).toBe('dip');
    });

    it('emits playback event when motion_engine=dip', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');
      await tool.execute(
        {
          action: 'speak',
          text: 'DiP playback event.',
          dip_action: 'jump',
          dip_emotion: 'happy',
          motion_engine: 'dip',
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-dip-playback-event-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      const playbackEvents = emitEventToSession.mock.calls
        .map((call: any[]) => call?.[1])
        .filter((event: any) => event?.type === 'avatar_mimic_playback');
      expect(playbackEvents.length).toBeGreaterThan(0);
      expect(playbackEvents[0]?.recording?.frames?.length).toBeGreaterThan(1);
    });

    it('uses dip_payload tracks in speak and maps Mixamo bones', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');
      await tool.execute(
        {
          action: 'speak',
          text: 'DiP payload in speak.',
          speak_action: 'wave',
          speak_emotion: 'happy',
          motion_engine: 'dip',
          dip_payload: {
            fps: 30,
            pose: {
              mixamorigLeftArm: [
                [0, 0, 0, 1],
                [0.1, 0, 0, 0.995],
                [0.2, 0, 0, 0.98],
              ],
            },
            face: {
              jawOpen: [0.1, 0.3, 0.2],
            },
          },
          force_file: true,
          output_path: path.join(os.tmpdir(), 'avatar-speak-dip-payload-test.wav'),
        },
        { sessionId: 'test-session', agentId: 'test-agent' }
      );

      const playbackEvent = emitEventToSession.mock.calls
        .map((call: any[]) => call?.[1])
        .find((event: any) => event?.type === 'avatar_mimic_playback');
      expect(playbackEvent).toBeTruthy();
      expect(playbackEvent.recording.frames).toHaveLength(3);
      expect(playbackEvent.recording.frames[1].pose.leftUpperArm).toEqual([0.1, 0, 0, 0.995]);
      expect(playbackEvent.recording.frames[1].face.jawOpen).toBe(0.3);
    });

    it('loads dip_path JSON in speak mode', async () => {
      const { emitEventToSession } = require('../../../../chat/chat-orchestrator-service');
      const dipPath = path.join(os.tmpdir(), `dip-speak-payload-${Date.now()}.json`);
      fs.writeFileSync(
        dipPath,
        JSON.stringify({
          fps: 24,
          bones: {
            mixamorigRightArm: [
              [0, 0, 0, 1],
              [0, -0.1, 0, 0.995],
            ],
          },
        }),
        'utf-8'
      );

      try {
        await tool.execute(
          {
            action: 'speak',
            text: 'DiP path in speak.',
            speak_action: 'wave',
            speak_emotion: 'happy',
            motion_engine: 'dip',
            dip_path: dipPath,
            force_file: true,
            output_path: path.join(os.tmpdir(), 'avatar-speak-dip-path-test.wav'),
          },
          { sessionId: 'test-session', agentId: 'test-agent' }
        );

        const playbackEvent = emitEventToSession.mock.calls
          .map((call: any[]) => call?.[1])
          .find((event: any) => event?.type === 'avatar_mimic_playback');
        expect(playbackEvent).toBeTruthy();
        expect(playbackEvent.recording.frames).toHaveLength(2);
        expect(playbackEvent.recording.frames[1].pose.rightUpperArm).toEqual([0, -0.1, 0, 0.995]);
      } finally {
        fs.unlinkSync(dipPath);
      }
    });
  });
});
