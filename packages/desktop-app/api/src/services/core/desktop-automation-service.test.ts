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

  it('treats failed ScreenCaptureKit helper startup as a stream-stopping capture error', () => {
    const service = createService();

    expect(
      (service as any).shouldStopStreamAfterError(
        new Error('Screen capture helper exited before becoming ready')
      )
    ).toBe(true);
    expect(
      (service as any).shouldStopStreamAfterError(
        new Error('Screen capture helper failed to become ready within 5000ms')
      )
    ).toBe(true);
  });

  it('fails streams fast for unavailable capture infrastructure', () => {
    const service = createService();

    expect(
      (service as any).shouldFailStreamFastForCaptureError(
        new Error('Screen capture helper exited before becoming ready')
      )
    ).toBe(true);
    expect(
      (service as any).shouldFailStreamFastForCaptureError(
        new Error('desktopCapturer not available')
      )
    ).toBe(true);
    expect(
      (service as any).shouldFailStreamFastForCaptureError(new Error('window not found: 1234'))
    ).toBe(false);
  });

  it('stops and clears persisted recordings on startup reconciliation', async () => {
    const service = createService();
    const registryDir = path.join(tempRoot, 'desktop-recordings');
    fs.mkdirSync(registryDir, { recursive: true });
    const registryPath = path.join(registryDir, 'active-recordings.json');
    fs.writeFileSync(
      registryPath,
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
    const processKillSpy = jest.spyOn(process, 'kill').mockImplementation(() => true as any);

    await DesktopService.prototype.reconcilePersistedRecordingsOnStartup.call(service);

    expect(processKillSpy).toHaveBeenCalledWith(4242, 'SIGINT');
    expect(service.getRecording('session-live')).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(registryPath, 'utf8'))).toEqual([]);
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

  it('clears persisted registry entries during shutdown cleanup', async () => {
    const service = createService();
    const registryDir = path.join(tempRoot, 'desktop-recordings');
    fs.mkdirSync(registryDir, { recursive: true });
    const registryPath = path.join(registryDir, 'active-recordings.json');

    service.registerRecording('session-cleanup', {
      sessionId: 'session-cleanup',
      agentId: 'root-agent',
      pid: 5150,
      outputPath: '/tmp/cleanup.mov',
      startTime: Date.now(),
      display: 1,
    });

    await service.persistActiveRecording({
      sessionId: 'session-cleanup',
      agentId: 'root-agent',
      pid: 5150,
      outputPath: '/tmp/cleanup.mov',
      startTime: Date.now(),
      display: 1,
    });

    const stopRecordingSpy = jest.spyOn(service, 'stopRecording').mockResolvedValue();

    await service.cleanupAllRecordings();

    expect(stopRecordingSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-cleanup', pid: 5150 })
    );
    expect(service.getRecording('session-cleanup')).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(registryPath, 'utf8'))).toEqual([]);
  });

  it('resolves a listed hwnd from the same inventory that list returns', async () => {
    const service = createService();
    const listed = {
      id: 1114486,
      numericId: 1114486,
      title: 'C:\\Windows\\system32\\cmd.exe',
      appId: 'C:\\Windows\\system32\\cmd.exe',
      ownerName: 'Windows Command Processor',
      bounds: { x: 8, y: 8, width: 993, height: 519 },
      isFrontmost: false,
      platform: process.platform,
    };
    (service as any).windowManagementService = {
      listRunningApplications: jest.fn().mockResolvedValue([
        {
          name: 'Windows Command Processor',
          appId: 'C:\\Windows\\system32\\cmd.exe',
          frontmost: false,
          windows: [
            {
              id: '1114486',
              title: 'C:\\Windows\\system32\\cmd.exe',
              bounds: listed.bounds,
              isFrontmost: false,
            },
          ],
        },
      ]),
    };
    jest.spyOn(service, 'getWindows').mockResolvedValue([]);

    await expect(service.getWindowById(1114486, 'C:\\Windows\\system32\\cmd.exe')).resolves.toEqual(
      {
        id: 1114486,
        numericId: 1114486,
        title: 'C:\\Windows\\system32\\cmd.exe',
        appId: 'C:\\Windows\\system32\\cmd.exe',
        ownerName: 'Windows Command Processor',
        bounds: listed.bounds,
        isFrontmost: false,
        platform: process.platform,
      }
    );
    expect(service.getWindows).not.toHaveBeenCalled();
  });

  it('resolves a listed hwnd through the window manager even when app-scoped listing is empty', async () => {
    const service = createService();
    const enumerated = {
      id: '327900',
      title: 'Profile 1 - Microsoft Edge',
      appName: 'Microsoft Edge',
      ownerName: 'Microsoft Edge',
      appId: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      pid: 4242,
      isOnScreen: true,
      isFrontmost: true,
      bounds: { x: 10, y: 20, width: 800, height: 600 },
    };
    (service as any).windowManagementService = {
      getWindowById: jest.fn().mockResolvedValue(enumerated),
    };
    jest.spyOn(service, 'getWindows').mockResolvedValue([]);

    await expect(
      service.getWindowById(
        327900,
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      )
    ).resolves.toEqual({
      id: 327900,
      numericId: 327900,
      title: 'Profile 1 - Microsoft Edge',
      appId: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      ownerName: 'Microsoft Edge',
      ownerProcessId: 4242,
      bounds: { x: 10, y: 20, width: 800, height: 600 },
      isFrontmost: true,
      platform: process.platform,
    });
    expect(service.getWindows).not.toHaveBeenCalled();
  });

  it('resolves a listed hwnd through inspectWindowHandle when enumeration misses', async () => {
    const service = createService();
    const inspected = {
      id: 787104,
      numericId: 787104,
      title: '',
      appId: '',
      ownerName: '',
      bounds: { x: 12, y: 34, width: 993, height: 519 },
      isFrontmost: false,
      platform: 'windows' as const,
    };
    (service as any).windowManagementService = {
      getWindowById: jest.fn().mockResolvedValue(null),
    };
    (service as any).automation.inspectWindowHandle = jest.fn().mockResolvedValue(inspected);
    jest.spyOn(service, 'getWindows').mockResolvedValue([]);

    await expect(service.getWindowById(787104, 'C:\\Windows\\system32\\cmd.exe')).resolves.toEqual({
      ...inspected,
      appId: 'C:\\Windows\\system32\\cmd.exe',
    });
  });

  it('resolves a listed hwnd when the scoped appId filter returns no windows', async () => {
    const service = createService();
    const listed = {
      id: 524360,
      numericId: 524360,
      title: 'C:\\Windows\\system32\\cmd.exe',
      appId: 'C:\\Windows\\system32\\cmd.exe',
      ownerName: 'Windows Command Processor',
      bounds: { x: 0, y: 0, width: 993, height: 519 },
      isFrontmost: false,
      platform: 'windows' as const,
    };
    jest.spyOn(service, 'getWindows').mockImplementation(async (appId?: string) => {
      if (appId) {
        return [];
      }
      return [listed];
    });

    await expect(service.getWindowById(524360, 'C:\\Windows\\system32\\cmd.exe')).resolves.toEqual(
      listed
    );
  });
});
