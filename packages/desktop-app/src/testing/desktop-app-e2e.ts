import http from 'http';
import { AddressInfo } from 'net';
import fs from 'fs';
import os from 'os';
import path from 'path';
import fetch from 'node-fetch';
import { execFileSync } from 'child_process';
import {
  ElectronApplication,
  _electron as electron,
} from '@playwright/test';

const resolveRepoRoot = (): string => {
  const visited: string[] = [];
  let current = path.resolve(__dirname);

  while (true) {
    visited.push(current);
    if (
      fs.existsSync(path.join(current, 'package.json')) &&
      fs.existsSync(path.join(current, 'packages', 'desktop-app'))
    ) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  throw new Error(
    `Unable to locate project root. Checked:${visited.map(root => `\n  - ${root}`).join('')}`,
  );
};

export const AGENT_ID = 'software-engineer-agent';

export const delay = (ms: number) =>
  new Promise(resolve => setTimeout(resolve, ms));

export const waitForCondition = async (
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

export interface LaunchResult {
  app: ElectronApplication;
  serverPort: number;
  remoteAccessPort: number;
  userDataRoot: string;
  instanceLabel: string;
}

interface LaunchOptions {
  remoteAccessPort?: number;
  extraEnv?: Record<string, string>;
  skipSetup?: boolean;
  instanceLabel?: string;
}

export const launchDesktopApp = async (options: LaunchOptions = {}): Promise<LaunchResult> => {
  const repoRoot = resolveRepoRoot();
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
        .join('')}`,
    );
  }

  const mainEntry = path.resolve(
    repoRoot,
    'packages',
    'desktop-app',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js',
  );
  if (!fs.existsSync(mainEntry)) {
    throw new Error(
      [
        'Desktop app main bundle not found.',
        'Run `pnpm run build:electron --workspace=@aglit-ai/desktop-app` before executing this test.',
      ].join(' '),
    );
  }

  const configuredPort = 55000 + Math.floor(Math.random() * 2000);
  const configuredRemoteAccessPort =
    options.remoteAccessPort ?? 60000 + Math.floor(Math.random() * 2000);
  const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-e2e-'));
  const instanceLabel =
    options.instanceLabel ?? `playwright-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  let resolvedPort: number | null = null;
  let resolvedRemoteAccessPort: number | null = null;

  const envWithUndefined: Record<string, string | undefined> = {
    ...process.env,
    NODE_ENV: 'test',
    AGLIT_SUPPRESS_STORAGE_LOGS: '1',
    AGLIT_SKIP_DEFAULT_AGENT_VERSIONS: '1',
    AGLIT_USER_DATA_PATH: userDataRoot,
    SERVER_PORT: String(configuredPort),
    REMOTE_ACCESS_PORT: String(configuredRemoteAccessPort),
    APP_DOMAIN: options.extraEnv?.APP_DOMAIN ?? 'localhost',
    PLAYWRIGHT_CONTROLLED: '1',
    AGLIT_INSTANCE_LABEL: instanceLabel,
    ...options.extraEnv,
  };

  if (options.skipSetup !== false && typeof envWithUndefined.AGLIT_SKIP_SETUP === 'undefined') {
    envWithUndefined.AGLIT_SKIP_SETUP = 'true';
  }

  // Filter out undefined values to satisfy Electron's env type requirements
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(envWithUndefined)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }

  const app = await electron.launch({
    executablePath: electronBinary,
    args: [mainEntry],
    env,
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
    const remoteMatch = sanitized.match(/Remote Access Server running on http:\/\/[^:]+:(\d+)/);
    if (remoteMatch) {
      const port = Number(remoteMatch[1]);
      if (Number.isFinite(port)) {
        resolvedRemoteAccessPort = port;
      }
    }
  });
  childProcess.stderr?.on('data', data => {
    const text = data.toString();
    console.error(`[main:error] ${text.trimEnd()}`);
  });

  await waitForCondition(
    () => resolvedPort !== null && resolvedRemoteAccessPort !== null,
    60000,
    200,
  );

  return {
    app,
    serverPort: resolvedPort ?? configuredPort,
    remoteAccessPort: resolvedRemoteAccessPort ?? configuredRemoteAccessPort,
    userDataRoot,
    instanceLabel,
  };
};

export const waitForHealth = async (baseUrl: string) => {
  await waitForCondition(async () => {
    try {
      const response = await fetch(`${baseUrl}/health`);
      return response.ok;
    } catch (error) {
      console.warn(
        `[health-check] ${baseUrl}/health unavailable: ${(error as Error).message ?? error}`,
      );
      return false;
    }
  }, 90000, 500);
};

export const waitForAgentList = async (baseUrl: string, agentId: string) => {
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

export const callTool = async ({
  agentId,
  sessionId,
  toolName,
  args,
  meta,
  context,
  baseUrl,
}: {
  agentId: string;
  sessionId: string;
  toolName: string;
  args?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  context?: Record<string, unknown>;
  baseUrl?: string;
}) => {
  const serverUrl =
    baseUrl ??
    (process.env.SERVER_PORT
      ? `http://127.0.0.1:${process.env.SERVER_PORT}`
      : 'http://127.0.0.1:49217');
  const response = await fetch(`${serverUrl}/agents/${encodeURIComponent(agentId)}/tools/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${toolName}-${Date.now()}`,
      params: {
        name: toolName,
        arguments: {
          x_aglit_tool_reason: `E2E Test: ${toolName}`,
          ...(args ?? {}),
        },
        ...(context ? { context } : {}),
      },
      _meta: {
        sessionId,
        conversationSessionId: sessionId,
        stream: false,
        ...(meta ?? {}),
      },
    }),
  });
  const payload = (await response.json()) as any;
  if (payload?.error) {
    throw new Error(`Tool execution failed: ${JSON.stringify(payload.error)}`);
  }
  const result = payload?.result as Record<string, unknown> | undefined;
  if (result?.isError) {
    const content = result?.content as Array<{ text?: string }> | undefined;
    throw new Error(
      `Tool reported error: ${
        content?.[0]?.text ?? JSON.stringify(result)
      }`,
    );
  }
  return payload;
};

export const ensurePlaywrightBrowsersInstalled = () => {
  try {
    execFileSync('npx', ['playwright', 'install', 'chromium'], {
      stdio: 'ignore',
      env: {
        ...process.env,
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: undefined,
      },
    });
  } catch (error) {
    console.warn('⚠️ [e2e-utils] Failed to ensure Playwright browsers:', error);
  }
};

const sessionPathCandidates = (
  userDataRoot: string,
  agentId: string,
  sessionId: string,
) => [
  path.join(userDataRoot, 'agents', agentId, 'sessions', sessionId),
  path.join(userDataRoot, '.aglit-ai', 'agents', agentId, 'sessions', sessionId),
  path.join(os.homedir(), '.aglit-ai', 'agents', agentId, 'sessions', sessionId),
];

export const resolveSessionPath = (
  userDataRoot: string,
  agentId: string,
  sessionId: string,
): string | null => {
  for (const candidate of sessionPathCandidates(userDataRoot, agentId, sessionId)) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
};

export const waitForSessionPath = async (
  userDataRoot: string,
  agentId: string,
  sessionId: string,
  timeoutMs = 30000,
) => {
  await waitForCondition(() => resolveSessionPath(userDataRoot, agentId, sessionId) !== null, timeoutMs, 500);
  const resolved = resolveSessionPath(userDataRoot, agentId, sessionId);
  if (!resolved) {
    throw new Error(`Failed to resolve session path for ${sessionId}`);
  }
  return resolved;
};

export const createFixtureServer = async (
  handler: http.RequestListener,
): Promise<{ server: http.Server; url: string }> => {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Fixture server failed to bind to an address'));
        return;
      }
      resolve();
    });
    server.on('error', reject);
  });
  const address = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${address.port}/` };
};
