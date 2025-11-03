import { jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { FileStorageManager } from '../../packages/desktop-app/api/src/services/core/file-storage-manager';
import { BrowserService } from '../../packages/desktop-app/api/src/services/core/browser-service';
import { SessionReplayService } from '../../packages/desktop-app/api/src/services/live-stream/session-replay-service';

describe('BrowserService network capture persistence', () => {
  const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;

  let tmpRoot: string;
  let storageManager: FileStorageManager;
  let browserService: BrowserService;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-service-network-'));
    process.env.AGLIT_USER_DATA_PATH = tmpRoot;

    storageManager = new FileStorageManager();
    const sessionReplayService = {
      startStreamRecording: jest.fn().mockResolvedValue(true),
      feedFrameToRecording: jest.fn().mockResolvedValue(true),
      stopStreamRecording: jest.fn().mockResolvedValue({}),
    } as unknown as SessionReplayService;

    browserService = new BrowserService(
      storageManager,
      {} as any,
      {} as any,
      {
        stopRecording: jest.fn(),
        removeRecording: jest.fn(),
      } as any,
      sessionReplayService
    );
  });

  afterAll(() => {
    process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Ignore cleanup issues in tests
    }
  });

  it('writes per-request artifacts and summary when saving session logs', async () => {
    const agentId = 'test-agent';
    const sessionId = 'session-123';
    const sessionPath = path.join(
      tmpRoot,
      'agents',
      agentId,
      'sessions',
      sessionId,
      'browser'
    );
    fs.mkdirSync(sessionPath, { recursive: true });

    const timestamp = Date.now();
    const session = {
      sessionId,
      internalSessionId: `${agentId}::${sessionId}`,
      agentId,
      networkLogs: [
        {
          id: 'req-1',
          timestamp,
          url: 'https://example.com/api/test',
          method: 'GET',
          status: 200,
          requestHeaders: { accept: 'application/json' },
          responseHeaders: { 'content-type': 'application/json' },
          resourceType: 'xhr',
          size: 1234,
        },
      ],
      consoleLogs: [],
      userActions: [],
      createdAt: new Date(),
      tracingSupported: false,
      tracingActive: false,
      runtime: 'chromium' as const,
    };

    await (browserService as any).saveSessionLogs(session, sessionPath);

    const networkDir = path.join(sessionPath, 'network-requests');
    expect(fs.existsSync(networkDir)).toBe(true);

    const networkFiles = fs.readdirSync(networkDir).sort();
    expect(networkFiles.length).toBeGreaterThanOrEqual(2); // at least summary + one request
    const summaryPath = path.join(networkDir, 'requests-summary.json');
    expect(fs.existsSync(summaryPath)).toBe(true);

    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    expect(Array.isArray(summary)).toBe(true);
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      method: 'GET',
      url: 'https://example.com/api/test',
      status: 200,
      source: 'session',
    });

    const requestFiles = networkFiles.filter(file => file.endsWith('.json') && file !== 'requests-summary.json');
    expect(requestFiles).toHaveLength(1);

    const requestData = JSON.parse(
      fs.readFileSync(path.join(networkDir, requestFiles[0]), 'utf8')
    );
    expect(requestData).toMatchObject({
      url: 'https://example.com/api/test',
      method: 'GET',
      status: 200,
      capturedSource: 'session',
      requestHeaders: expect.any(Object),
      responseHeaders: expect.any(Object),
    });
  });
});
