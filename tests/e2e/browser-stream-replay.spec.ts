import http from 'http';
import { AddressInfo } from 'net';
import fs from 'fs';
import os from 'os';
import path from 'path';
import fetch from 'node-fetch';
import { execFileSync } from 'child_process';
import { test, expect, _electron as electron, ElectronApplication } from '@playwright/test';

const AGENT_ID = 'software-engineer-agent';
const BROWSER_STREAM_ID_SUFFIX = ':browser';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const waitForCondition = async (
  check: () => Promise<boolean> | boolean,
  timeoutMs = 30000,
  intervalMs = 500
) => {
  const start = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const result = await check();
    if (result) {
      return;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitForCondition timed out');
    }
    await delay(intervalMs);
  }
};

interface LaunchResult {
  app: ElectronApplication;
  serverPort: number;
  userDataRoot: string;
}

const launchDesktopApp = async (): Promise<LaunchResult> => {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const isWindows = process.platform === 'win32';
  const binaryName = isWindows ? 'electron.cmd' : 'electron';

  const candidateBinaries = [
    path.join(repoRoot, 'node_modules', '.bin', binaryName),
    path.join(repoRoot, 'packages', 'desktop-app', 'node_modules', '.bin', binaryName),
  ];

  const electronBinary = candidateBinaries.find(candidate => fs.existsSync(candidate));
  if (!electronBinary) {
    throw new Error(
      `Electron binary not found. Checked:${candidateBinaries
        .map(candidate => `\n  - ${candidate}`)
        .join('')}`
    );
  }

  const mainEntry = path.resolve(
    repoRoot,
    'packages',
    'desktop-app',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js'
  );
  if (!fs.existsSync(mainEntry)) {
    throw new Error(
      [
        'Desktop app main bundle not found.',
        'Run `npm run build:electron --workspace=@aglit-ai/desktop-app` before executing this test.',
      ].join(' ')
    );
  }

  const configuredPort = 55000 + Math.floor(Math.random() * 2000);
  const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-browser-stream-e2e-'));

  let resolvedPort: number | null = null;

  const app = await electron.launch({
    executablePath: electronBinary,
    args: [mainEntry],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AGLIT_SUPPRESS_STORAGE_LOGS: '1',
      AGLIT_SKIP_DEFAULT_AGENT_VERSIONS: '1',
      AGLIT_USER_DATA_PATH: userDataRoot,
      SERVER_PORT: String(configuredPort),
      PLAYWRIGHT_CONTROLLED: '1',
    },
  });

  const childProcess = app.process();
  childProcess.stdout?.on('data', data => {
    const text = data.toString();
    const sanitized = text.replace(/\x1b\[[0-9;]*m/g, '');
    console.log(`[main] ${text.trimEnd()}`);
    const match = sanitized.match(/Main Server \(Local UI\) running on http:\/\/[^:]+:(\d+)/);
     if (match) {
       const port = Number(match[1]);
       if (Number.isFinite(port)) {
         resolvedPort = port;
       }
     }
  });
  childProcess.stderr?.on('data', data => {
    const text = data.toString();
    console.error(`[main:error] ${text.trimEnd()}`);
  });

  await waitForCondition(() => resolvedPort !== null, 60000, 200);

  return { app, serverPort: resolvedPort ?? configuredPort, userDataRoot };
};

const waitForHealth = async (baseUrl: string) => {
  await waitForCondition(async () => {
    try {
      const response = await fetch(`${baseUrl}/health`);
      return response.ok;
    } catch (error) {
      console.warn(
        `[health-check] ${baseUrl}/health unavailable: ${(error as Error).message ?? error}`
      );
      return false;
    }
  }, 90000, 500);
};

const waitForAgentList = async (baseUrl: string, agentId: string) => {
  await waitForCondition(async () => {
    try {
      const response = await fetch(`${baseUrl}/agents`);
      if (!response.ok) {
        console.warn(`[agents-check] GET /agents -> ${response.status}`);
        return false;
      }
      const body = await response.json();
      const agents = Array.isArray(body) ? body : body?.agents;
      if (!Array.isArray(agents)) {
        console.warn('[agents-check] Unexpected response shape');
        return false;
      }
      return agents.some((agent: any) => agent?.id === agentId);
    } catch (error) {
      console.warn('[agents-check] Failed to load agents:', error);
      return false;
    }
  }, 60000, 500);
};
const callTool = async ({
  baseUrl,
  agentId,
  sessionId,
  toolName,
  args,
}: {
  baseUrl: string;
  agentId: string;
  sessionId: string;
  toolName: string;
  args?: Record<string, unknown>;
}) => {
  const response = await fetch(`${baseUrl}/agents/${agentId}/tools/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${toolName}-${Date.now()}`,
      params: {
        name: toolName,
        arguments: {
          ...(args ?? {}),
        },
      },
      _meta: {
        sessionId,
        conversationSessionId: sessionId,
        stream: false,
        agentVersion: 'latest',
      },
    }),
  });

  const payload = await response.json();
  expect(response.status, JSON.stringify(payload, null, 2)).toBe(200);
  if (payload?.error) {
    throw new Error(`Tool execution failed: ${JSON.stringify(payload.error)}`);
  }
  if (payload?.result?.isError) {
    throw new Error(
      `Tool reported error: ${payload.result?.content?.[0]?.text ?? JSON.stringify(payload.result)}`
    );
  }
  return payload;
};

test.describe('Browser stream replay', () => {
  test.setTimeout(180_000);

  test('generates a replay video and network log when session stops', async () => {
    ensurePlaywrightBrowsersInstalled();
    const { app, serverPort, userDataRoot } = await launchDesktopApp();
    const baseUrl = `http://localhost:${serverPort}`;
    console.log(`[test] Using userDataRoot=${userDataRoot}`);

    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Browser Stream Replay Fixture</title>
          <script>
            window.addEventListener('load', () => {
              fetch('/data.json')
                .then(resp => resp.json())
                .then(data => {
                  const div = document.createElement('div');
                  div.id = 'result';
                  div.textContent = data.message;
                  document.body.appendChild(div);
                });
            });
          </script>
        </head>
        <body>
          <h1>E2E Browser Stream Fixture</h1>
        </body>
      </html>
    `;

    let fixtureServer: http.Server | null = null;
    let fixtureUrl = '';

    try {
      await waitForHealth(baseUrl);
      await waitForAgentList(baseUrl, AGENT_ID);

      fixtureServer = http.createServer((req, res) => {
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
        fixtureServer!.listen(0, '127.0.0.1', () => {
          const address = fixtureServer!.address();
          if (!address || typeof address === 'string') {
            reject(new Error('Fixture server failed to bind to an address'));
            return;
          }
          fixtureUrl = `http://127.0.0.1:${(address as AddressInfo).port}/`;
          resolve();
        });
        fixtureServer!.on('error', reject);
      });

      const sessionId = `browser-stream-${Date.now()}`;

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: '1p_browser_navigate',
        args: {
          url: fixtureUrl,
          sessionId,
        },
      });

      await delay(5000);

      await callTool({
        baseUrl,
        agentId: AGENT_ID,
        sessionId,
        toolName: '1p_browser_close_browser',
        args: {},
      });

      const sessionPathCandidates = [
        path.join(userDataRoot, 'agents', AGENT_ID, 'sessions', sessionId),
        path.join(userDataRoot, '.aglit-ai', 'agents', AGENT_ID, 'sessions', sessionId),
        path.join(os.homedir(), '.aglit-ai', 'agents', AGENT_ID, 'sessions', sessionId),
      ];

      const resolveSessionPath = (): string | null => {
        for (const candidate of sessionPathCandidates) {
          if (fs.existsSync(candidate)) {
            return candidate;
          }
        }
        return null;
      };

      await waitForCondition(() => resolveSessionPath() !== null, 30000, 500);
      const sessionPath = resolveSessionPath() ?? sessionPathCandidates[0];
      console.log(`[test] Resolved session path: ${sessionPath}`);

      const recordingsDir = path.join(sessionPath, 'recordings');
      const networkSummaryPath = path.join(
        sessionPath,
        'browser',
        'network-requests',
        'requests-summary.json'
      );

      await waitForCondition(
        () =>
          fs.existsSync(recordingsDir) &&
          fs.readdirSync(recordingsDir).some(entry => entry.endsWith('.mov')),
        45000,
        1000
      );

      await waitForCondition(() => fs.existsSync(networkSummaryPath), 20000, 500);

      const recordingFiles = fs.readdirSync(recordingsDir).filter(file => file.endsWith('.mov'));
      expect(recordingFiles.length).toBeGreaterThan(0);

      const recordingHostPath = path.join(recordingsDir, recordingFiles[0]);
      const recordingStat = fs.statSync(recordingHostPath);
      expect(recordingStat.size).toBeGreaterThan(1024);

      const summary = JSON.parse(fs.readFileSync(networkSummaryPath, 'utf8'));
      expect(Array.isArray(summary)).toBe(true);
      expect(summary.length).toBeGreaterThan(0);
      const sawFixtureRequest = summary.some(
        (entry: any) => typeof entry?.url === 'string' && entry.url.includes('/data.json')
      );
      expect(sawFixtureRequest).toBe(true);

      await waitForCondition(async () => {
        try {
          const response = await fetch(`${baseUrl}/session-live-streams/${AGENT_ID}/${sessionId}`);
          if (!response.ok) {
            console.warn(
              `[stream-state] GET /session-live-streams/${AGENT_ID}/${sessionId} -> ${response.status}`
            );
            return false;
          }
          const body = await response.json();
          const streams = body?.streams ?? {};
          const browserStream = streams?.[`${sessionId}${BROWSER_STREAM_ID_SUFFIX}`];
          if (!browserStream) {
            console.warn('[stream-state] Browser stream missing from snapshot');
            return false;
          }
          const kind = browserStream.media?.kind;
          if (kind !== 'video') {
            console.warn(
              `[stream-state] Awaiting video snapshot. Current kind=${kind}, status=${browserStream.status}`
            );
            return false;
          }
          return true;
        } catch (error) {
          console.warn('[stream-state] Failed to query snapshot:', error);
          return false;
        }
      }, 40000, 1000);

      const streamResponse = await fetch(
        `${baseUrl}/session-live-streams/${AGENT_ID}/${sessionId}`
      );
      expect(streamResponse.ok).toBe(true);
      const streamState = await streamResponse.json();
      const browserStream = streamState.streams?.[`${sessionId}${BROWSER_STREAM_ID_SUFFIX}`];
      expect(browserStream).toBeTruthy();
      expect(browserStream.media.kind).toBe('video');
      expect(typeof browserStream.media.path).toBe('string');
    } finally {
      if (fixtureServer) {
        await new Promise<void>(resolve => fixtureServer!.close(() => resolve()));
      }
      await app.close();
      // fs.rmSync(userDataRoot, { recursive: true, force: true });
    }
  });
});
const ensurePlaywrightBrowsersInstalled = () => {
  try {
    execFileSync('npx', ['playwright', 'install', 'chromium'], {
      stdio: 'ignore',
      env: {
        ...process.env,
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: undefined,
      },
    });
  } catch (error) {
    console.warn('⚠️ [browser-stream-test] Failed to ensure Playwright browsers:', error);
  }
};
