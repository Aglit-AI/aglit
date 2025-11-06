import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

import express from 'express';
import request from 'supertest';
import { container } from 'tsyringe';
import { createLiveStreamInteractionRouter } from '../../packages/desktop-app/api/src/routers/live-stream-interaction-router';
import { AgentManagementService } from '../../packages/desktop-app/api/src/services/agent/agent-management-service';
import { ToolApprovalService } from '../../packages/desktop-app/api/src/services/agent/tool-approval-service';
import { BrowserService } from '../../packages/desktop-app/api/src/services/core/browser-service';
import { FileStorageManager } from '../../packages/desktop-app/api/src/services/core/file-storage-manager';
import { SessionManager } from '../../packages/desktop-app/api/src/services/core/session-manager';
import { BrowserProfileService } from '../../packages/desktop-app/api/src/services/profile/browser-profile-service';
import { SessionsService } from '../../packages/desktop-app/api/src/services/sessions-service';
import { DesktopService } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/desktop-service';
import { SessionReplayService } from '../../packages/desktop-app/api/src/services/live-stream/session-replay-service';
import { buildReplaySnapshot } from '../../packages/desktop-app/api/src/streams/replay-snapshot';
import {
  createDesktopServiceMock,
  type DesktopServiceMock,
} from '../utils/create-desktop-service-mock';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const waitFor = async (predicate: () => boolean, timeoutMs = 15000, intervalMs = 250) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) {
      return;
    }
    await delay(intervalMs);
  }
  throw new Error('waitFor timed out');
};

const setupBrowserService = async (): Promise<BrowserService> => {
  container.reset();

  const storageManager = new FileStorageManager();
  container.registerInstance('StorageManager', storageManager);
  container.registerInstance('StorageInterface', storageManager);
  container.registerInstance(FileStorageManager, storageManager);

  const sessionManager = new SessionManager(storageManager);
  container.registerInstance('SessionManager', sessionManager);
  container.registerInstance(SessionManager, sessionManager);

  const toolApprovalService = new ToolApprovalService(storageManager);
  container.registerInstance('ToolApprovalService', toolApprovalService);
  container.registerInstance(ToolApprovalService, toolApprovalService);

  const agentManagementService = new AgentManagementService(
    null as any,
    storageManager,
    toolApprovalService
  );
  await agentManagementService.initializeAsync();
  container.registerInstance('AgentManagementService', agentManagementService);
  container.registerInstance(AgentManagementService, agentManagementService);

  const browserProfileService = new BrowserProfileService(storageManager);
  container.registerInstance('BrowserProfileService', browserProfileService);
  container.registerInstance(BrowserProfileService, browserProfileService);

  const desktopServiceMock: DesktopServiceMock = createDesktopServiceMock();
  const desktopService = desktopServiceMock as unknown as DesktopService;
  container.registerInstance('DesktopService', desktopService);
  container.registerInstance(DesktopService, desktopService);

  const sessionReplayService = {
    startStreamRecording: jest.fn().mockResolvedValue(true),
    feedFrameToRecording: jest.fn().mockResolvedValue(true),
    stopStreamRecording: jest.fn().mockResolvedValue({}),
  } as unknown as SessionReplayService;
  container.registerInstance(SessionReplayService, sessionReplayService);
  container.registerInstance('SessionReplayService', sessionReplayService);

  const browserService = new BrowserService(
    storageManager,
    browserProfileService,
    sessionManager,
    desktopService,
    sessionReplayService
  );
  container.registerInstance('BrowserService', browserService);
  container.registerInstance(BrowserService, browserService);

  return browserService;
};

describe('Browser live stream stop-and-replay flow', () => {
  let server: http.Server;
  let testUrl: string;
  let tmpRoot: string;
  let originalUserDataPath: string | undefined;
  let browserService: BrowserService;

  beforeAll(async () => {
    jest.setTimeout(180_000);

    originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-browser-e2e-'));
    process.env.AGLIT_USER_DATA_PATH = tmpRoot;
    process.env.AGLIT_SUPPRESS_STORAGE_LOGS = '1';
    process.env.AGLIT_SKIP_DEFAULT_AGENT_VERSIONS = '1';

    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Browser Stream Test</title>
          <script>
            window.addEventListener('load', () => {
              fetch('/data.json')
                .then(resp => resp.json())
                .then(data => {
                  const div = document.createElement('div');
                  div.id = 'result';
                  div.textContent = data.message;
                  document.body.appendChild(div);
                })
                .catch(err => {
                  const div = document.createElement('div');
                  div.id = 'error';
                  div.textContent = err?.message || 'fetch failed';
                  document.body.appendChild(div);
                });
            });
          </script>
        </head>
        <body>
          <h1>Browser Stream Fixture</h1>
        </body>
      </html>
    `;

    server = http.createServer((req, res) => {
      if (!req.url) {
        res.statusCode = 404;
        res.end();
        return;
      }

      if (req.url === '/' || req.url.startsWith('/index')) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(html);
        return;
      }

      if (req.url === '/data.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'stream-test' }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });

    await new Promise<void>((resolve, reject) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address) {
          reject(new Error('Test HTTP server failed to provide an address'));
          return;
        }

        const port =
          typeof address === 'string'
            ? Number(address.split(':').pop())
            : (address as AddressInfo).port;

        if (!Number.isFinite(port)) {
          reject(new Error('Test HTTP server did not return a numeric port'));
          return;
        }

        testUrl = `http://127.0.0.1:${port}/`;
        resolve();
      });
      server.on('error', reject);
    });

    browserService = await setupBrowserService();
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }

    if (tmpRoot && fs.existsSync(tmpRoot)) {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // ignore cleanup issues
      }
    }

    if (originalUserDataPath === undefined) {
      delete process.env.AGLIT_USER_DATA_PATH;
    } else {
      process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    }
  });

  it('captures video and network artifacts when a browser session stops', async () => {
    const agentId = 'browser-test-agent';
    const sessionId = `session-${Date.now()}`;

  const navigationResult = await browserService.navigateToUrl(
    sessionId,
    'default',
    testUrl,
    { timeoutMs: 20000 },
    agentId
  );

    expect(navigationResult.success).toBe(true);

    // allow time for background fetch + recording
    await delay(5000);

    await browserService.closeSession(sessionId, agentId);

    const sessionPath = path.join(
      process.env.AGLIT_USER_DATA_PATH as string,
      'agents',
      agentId,
      'sessions',
      sessionId
    );

    expect(fs.existsSync(sessionPath)).toBe(true);

    const recordingsDir = path.join(sessionPath, 'recordings');
    await waitFor(
      () =>
        fs.existsSync(recordingsDir) &&
        fs.readdirSync(recordingsDir).some(file => file.endsWith('.mov')),
      20000
    );

    const recordingFiles = fs.readdirSync(recordingsDir).filter(file => file.endsWith('.mov'));
    expect(recordingFiles.length).toBeGreaterThan(0);

    const recordingHostPath = path.join(recordingsDir, recordingFiles[0]);
    const recordingStat = fs.statSync(recordingHostPath);
    expect(recordingStat.size).toBeGreaterThan(0);

    // ensure thumbnail exists
    await waitFor(
      () =>
        fs.readdirSync(recordingsDir).some(file => file.startsWith('thumbnail-') && file.endsWith('.png')),
      10000
    );

    // Ensure the service can resolve session asset URIs for the recording/thumbnail.
    const assetInfo = await browserService.ensureSessionRecordingAssets(sessionId, agentId);
    expect(assetInfo?.recordingPath).toBeTruthy();
    expect(assetInfo?.thumbnailPath).toBeTruthy();

    if (assetInfo?.recordingPath) {
      expect(assetInfo.recordingPath.startsWith('aglit-session://')).toBe(true);
    }

    const snapshot = buildReplaySnapshot({
      streamType: 'browser',
      title: 'Browser',
      toolName: 'Browser',
      statusWithoutRecording: 'ended',
      statusMessage: 'Browser stream ended for testing',
      reason: null,
      recordingInfo: assetInfo ?? undefined,
      existingMedia: null,
    });

    expect(snapshot.kind).toBe('recording');
    expect(snapshot.update.media.kind).toBe('video');

    const networkSummaryPath = path.join(
      sessionPath,
      'browser',
      'network-requests',
      'requests-summary.json'
    );

    await waitFor(() => fs.existsSync(networkSummaryPath), 10000);
    const networkSummary = JSON.parse(fs.readFileSync(networkSummaryPath, 'utf8'));

    expect(Array.isArray(networkSummary)).toBe(true);
    expect(networkSummary.length).toBeGreaterThan(0);

    const hasDataFetch = networkSummary.some(
      (entry: any) => typeof entry?.url === 'string' && entry.url.includes('/data.json')
    );
    expect(hasDataFetch).toBe(true);
  });

  it('routes browser live stream interactions through the tools provider', async () => {
    const agentId = 'browser-interaction-agent';
    const sessionId = `session-${Date.now()}-interaction`;

  const navigationResult = await browserService.navigateToUrl(
    sessionId,
    'default',
    testUrl,
    { timeoutMs: 20000 },
    agentId
  );

    expect(navigationResult.success).toBe(true);

    const app = express();
    app.use(express.json());

    const executeToolMock = jest.fn(async (_toolId: string, args: any) => ({
      content: [
        {
          type: 'text',
          text: 'ok',
        },
      ],
      isError: false,
      metadata: {
        source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      },
    }));

    const router = createLiveStreamInteractionRouter({
      browserService,
      toolsProviderService: {
        executeTool: executeToolMock,
      } as any,
    });

    app.use('/live-stream-interactions', router);

    executeToolMock.mockClear();
    await request(app)
      .post('/live-stream-interactions/browser/navigate')
      .send({ sessionId, url: `${testUrl}?via=router` })
      .expect(200);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
    let [toolId, args, context] = executeToolMock.mock.calls[0];
    expect(toolId).toBe('1p_browser_navigate');
    expect(args).toMatchObject({
      url: `${testUrl}?via=router`,
      initiatedBy: 'user',
      sessionId,
    });
    expect(context).toMatchObject({ agentId, sessionId });

    executeToolMock.mockClear();
    await request(app)
      .post('/live-stream-interactions/browser/click')
      .send({ sessionId, x: 120, y: 240 })
      .expect(200);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
    [toolId, args, context] = executeToolMock.mock.calls[0];
    expect(toolId).toBe('1p_browser_click');
    expect(args).toMatchObject({ x: 120, y: 240, initiatedBy: 'user', sessionId });
    expect(context).toMatchObject({ agentId, sessionId });

    executeToolMock.mockClear();
    await request(app)
      .post('/live-stream-interactions/browser/scroll')
      .send({ sessionId, deltaY: 180 })
      .expect(200);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
    [toolId, args, context] = executeToolMock.mock.calls[0];
    expect(toolId).toBe('1p_browser_scroll');
    expect(args).toMatchObject({ deltaY: 180, initiatedBy: 'user', sessionId });
    expect(context).toMatchObject({ agentId, sessionId });

    executeToolMock.mockClear();
    await request(app)
      .post('/live-stream-interactions/browser/type')
      .send({ sessionId, text: 'hello team', pressEnter: true })
      .expect(200);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
    [toolId, args, context] = executeToolMock.mock.calls[0];
    expect(toolId).toBe('1p_browser_type');
    expect(args).toMatchObject({
      text: 'hello team',
      pressEnter: true,
      initiatedBy: 'user',
      sessionId,
    });
    expect(context).toMatchObject({ agentId, sessionId });

    const storageManager = container.resolve(FileStorageManager);
    const sessionsService = new SessionsService(storageManager as any);
    const userMessageContent = '🖱️ Clicked in browser at (120, 240)';
    const messageTimestamp = new Date();

    await sessionsService.logUserMessage(sessionId, agentId, {
      content: userMessageContent,
      timestamp: messageTimestamp,
      metadata: {
        action: 'click',
        arguments: { x: 120, y: 240, target: 'browser' },
      },
    });

    const conversationLogPath = storageManager.getFullFilePath([
      'agents',
      agentId,
      'sessions',
      sessionId,
      'conversation.jsonl',
    ]);

    expect(fs.existsSync(conversationLogPath)).toBe(true);
    const conversationEntries = fs
      .readFileSync(conversationLogPath, 'utf-8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line));

    const lastEntry = conversationEntries[conversationEntries.length - 1];
    expect(lastEntry.role).toBe('user');
    expect(lastEntry.content).toBe(userMessageContent);
    expect(lastEntry.metadata?.source).toBe('user_interaction');
    expect(lastEntry.metadata?.excludeFromLLM).toBe(true);

    const assistantAfter = conversationEntries.filter(entry => {
      if (entry.role !== 'assistant') {
        return false;
      }
      const entryTs = new Date(entry.timestamp).getTime();
      const lastTs = new Date(lastEntry.timestamp).getTime();
      return entryTs >= lastTs;
    });
    expect(assistantAfter.length).toBe(0);

    await browserService.closeSession(sessionId, agentId);
  });
});
