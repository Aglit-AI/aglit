/**
 * Electron automation E2E tests for p1_browser runtime=electron-automation.
 *
 * Validates two targets with the same browser tools:
 * 1) Aglit app
 * 2) Meridian app
 *
 * Prerequisites:
 * - Desktop dev server running.
 * - Set RUN_ELECTRON_AUTOMATION_E2E=1 (or true) to enable.
 * - If an app does not auto-write electron-automation config into this desktop app's userData,
 *   provide launch executable env so the test can start it with shared userData:
 *   - ELECTRON_AUTOMATION_E2E_AGLIT_EXECUTABLE=/abs/path/to/aglit-executable
 *   - ELECTRON_AUTOMATION_E2E_MERIDIAN_EXECUTABLE=/abs/path/to/meridian-executable
 */

import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import * as http from 'node:http';
import * as net from 'node:net';
import { TestHarness } from '@aglit-ai/testing';

import { PathManager } from '../../../../../utils/path-manager';

const RUN_E2E =
  process.env.RUN_ELECTRON_AUTOMATION_E2E === '1' ||
  process.env.RUN_ELECTRON_AUTOMATION_E2E === 'true';
const describeElectronAutomation = RUN_E2E ? describe : describe.skip;

const DEFAULT_AGLIT_BUNDLE_ID =
  process.env.ELECTRON_AUTOMATION_E2E_AGLIT_APP_ID || 'ai.aglit-dev.desktop';
const DEFAULT_MERIDIAN_BUNDLE_ID =
  process.env.ELECTRON_AUTOMATION_E2E_MERIDIAN_APP_ID || 'com.meridian.desktop';

const AGLIT_AUTOMATION_APP_ID = process.env.ELECTRON_AUTOMATION_E2E_AGLIT_AUTOMATION_ID || 'aglit';
const MERIDIAN_AUTOMATION_APP_ID =
  process.env.ELECTRON_AUTOMATION_E2E_MERIDIAN_AUTOMATION_ID || 'meridian';

const resolveExecutableCandidate = (
  envOverride: string,
  candidates: string[]
): string | undefined => {
  const normalizedOverride = envOverride.trim();
  if (normalizedOverride.length > 0) {
    return normalizedOverride;
  }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
};

const workspaceRoot = PathManager.findWorkspaceRoot?.() || process.cwd();

const AGLIT_EXECUTABLE = resolveExecutableCandidate(
  process.env.ELECTRON_AUTOMATION_E2E_AGLIT_EXECUTABLE || '',
  [
    path.join(
      workspaceRoot,
      'packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app/Contents/MacOS/Electron'
    ),
  ]
);
const MERIDIAN_EXECUTABLE = resolveExecutableCandidate(
  process.env.ELECTRON_AUTOMATION_E2E_MERIDIAN_EXECUTABLE || '',
  ['/Applications/Meridian.app/Contents/MacOS/Meridian']
);
const AGLIT_MAIN_SCRIPT = path.join(
  workspaceRoot,
  'packages/desktop-app/dist-dev-electron/desktop-app/electron/main.js'
);

const WAIT_FOR_CONFIG_MS = Number(process.env.ELECTRON_AUTOMATION_E2E_WAIT_MS || 30000);
const POLL_INTERVAL_MS = 500;

type TargetSpec = {
  label: 'aglit' | 'meridian';
  bundleId: string;
  automationAppId: string;
  executable?: string;
  executableArgs?: string[];
};

const ALL_TARGETS: TargetSpec[] = [
  {
    label: 'aglit',
    bundleId: DEFAULT_AGLIT_BUNDLE_ID,
    automationAppId: AGLIT_AUTOMATION_APP_ID,
    executable: AGLIT_EXECUTABLE || undefined,
    executableArgs:
      AGLIT_EXECUTABLE &&
      AGLIT_EXECUTABLE.endsWith('/Contents/MacOS/Electron') &&
      fs.existsSync(AGLIT_MAIN_SCRIPT)
        ? [AGLIT_MAIN_SCRIPT]
        : undefined,
  },
  {
    label: 'meridian',
    bundleId: DEFAULT_MERIDIAN_BUNDLE_ID,
    automationAppId: MERIDIAN_AUTOMATION_APP_ID,
    executable: MERIDIAN_EXECUTABLE || undefined,
  },
];

const targetFilterSet = new Set(
  (process.env.ELECTRON_AUTOMATION_E2E_TARGETS || '')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
);
const TARGETS: TargetSpec[] =
  targetFilterSet.size > 0
    ? ALL_TARGETS.filter(target => targetFilterSet.has(target.label))
    : ALL_TARGETS;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type ElectronAutomationConfig = {
  port: number;
  host: string;
  token?: string;
  pid?: number;
};

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const fetchJson = async (url: string): Promise<any> => {
  return await new Promise((resolve, reject) => {
    const request = http.get(url, response => {
      const statusCode = response.statusCode || 0;
      if (statusCode >= 400) {
        response.resume();
        reject(new Error(`HTTP ${statusCode}`));
        return;
      }

      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        try {
          const body = Buffer.concat(chunks).toString('utf-8');
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });

    request.on('error', reject);
  });
};

const readElectronAutomationConfig = (configPath: string): ElectronAutomationConfig | null => {
  try {
    if (!fs.existsSync(configPath)) {
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw);
    const port = Number(parsed?.port);
    if (!Number.isFinite(port) || port <= 0) {
      return null;
    }
    const host =
      typeof parsed?.host === 'string' && parsed.host.length > 0 ? parsed.host : '127.0.0.1';
    const token =
      typeof parsed?.token === 'string' && parsed.token.trim().length > 0
        ? parsed.token.trim()
        : undefined;
    const pidValue = Number(parsed?.pid);
    const pid = Number.isFinite(pidValue) ? pidValue : undefined;
    return { port, host, token, pid };
  } catch {
    return null;
  }
};

const reserveDebuggingPort = async (): Promise<number> => {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(error => {
        if (error) {
          reject(error);
          return;
        }
        if (!Number.isFinite(port) || port <= 0) {
          reject(new Error('Failed to reserve a valid debugging port'));
          return;
        }
        resolve(port);
      });
    });
  });
};

const writeElectronAutomationConfig = (
  appId: string,
  payload: {
    port: number;
    host: string;
    pid?: number;
    token?: string;
  }
): string => {
  const configPath = PathManager.getElectronAutomationConfigPath(appId);
  const config = {
    port: payload.port,
    host: payload.host,
    updatedAt: new Date().toISOString(),
    ...(typeof payload.pid === 'number' && payload.pid > 0 ? { pid: payload.pid } : {}),
    ...(payload.token ? { token: payload.token } : {}),
    appId,
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
  return configPath;
};

async function waitForElectronAutomationConfig(appId: string, timeoutMs: number): Promise<string> {
  const configPath = PathManager.getElectronAutomationConfigPath(appId);
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (fs.existsSync(configPath)) {
      return configPath;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Timed out waiting for electron automation config at ${configPath}. ` +
      `Launch the app with AGLIT_ELECTRON_AUTOMATION=1 and AGLIT_ELECTRON_AUTOMATION_ID=${appId}.`
  );
}

async function waitForElectronAutomationEndpoint(
  configPath: string,
  timeoutMs: number
): Promise<ElectronAutomationConfig> {
  const startedAt = Date.now();
  let lastError: string | undefined;

  while (Date.now() - startedAt < timeoutMs) {
    const config = readElectronAutomationConfig(configPath);
    if (!config) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    if (typeof config.pid === 'number' && config.pid > 0 && !isPidAlive(config.pid)) {
      lastError = `configured pid ${config.pid} is not alive`;
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    const versionUrl = new URL(`http://${config.host}:${config.port}/json/version`);
    if (config.token) {
      versionUrl.searchParams.set('token', config.token);
    }

    try {
      const response = await fetchJson(versionUrl.toString());
      if (response?.webSocketDebuggerUrl) {
        return config;
      }
      lastError = `endpoint missing webSocketDebuggerUrl at ${versionUrl.toString()}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = `endpoint not ready at ${versionUrl.toString()}: ${message}`;
    }

    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for electron automation endpoint readiness for config ${configPath}. ` +
      `Last error: ${lastError || 'unknown'}`
  );
}

function launchAppExecutable(executable: string, appId: string, args: string[] = []): number {
  if (!fs.existsSync(executable)) {
    throw new Error(`Executable not found: ${executable}`);
  }

  const child = spawn(executable, args, {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      AGLIT_ELECTRON_AUTOMATION: '1',
      AGLIT_ELECTRON_AUTOMATION_ID: appId,
      AGLIT_SELF_AUTOMATION: '1',
      AGLIT_SELF_AUTOMATION_ID: appId,
      AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
    },
  });
  child.unref();
  if (!child.pid || child.pid <= 0) {
    throw new Error(`Failed to launch executable: ${executable}`);
  }
  return child.pid;
}

async function quitAppByBundleId(bundleId: string): Promise<void> {
  await new Promise<void>(resolve => {
    const child = spawn('osascript', ['-e', `tell application id "${bundleId}" to quit`], {
      stdio: 'ignore',
    });
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });
}

async function killAppByExecutablePath(executablePath: string): Promise<void> {
  await new Promise<void>(resolve => {
    const child = spawn('pkill', ['-f', executablePath], { stdio: 'ignore' });
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });
}

async function openTargetApp(
  harness: TestHarness,
  agentId: string,
  target: TargetSpec,
  sessionId: string
): Promise<{ configPath: string; launchedPid?: number }> {
  const configPath = PathManager.getElectronAutomationConfigPath(target.automationAppId);
  try {
    fs.rmSync(configPath, { force: true });
  } catch {
    // Best effort stale-config cleanup
  }

  if (target.executable) {
    if (target.label !== 'aglit') {
      await quitAppByBundleId(target.bundleId);
      await killAppByExecutablePath(target.executable);
      await sleep(1200);
    }

    const host = '127.0.0.1';
    let launchArgs = target.executableArgs || [];
    let resolvedConfigPath: string;

    if (target.label === 'meridian') {
      const debuggingPort = await reserveDebuggingPort();
      launchArgs = [
        ...launchArgs,
        `--remote-debugging-port=${debuggingPort}`,
        `--remote-debugging-address=${host}`,
      ];
      const launchedPid = launchAppExecutable(
        target.executable,
        target.automationAppId,
        launchArgs
      );
      resolvedConfigPath = writeElectronAutomationConfig(target.automationAppId, {
        port: debuggingPort,
        host,
        pid: launchedPid,
      });
      await waitForElectronAutomationEndpoint(resolvedConfigPath, WAIT_FOR_CONFIG_MS);
      return { configPath: resolvedConfigPath, launchedPid };
    }

    const launchedPid = launchAppExecutable(target.executable, target.automationAppId, launchArgs);
    resolvedConfigPath = await waitForElectronAutomationConfig(
      target.automationAppId,
      WAIT_FOR_CONFIG_MS
    );
    await waitForElectronAutomationEndpoint(resolvedConfigPath, WAIT_FOR_CONFIG_MS);
    return { configPath: resolvedConfigPath, launchedPid };
  }

  const openResult = await harness.executeTool(
    'p1_desktop',
    {
      action: 'open',
      appId: target.bundleId,
      waitForLaunch: true,
      activateApp: false,
    },
    agentId,
    {
      sessionId,
      timeout: 60000,
      reason: `Open ${target.label} app for electron-automation E2E`,
    }
  );

  const openTimedOutInBackground =
    !openResult.success &&
    /did not finish within 10s and is still running in the background/i.test(
      `${openResult.error || openResult.response || ''}`
    );

  if (!openResult.success && !openTimedOutInBackground) {
    throw new Error(
      `Failed to open ${target.label} (${target.bundleId}): ${openResult.error || openResult.response}`
    );
  }

  const resolvedConfigPath = await waitForElectronAutomationConfig(
    target.automationAppId,
    WAIT_FOR_CONFIG_MS
  );
  await waitForElectronAutomationEndpoint(resolvedConfigPath, WAIT_FOR_CONFIG_MS);
  return { configPath: resolvedConfigPath };
}

async function runElectronAutomationSmoke(
  harness: TestHarness,
  agentId: string,
  target: TargetSpec,
  sessionId: string
): Promise<void> {
  const windowId = `electron-automation:${target.automationAppId}`;
  const isBackgroundPendingError = (value: string | undefined): boolean =>
    /did not finish within 10s and is still running in the background/i.test(value || '');
  const extractExecutionId = (value: string | undefined): string | undefined => {
    for (const line of (value || '').split(/\r?\n/)) {
      const match = line.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
      if (match?.[1]) {
        return match[1];
      }
    }
    return undefined;
  };
  const extractResultFilePath = (value: string | undefined): string | undefined => {
    for (const line of (value || '').split(/\r?\n/)) {
      if (/Result file:/i.test(line)) {
        return line.replace(/^.*Result file:\s*/i, '').trim();
      }
    }
    return undefined;
  };
  const toText = (toolResponse: any): string => {
    const content = toolResponse?.content;
    if (Array.isArray(content)) {
      return content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n');
    }
    if (typeof toolResponse?.text === 'string') {
      return toolResponse.text;
    }
    if (typeof content === 'string') {
      return content;
    }
    return '';
  };
  const waitForDeferredResultFile = async (
    resultFilePath: string,
    timeoutMs: number
  ): Promise<{ success: boolean; response: string; error?: string; rawResult?: any } | null> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fs.existsSync(resultFilePath)) {
        try {
          const raw = fs.readFileSync(resultFilePath, 'utf-8');
          const record = JSON.parse(raw);
          const toolResponse = record?.response;
          if (toolResponse) {
            const text = toText(toolResponse);
            const isError = toolResponse?.isError === true || record?.isError === true;
            return {
              success: !isError,
              response: text,
              error: isError ? text : undefined,
              rawResult: toolResponse,
            };
          }
        } catch {
          // Keep polling until timeout
        }
      }
      await sleep(500);
    }
    return null;
  };

  const waitForListedWindow = async (targetWindowId: string): Promise<boolean> => {
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      const listResult = await harness.executeTool('p1_browser', { action: 'list' }, agentId, {
        sessionId,
        timeout: 30000,
        reason: 'Check browser sessions after background attach',
      });
      if (listResult.success) {
        const browsers = listResult.rawResult?._meta?.browsers ?? listResult.rawResult?.browsers;
        if (
          Array.isArray(browsers) &&
          browsers.some((browser: any) => browser?.windowId === targetWindowId)
        ) {
          return true;
        }
      }
      await sleep(1500);
    }
    return false;
  };

  const attachArgs = {
    action: 'navigate' as const,
    runtime: 'electron-automation' as const,
    windowId,
    electronAutomationAppId: target.automationAppId,
  };
  const attachOptions = {
    sessionId,
    timeout: 120000,
    reason: `Attach ${target.label} via electron-automation`,
  };

  const resolveDeferredAttach = async (result: any): Promise<any> => {
    if (result.success) {
      return result;
    }

    const message = `${result.error || result.response || ''}`;
    const deferred = isBackgroundPendingError(message) || Boolean(extractExecutionId(message));
    if (!deferred) {
      return result;
    }

    const attachExecutionId = extractExecutionId(message);
    const attachResultFilePath = extractResultFilePath(message);

    if (attachExecutionId) {
      await harness.executeTool(
        'p1_system',
        {
          action: 'wait',
          seconds: 180,
          tool_execution_id: attachExecutionId,
          poll_interval_ms: 1000,
        } as any,
        agentId,
        {
          sessionId,
          timeout: 300000,
          reason: `Wait for deferred ${target.label} attach execution ${attachExecutionId}`,
        }
      );
    }

    if (attachResultFilePath) {
      const deferredResult = await waitForDeferredResultFile(attachResultFilePath, 240000);
      if (deferredResult) {
        return {
          ...result,
          ...deferredResult,
          success: deferredResult.success,
        };
      }
    }

    const appeared = await waitForListedWindow(windowId);
    if (appeared) {
      return {
        ...result,
        success: true,
      };
    }

    return result;
  };

  let attachResult = await harness.executeTool('p1_browser', attachArgs, agentId, attachOptions);
  attachResult = await resolveDeferredAttach(attachResult);
  if (!attachResult.success) {
    await sleep(3000);
    attachResult = await harness.executeTool('p1_browser', attachArgs, agentId, attachOptions);
    attachResult = await resolveDeferredAttach(attachResult);
  }

  if (!attachResult.success) {
    throw new Error(
      `Failed to attach ${target.label} (${windowId}): ${attachResult.error || attachResult.response}`
    );
  }

  const attachedWindowId = harness.extractWindowId(attachResult);
  expect(typeof attachedWindowId).toBe('string');
  expect((attachedWindowId || '').length).toBeGreaterThan(0);
  const activeWindowId = attachedWindowId || windowId;

  const viewResult = await harness.executeTool(
    'p1_browser',
    { action: 'view', windowId: activeWindowId },
    agentId,
    {
      sessionId,
      timeout: 60000,
      reason: `Capture ${target.label} view via browser tool`,
    }
  );
  expect(viewResult.success).toBe(true);

  const jsResult = await harness.executeTool(
    'p1_browser',
    {
      action: 'execute_javascript',
      windowId: activeWindowId,
      code: '(() => ({ title: document.title || "", href: location.href || "" }))()',
    },
    agentId,
    {
      sessionId,
      timeout: 60000,
      reason: `Execute JS in ${target.label} via browser tool`,
    }
  );
  expect(jsResult.success).toBe(true);
}

async function createElectronAutomationTestAgent(harness: TestHarness): Promise<string> {
  const requestedAgentId = `electron-automation-e2e-agent-${Date.now()}`;
  const toolIds = ['p1_browser', 'p1_desktop'] as const;
  const toolIdToAgentSpecificToolContext: Record<string, { requires_approval: boolean }> = {};
  for (const toolId of toolIds) {
    toolIdToAgentSpecificToolContext[toolId] = { requires_approval: false };
  }

  const createAgent = await harness.executeTool(
    'p1_agent',
    {
      action: 'create',
      id: requestedAgentId,
      name: 'Electron Automation E2E Agent',
      shortDescription: 'Dedicated no-approval agent for electron automation browser E2E tests',
      providerSettings: { chatProvider: 'claude' },
      toolIds: [...toolIds],
      toolIdToAgentSpecificToolContext,
      systemPrompt: 'You are a test agent.',
      hidden: true,
    } as any,
    'root-agent',
    {
      timeout: 120000,
      reason: 'Create dedicated no-approval agent for electron automation E2E',
    }
  );
  if (!createAgent.success) {
    throw new Error(`Failed to create E2E agent: ${createAgent.error || createAgent.response}`);
  }

  const createdAgentId =
    createAgent.rawResult?._meta?.agentId ??
    createAgent.rawResult?.agentId ??
    createAgent.rawResult?._meta?.result?.agentId ??
    requestedAgentId;

  const verifyAgent = await harness.executeTool(
    'p1_agent',
    { action: 'get', agentId: createdAgentId } as any,
    'root-agent',
    {
      timeout: 30000,
      reason: 'Verify dedicated electron automation E2E agent exists',
    }
  );
  if (!verifyAgent.success) {
    throw new Error(`Created agent but could not verify it: ${createdAgentId}`);
  }

  return createdAgentId;
}

describeElectronAutomation('Browser Tool electron-automation E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId = 'root-agent';
  let createdAgentId: string | null = null;
  const sessionId = `electron-automation-e2e-${Date.now()}`;
  const launchedPids: number[] = [];

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      // IPC health checks can be stale across desktop restarts; retry over HTTP before failing.
      process.env.AGLIT_E2E_IPC_HEALTH = 'false';
      serverAvailable = await harness.ensureServerAvailable({ attempts: 2, timeoutMs: 10000 });
    }
    if (!serverAvailable) {
      throw new Error('Desktop server is not available. Start it with `pnpm run dev`.');
    }

    try {
      createdAgentId = await createElectronAutomationTestAgent(harness);
      agentId = createdAgentId;
    } catch (error) {
      createdAgentId = null;
      agentId = 'root-agent';
      console.warn(
        `[electron-automation-e2e] Falling back to root-agent because dedicated agent setup failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }, 240000);

  afterAll(async () => {
    for (const pid of launchedPids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Best effort
      }
    }

    if (createdAgentId) {
      await harness.executeTool(
        'p1_agent',
        { action: 'delete', agentId: createdAgentId } as any,
        'root-agent',
        {
          timeout: 30000,
          reason: 'Delete dedicated electron automation E2E agent',
        }
      );
    }

    if (serverAvailable) {
      await harness.cleanup();
    }
  }, 60000);

  it('opens and controls both aglit and meridian via runtime=electron-automation', async () => {
    for (const target of TARGETS) {
      const { launchedPid } = await openTargetApp(harness, agentId, target, sessionId);
      if (launchedPid) {
        launchedPids.push(launchedPid);
      }
      await runElectronAutomationSmoke(harness, agentId, target, sessionId);
    }
  }, 240000);
});
