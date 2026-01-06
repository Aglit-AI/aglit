/// <reference types="jest" />
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import { SystemToolsProvider } from './system-tools';

function createProviderWithStubs(): SystemToolsProvider {
  const noop = () => {};
  const pausedToolService = {
    registerManualIntervention: jest.fn(),
    waitForApprovalResolution: jest.fn(),
    listPendingApprovalsForSession: jest.fn().mockReturnValue([]),
    getPendingApprovalsForSession: jest.fn().mockReturnValue([]),
  };

  return new SystemToolsProvider(
    {} as any, // AgentManagementService
    {} as any, // EvaluationStorageService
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

  it('propagates cutoff hints through manual_intervention when speech looked empty', async () => {
    const provider = createProviderWithStubs();
    const pausedToolService = (provider as any).toolApprovalService as {
      waitForApprovalResolution: jest.Mock;
      registerManualIntervention: jest.Mock;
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

    const result = await (provider as any).handleManualIntervention(
      { action: 'manual_intervention', summary: 'Need confirmation', details: 'say ok' },
      { sessionId: 's1', agentId: 'a1' }
    );

    expect(pausedToolService.registerManualIntervention).toHaveBeenCalled();
    expect(result.isError).toBe(false);
    expect(result._meta?.result?.cutoffSuspected).toBe(true);
    expect(result._meta?.result?.cutoffSnippets?.length).toBeGreaterThan(0);
  });
});
