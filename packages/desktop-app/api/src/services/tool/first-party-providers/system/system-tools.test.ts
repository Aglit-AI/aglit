/// <reference types="jest" />
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import { SystemToolsProvider } from './system-tools';

function createProviderWithStubs(): SystemToolsProvider {
  const noop = () => {};
  const pausedToolService = {
    registerUserInputRequest: jest.fn(),
    waitForApprovalResolution: jest.fn(),
    listPendingApprovalsForSession: jest.fn().mockReturnValue([]),
    getPendingApprovalsForSession: jest.fn().mockReturnValue([]),
  };

  return new SystemToolsProvider(
    {} as any, // AgentManagementService
    {} as any, // SessionManager
    {} as any, // ChatOrchestratorService
    {} as any, // RemoteMcpSessionService
    {} as any, // StreamStateRepository
    {} as any, // TaskService
    {} as any, // TaskWebhookService
    {} as any, // ChatHistoryService
    {} as any, // ConversationSearchService
    {} as any, // SessionTodoService
    {} as any, // RemoteAccessService
    {} as any, // ApiKeyService
    {} as any, // AgentSyncService
    {} as any, // LiveStreamControllerService
    {} as any, // CameraCaptureService
    {} as any, // RemoteCameraService
    {} as any, // DesktopService
    {} as any, // DesktopAppProfileService
    { stopAllStreamsForSession: noop } as any, // WindowRecordingService
    pausedToolService as any
  );
}

describe('SystemToolsProvider voice helpers', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns speech transcripts within the requested window', async () => {
    const provider = createProviderWithStubs();
    const tmpPath = path.join(os.tmpdir(), `voice-ws-${Date.now()}.log`);
    const now = Date.now();
    const earlier = new Date(now - 5000).toISOString();
    const nowIso = new Date(now).toISOString();
    const log = [
      `[${earlier}] 🎤 [VoiceWS] Direct buffer result: {"text":"hello"}`,
      `[${nowIso}] 🎤 [VoiceWS] Direct buffer result: {"text":"approve all"}`,
    ].join('\n');
    fs.writeFileSync(tmpPath, log, 'utf-8');

    (provider as any).getVoiceLogPath = () => tmpPath;

    const result = await (provider as any).viewSpeech(
      { action: 'view_speech', windowSeconds: 10 },
      undefined
    );

    expect(result.isError).toBe(false);
    const entries = result._meta?.result?.entries as Array<{ text: string }>;
    expect(entries?.length).toBeGreaterThanOrEqual(1);
    expect(entries?.some(e => e.text.includes('approve all'))).toBe(true);
  });

  it('propagates cutoff hints through request_user_input when speech looked empty', async () => {
    const provider = createProviderWithStubs();
    const pausedToolService = (provider as any).toolApprovalService as {
      waitForApprovalResolution: jest.Mock;
      registerUserInputRequest: jest.Mock;
    };

    (provider as any).detectRecentSpeechCutoff = jest.fn(() => ({
      suspected: true,
      entries: ['2026-01-06T00:00:00Z Empty transcription after fallback'],
    }));

    pausedToolService.waitForApprovalResolution.mockResolvedValue({
      status: 'approved',
      entry: {
        manualActions: [{ id: 'done', label: 'Done' }],
        chosenActionId: 'done',
      },
    });

    const result = await (provider as any).handleRequestUserInput(
      { action: 'request_user_input', summary: 'Need confirmation', details: 'say ok' },
      { sessionId: 's1', agentId: 'a1' }
    );

    expect(pausedToolService.registerUserInputRequest).toHaveBeenCalled();
    expect(result.isError).toBe(false);
    expect(result._meta?.result?.cutoffSuspected).toBe(true);
    expect(result._meta?.result?.cutoffSnippets?.length).toBeGreaterThan(0);
  });

  it('lists paginated speech clips with transcript and audio path', async () => {
    const provider = createProviderWithStubs();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `voice-clips-${Date.now()}-`));
    const framesPath = path.join(tmpDir, 'frames.jsonl');
    const audioVoice = path.join(tmpDir, 'voice-a.wav');
    const audioWake = path.join(tmpDir, 'wake-a.wav');

    try {
      fs.writeFileSync(audioVoice, Buffer.from([0x00, 0x01]), 'binary');
      fs.writeFileSync(audioWake, Buffer.from([0x01, 0x02]), 'binary');

      const now = Date.now();
      const frames = [
        {
          timestamp: now - 3000,
          sessionId: 'session-a',
          transcript: 'hello from voice',
          audioPath: audioVoice,
          source: 'voice',
          audioDurationMs: 1200,
        },
        {
          timestamp: now - 1000,
          sessionId: 'session-a',
          transcript: 'wake up command',
          audioPath: audioWake,
          source: 'wake_word',
          audioDurationMs: 900,
        },
      ];
      fs.writeFileSync(framesPath, frames.map(frame => JSON.stringify(frame)).join('\n'), 'utf-8');

      (provider as any).getVoiceLearningFramesPath = () => framesPath;

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'list_speech_clips',
          windowSeconds: 60,
          source: 'wake_word',
          limit: 1,
          offset: 0,
        },
        { id: 'exec-1', sessionId: 'current-session', agentId: 'root-agent' } as any
      );

      expect(result.isError).toBe(false);
      const payload = JSON.parse((result.content?.[0] as any).text);
      expect(payload.action).toBe('list_speech_clips');
      expect(payload.success).toBe(true);
      expect(payload.total).toBe(1);
      expect(payload.returned).toBe(1);
      expect(payload.clips).toHaveLength(1);
      expect(payload.clips[0].source).toBe('wake_word');
      expect(payload.clips[0].transcript).toContain('wake up command');
      expect(payload.clips[0].audioPath).toBe(audioWake);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
