/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

import { FileStorageManager } from './file-storage-manager';
import { DesktopService } from './desktop-automation-service';

describe('DesktopService recording persistence and janitor', () => {
  let tempRoot: string;
  let originalUserDataPath: string | undefined;

  beforeEach(() => {
    originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-service-test-'));
    process.env.AGLIT_USER_DATA_PATH = tempRoot;
    jest.restoreAllMocks();
  });

  afterEach(() => {
    if (originalUserDataPath === undefined) {
      delete process.env.AGLIT_USER_DATA_PATH;
    } else {
      process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  const createService = () => {
    const startupReconcileSpy = jest
      .spyOn(DesktopService.prototype, 'reconcilePersistedRecordingsOnStartup')
      .mockResolvedValue();
    const startupCleanupSpy = jest
      .spyOn(DesktopService.prototype, 'cleanupStaleMacScreenRecordingArtifacts')
      .mockResolvedValue();
    const createPlatformSpy = jest
      .spyOn(DesktopService.prototype as any, 'createPlatformAutomation')
      .mockReturnValue({
        getAutomationMethod: () => 'test',
      });

    const service = new DesktopService(
      new FileStorageManager(),
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );

    startupReconcileSpy.mockRestore();
    startupCleanupSpy.mockRestore();
    createPlatformSpy.mockRestore();
    return service;
  };

  it('rehydrates fresh persisted recordings on startup reconciliation', async () => {
    const service = createService();
    const registryDir = path.join(tempRoot, 'desktop-recordings');
    fs.mkdirSync(registryDir, { recursive: true });
    fs.writeFileSync(
      path.join(registryDir, 'active-recordings.json'),
      JSON.stringify([
        {
          sessionId: 'session-live',
          agentId: 'root-agent',
          pid: 4242,
          outputPath: '/tmp/live.mov',
          startTime: Date.now() - 60_000,
          display: 1,
          platform: process.platform,
        },
      ]),
      'utf8'
    );

    jest.spyOn(service as any, 'isProcessAlive').mockReturnValue(true);

    await DesktopService.prototype.reconcilePersistedRecordingsOnStartup.call(service);

    expect(service.getRecording('session-live')).toMatchObject({
      sessionId: 'session-live',
      agentId: 'root-agent',
      pid: 4242,
      outputPath: '/tmp/live.mov',
    });
  });

  it('deletes stale orphaned macOS ScreenRecordings artifacts', async () => {
    const service = createService();
    const artifactsDir = path.join(tempRoot, 'ScreenRecordings');
    fs.mkdirSync(artifactsDir, { recursive: true });

    const stalePath = path.join(artifactsDir, 'stale.mov');
    const recentPath = path.join(artifactsDir, 'recent.mov');
    fs.writeFileSync(stalePath, 'stale');
    fs.writeFileSync(recentPath, 'recent');

    const now = Date.now();
    const staleTime = new Date(now - 26 * 60 * 60 * 1000);
    const recentTime = new Date(now - 60 * 60 * 1000);
    fs.utimesSync(stalePath, staleTime, staleTime);
    fs.utimesSync(recentPath, recentTime, recentTime);

    jest.spyOn(service as any, 'getMacScreenRecordingArtifactsDir').mockReturnValue(artifactsDir);
    jest.spyOn(service as any, 'listActiveScreencapturePids').mockResolvedValue(new Set());
    (service as any).persistedRecordings = new Map();

    await DesktopService.prototype.cleanupStaleMacScreenRecordingArtifacts.call(service);

    expect(fs.existsSync(stalePath)).toBe(false);
    expect(fs.existsSync(recentPath)).toBe(true);
  });
});
