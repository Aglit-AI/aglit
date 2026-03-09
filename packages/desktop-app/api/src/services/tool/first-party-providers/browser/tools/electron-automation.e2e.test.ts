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
import { spawn, spawnSync } from 'node:child_process';
import * as path from 'node:path';
import * as http from 'node:http';
import * as net from 'node:net';
import { TestHarness } from '@aglit-ai/testing';

import { PathManager } from '../../../../../utils/path-manager';

const RUN_E2E =
  process.env.RUN_ELECTRON_AUTOMATION_E2E === '1' ||
  process.env.RUN_ELECTRON_AUTOMATION_E2E === 'true';
const describeElectronAutomation = RUN_E2E ? describe : describe.skip;
const E2E_CHAT_PROVIDER = process.env.ELECTRON_AUTOMATION_E2E_CHAT_PROVIDER || 'claude';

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
const meridianRepoRoot = process.env.ELECTRON_AUTOMATION_E2E_MERIDIAN_REPO?.trim()
  ? path.resolve(process.env.ELECTRON_AUTOMATION_E2E_MERIDIAN_REPO.trim())
  : path.resolve(workspaceRoot, '..', 'meridian-ai-aglit');
const meridianPackagePath = path.join(meridianRepoRoot, 'packages', 'meridian-aglit');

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
const MERIDIAN_FIXED_DEBUG_PORT = Number(
  process.env.ELECTRON_AUTOMATION_E2E_MERIDIAN_PORT || 59218
);
const ALLOW_APP_FOREGROUND_FOCUS =
  process.env.ELECTRON_AUTOMATION_E2E_ALLOW_FOREGROUND_FOCUS === '1' ||
  process.env.ELECTRON_AUTOMATION_E2E_ALLOW_FOREGROUND_FOCUS === 'true';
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

async function activateAppByBundleId(bundleId: string): Promise<void> {
  await new Promise<void>(resolve => {
    const child = spawn('osascript', ['-e', `tell application id "${bundleId}" to activate`], {
      stdio: 'ignore',
    });
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });
}

function terminateProcessByExecutable(executablePath: string): void {
  try {
    spawnSync('pkill', ['-f', executablePath], {
      stdio: 'ignore',
    });
  } catch {
    // Best effort process cleanup.
  }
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

function findRunningDebugPortForExecutable(
  executablePath: string
): { pid: number; port: number } | null {
  try {
    const result = spawnSync('ps', ['-ax', '-o', 'pid=,command='], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status !== 0 || !result.stdout) {
      return null;
    }

    const lines = result.stdout.split(/\r?\n/).map(line => line.trim());
    for (const line of lines) {
      if (!line || !line.includes(executablePath)) {
        continue;
      }
      const pidMatch = line.match(/^(\d+)\s+/);
      const portMatch = line.match(/--remote-debugging-port=(\d+)/);
      if (!pidMatch?.[1] || !portMatch?.[1]) {
        continue;
      }
      const pid = Number(pidMatch[1]);
      const port = Number(portMatch[1]);
      if (Number.isFinite(pid) && pid > 0 && Number.isFinite(port) && port > 0) {
        return { pid, port };
      }
    }
  } catch {
    // Ignore process scan errors.
  }
  return null;
}

async function runCommandForE2E(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs?: number } = { cwd: process.cwd() }
): Promise<{ code: number; stdout: string; stderr: string }> {
  const timeoutMs = options.timeoutMs ?? 120000;
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Best effort
      }
    }, timeoutMs);

    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
    child.on('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timeout);
      if (timedOut) {
        reject(new Error(`${command} ${args.join(' ')} timed out after ${timeoutMs}ms`));
        return;
      }
      resolve({
        code: typeof code === 'number' ? code : 1,
        stdout: Buffer.concat(stdout).toString('utf-8'),
        stderr: Buffer.concat(stderr).toString('utf-8'),
      });
    });
  });
}

async function openTargetApp(
  harness: TestHarness,
  agentId: string,
  target: TargetSpec,
  sessionId: string
): Promise<{ configPath: string; launchedPid?: number }> {
  const configPath = PathManager.getElectronAutomationConfigPath(target.automationAppId);
  if (target.label !== 'meridian') {
    try {
      fs.rmSync(configPath, { force: true });
    } catch {
      // Best effort stale-config cleanup
    }
  }

  if (target.executable) {
    const host = '127.0.0.1';
    const launchArgs = target.executableArgs || [];
    let resolvedConfigPath: string;

    if (target.label === 'meridian') {
      if (fs.existsSync(configPath)) {
        try {
          await waitForElectronAutomationEndpoint(configPath, 5000);
          if (ALLOW_APP_FOREGROUND_FOCUS) {
            await activateAppByBundleId(target.bundleId);
          }
          return { configPath };
        } catch {
          // Existing config is stale/unreachable; continue and relaunch.
        }
      }

      const runningDebug = findRunningDebugPortForExecutable(target.executable);
      if (runningDebug) {
        resolvedConfigPath = writeElectronAutomationConfig(target.automationAppId, {
          port: runningDebug.port,
          host,
          pid: runningDebug.pid,
        });
        try {
          await waitForElectronAutomationEndpoint(resolvedConfigPath, 5000);
          if (ALLOW_APP_FOREGROUND_FOCUS) {
            await activateAppByBundleId(target.bundleId);
          }
          return { configPath: resolvedConfigPath };
        } catch {
          // Running process did not expose a reachable endpoint; continue and relaunch.
        }
      }

      try {
        fs.rmSync(configPath, { force: true });
      } catch {
        // Best effort stale-config cleanup
      }

      const launchWithDebugPort = async (
        preferredPort?: number
      ): Promise<{ configPath: string; launchedPid: number; debuggingPort: number }> => {
        const debuggingPort =
          typeof preferredPort === 'number' && Number.isFinite(preferredPort) && preferredPort > 0
            ? preferredPort
            : await reserveDebuggingPort();
        const debugArgs = [
          ...launchArgs,
          `--remote-debugging-port=${debuggingPort}`,
          `--remote-debugging-address=${host}`,
        ];
        const launchedPid = launchAppExecutable(
          target.executable!,
          target.automationAppId,
          debugArgs
        );
        const nextConfigPath = writeElectronAutomationConfig(target.automationAppId, {
          port: debuggingPort,
          host,
          pid: launchedPid,
        });
        return { configPath: nextConfigPath, launchedPid, debuggingPort };
      };

      // Meridian is single-instance. Ensure stale non-debug instances are terminated
      // before attempting explicit debug-port launch.
      await quitAppByBundleId(target.bundleId);
      terminateProcessByExecutable(target.executable);
      await sleep(1000);

      let launched = await launchWithDebugPort(MERIDIAN_FIXED_DEBUG_PORT);
      try {
        await waitForElectronAutomationEndpoint(launched.configPath, WAIT_FOR_CONFIG_MS);
      } catch {
        await quitAppByBundleId(target.bundleId);
        terminateProcessByExecutable(target.executable);
        await sleep(1000);
        launched = await launchWithDebugPort();
        await waitForElectronAutomationEndpoint(launched.configPath, WAIT_FOR_CONFIG_MS);
      }

      if (ALLOW_APP_FOREGROUND_FOCUS) {
        await activateAppByBundleId(target.bundleId);
      }
      return { configPath: launched.configPath, launchedPid: launched.launchedPid };
    }

    const launchedPid = launchAppExecutable(target.executable!, target.automationAppId, launchArgs);
    resolvedConfigPath = await waitForElectronAutomationConfig(
      target.automationAppId,
      WAIT_FOR_CONFIG_MS
    );
    await waitForElectronAutomationEndpoint(resolvedConfigPath, WAIT_FOR_CONFIG_MS);
    if (ALLOW_APP_FOREGROUND_FOCUS) {
      await activateAppByBundleId(target.bundleId);
    }
    return { configPath: resolvedConfigPath, launchedPid };
  }

  const openResult = await harness.executeTool(
    'p1_desktop',
    {
      action: 'open',
      appId: target.bundleId,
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
  await activateAppByBundleId(target.bundleId);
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
  const extractStructuredResult = (result: { response?: string; rawResult?: any }): any | null => {
    if (result.rawResult?._meta?.structuredResponse) {
      return result.rawResult._meta.structuredResponse;
    }
    if (result.rawResult?._meta?.result) {
      return result.rawResult._meta.result;
    }
    if (result.rawResult?.result) {
      return result.rawResult.result;
    }
    try {
      return JSON.parse(result.response || '');
    } catch {
      return null;
    }
  };
  const extractPageText = (result: { response?: string; rawResult?: any }): string => {
    const structured = extractStructuredResult(result);
    if (typeof structured === 'string') {
      return structured;
    }
    if (typeof structured?.text === 'string') {
      return structured.text;
    }
    if (typeof structured?.value === 'string') {
      return structured.value;
    }
    if (typeof result.rawResult?.text === 'string') {
      return result.rawResult.text;
    }
    if (typeof result.rawResult?.output === 'string') {
      return result.rawResult.output;
    }
    if (typeof result.response === 'string') {
      return result.response;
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
    const evidenceTimeoutMs = Number(
      process.env.ELECTRON_AUTOMATION_E2E_TASK_EVIDENCE_TIMEOUT_MS || 180000
    );
    const deadline = Date.now() + evidenceTimeoutMs;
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
    action: 'attach_debugger' as const,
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
  const activeWindowId = attachedWindowId || windowId;
  if (attachedWindowId && attachedWindowId !== windowId) {
    // Keep a stable target windowId for electron-automation to avoid stale/session-crossed IDs.
    // Some deferred attach paths can surface a prior non-electron windowId in textual responses.
  }
  let viewResult = await harness.executeTool(
    'p1_browser',
    { action: 'view', windowId: activeWindowId },
    agentId,
    {
      sessionId,
      timeout: 30000,
      reason: `Capture ${target.label} view via browser tool`,
    }
  );
  if (!viewResult.success && attachedWindowId && attachedWindowId !== activeWindowId) {
    viewResult = await harness.executeTool(
      'p1_browser',
      { action: 'view', windowId: attachedWindowId },
      agentId,
      {
        sessionId,
        timeout: 30000,
        reason: `Retry ${target.label} view via attached window id`,
      }
    );
  }
  if (!viewResult.success) {
    console.warn(
      `[electron-automation-e2e] view failed for ${target.label} (${activeWindowId}): ${viewResult.error || viewResult.response}`
    );
  }

  const pageStateCode = '(() => ({ title: document.title || "", href: location.href || "" }))()';
  const runPageStateProbe = async (windowRef: string, reason: string) =>
    harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        windowId: windowRef,
        code: pageStateCode,
      },
      agentId,
      {
        sessionId,
        timeout: 30000,
        reason,
      }
    );

  let jsResult = await runPageStateProbe(
    activeWindowId,
    `Execute JS in ${target.label} via browser tool`
  );
  if (!jsResult.success && attachedWindowId && attachedWindowId !== activeWindowId) {
    jsResult = await runPageStateProbe(
      attachedWindowId,
      `Retry JS in ${target.label} via attached window id`
    );
  }
  if (!jsResult.success) {
    const reattachResult = await harness.executeTool(
      'p1_browser',
      attachArgs,
      agentId,
      attachOptions
    );
    if (reattachResult.success) {
      jsResult = await runPageStateProbe(
        activeWindowId,
        `Execute JS in ${target.label} after reattach`
      );
    }
  }
  if (!jsResult.success) {
    console.warn(
      `[electron-automation-e2e] execute_javascript failed for ${target.label} (${activeWindowId}): ${jsResult.error || jsResult.response}`
    );
  }
  const jsPayload = jsResult.success ? extractStructuredResult(jsResult) : null;
  const pageState = jsPayload?.result ??
    jsPayload?.value ??
    jsPayload?.data ??
    jsPayload ?? { title: '', href: '' };
  const currentHref = String(pageState?.href || '');
  const currentTitle = String(pageState?.title || '');
  if (target.label === 'meridian') {
    const looksLikeAnalytics =
      /analytics\.google\.com/i.test(currentHref) || /analytics\s*\|\s*home/i.test(currentTitle);
    if (looksLikeAnalytics) {
      throw new Error(
        `Meridian attach landed on non-Meridian context: href="${currentHref}" title="${currentTitle}".`
      );
    }
  }

  if (target.label === 'meridian') {
    const findMeridianSmokeTaskId = async (): Promise<string> => {
      const listTasksResult = await harness.executeTool(
        'p1_task',
        { action: 'list' } as any,
        'root-agent',
        {
          sessionId: null,
          timeout: 60000,
          reason: 'List tasks to find Meridian smoke test task',
        }
      );
      expect(listTasksResult.success).toBe(true);
      const taskListPayload = extractStructuredResult(listTasksResult);
      const tasks = Array.isArray(taskListPayload?.tasks) ? taskListPayload.tasks : [];
      const candidates = tasks.filter((task: any) => {
        const id = String(task?.id || '').toLowerCase();
        const originalId = String(task?.originalId || task?.sourceTaskId || '').toLowerCase();
        const managedOriginalId = String(task?.managedSource?.originalId || '').toLowerCase();
        const name = String(task?.name || '').toLowerCase();
        return (
          id.includes('meridian-smoke-test-on-demand') ||
          originalId.includes('meridian-smoke-test-on-demand') ||
          managedOriginalId.includes('meridian-smoke-test-on-demand') ||
          name.includes('meridian smoke test')
        );
      });
      if (candidates.length === 0) {
        return '';
      }

      const scoreTask = (task: any): number => {
        const id = String(task?.id || '').toLowerCase();
        const message = String(
          task?.sequence?.tool?.config?.arguments?.message || ''
        ).toLowerCase();
        let score = 0;
        if (id.startsWith('import')) score += 5;
        if (message.includes('p1_browser') && message.includes('electron-automation')) score += 100;
        if (message.includes('execution requirements (strict)')) score += 400;
        if (message.includes('do not use p1_browser open_tab')) score += 300;
        if (message.includes('do not use custom_meridian_app')) score += 200;
        if (
          message.includes('use custom_meridian_app for these actions') ||
          message.includes('custom_meridian_app open')
        ) {
          score -= 500;
        }
        const updatedAt = Date.parse(String(task?.updatedAt || task?.createdAt || ''));
        if (Number.isFinite(updatedAt)) score += Math.floor(updatedAt / 1000);
        return score;
      };

      const matchingMeridianTask = candidates.sort(
        (a: any, b: any) => scoreTask(b) - scoreTask(a)
      )[0];
      return matchingMeridianTask?.id ? String(matchingMeridianTask.id) : '';
    };

    let meridianTaskId = await findMeridianSmokeTaskId();
    const shouldForceImport =
      process.env.ELECTRON_AUTOMATION_E2E_FORCE_MERIDIAN_IMPORT === '1' ||
      process.env.ELECTRON_AUTOMATION_E2E_FORCE_MERIDIAN_IMPORT === 'true';
    if (!meridianTaskId || shouldForceImport) {
      if (!fs.existsSync(meridianPackagePath)) {
        throw new Error(
          `Meridian package path not found: ${meridianPackagePath}. ` +
            'Set ELECTRON_AUTOMATION_E2E_MERIDIAN_REPO to the standalone repo root.'
        );
      }
      const buildResult = await runCommandForE2E('pnpm', ['run', 'build'], {
        cwd: meridianRepoRoot,
        timeoutMs: 300000,
      });
      if (buildResult.code !== 0) {
        throw new Error(
          `Failed to build Meridian standalone repo before import. ${buildResult.stderr || buildResult.stdout}`
        );
      }
      const exportDefaultsResult = await runCommandForE2E('pnpm', ['run', 'export:defaults'], {
        cwd: meridianRepoRoot,
        timeoutMs: 180000,
      });
      if (exportDefaultsResult.code !== 0) {
        throw new Error(
          `Failed to export Meridian defaults before import. ${exportDefaultsResult.stderr || exportDefaultsResult.stdout}`
        );
      }
      const importResponse = await fetch(`${harness.baseUrl}/system/package-resources/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packagePath: meridianPackagePath,
          updatePreference: 'latest',
        }),
      });
      let importPayload: any = null;
      try {
        importPayload = await importResponse.json();
      } catch {
        importPayload = null;
      }
      if (!importResponse.ok || !importPayload?.success) {
        throw new Error(
          `Failed to import @aglit-ai/meridian-ai-aglit package resources. HTTP ${importResponse.status}. ${JSON.stringify(
            importPayload || {}
          )}`
        );
      }
      const importUserDataResult = await runCommandForE2E('pnpm', ['run', 'import:user-data'], {
        cwd: meridianRepoRoot,
        timeoutMs: 180000,
      });
      if (importUserDataResult.code !== 0) {
        throw new Error(
          `Failed to import Meridian userData templates. ${importUserDataResult.stderr || importUserDataResult.stdout}`
        );
      }
      meridianTaskId = await findMeridianSmokeTaskId();
    }

    if (!meridianTaskId) {
      throw new Error(
        'Meridian smoke task is missing after importing @aglit-ai/meridian-ai-aglit resources.'
      );
    }

    const runTaskResult = await harness.executeTool(
      'p1_task',
      {
        action: 'run',
        taskId: meridianTaskId,
        executionContext: {
          agentId: 'root-agent',
          sessionId: `meridian-task-e2e-${Date.now()}`,
          userHidden: false,
          hiddenFromConversation: false,
        },
      } as any,
      'root-agent',
      {
        sessionId: null,
        timeout: 240000,
        reason: `Run Meridian smoke task (${meridianTaskId}) before browser verification`,
      }
    );
    expect(runTaskResult.success).toBe(true);
    const runPayload = extractStructuredResult(runTaskResult);
    const workflowContext =
      runPayload?.run?.actionSnapshot?.workflowContext ??
      runPayload?.actionSnapshot?.workflowContext ??
      null;
    const taskNode =
      workflowContext?.nodes?.['task-node-meridian-smoke-test-on-demand'] ??
      workflowContext?.nodes?.[Object.keys(workflowContext?.nodes || {})[0] || ''] ??
      null;
    const taskChatSessionIdCandidates = [
      taskNode?.metadata?.chatSessionId,
      taskNode?.metadata?.taskSessionId,
      taskNode?.result?._meta?.sessionId,
      workflowContext?.runtime?.toolExecutionContext?.sessionId,
    ].filter((value: unknown) => typeof value === 'string' && String(value).trim().length > 0);
    const taskChatSessionId = String(taskChatSessionIdCandidates[0] || '');
    if (!taskChatSessionId) {
      throw new Error('Meridian smoke task run did not expose a chat session id.');
    }

    const conversationPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      'root-agent',
      'sessions',
      taskChatSessionId,
      'conversation.jsonl'
    );
    type ConversationEntry = {
      role?: string;
      tool_name?: string;
      is_error?: boolean;
      content?: unknown;
      arguments?: Record<string, unknown>;
    };
    type MeridianTaskEvidence = {
      hasCheckerboardMessageSend: boolean;
      hasStockMessageSend: boolean;
      hasDiagonalTypeSend: boolean;
      hasCdpClick: boolean;
      hasCdpType: boolean;
      hasWidgetWrite: boolean;
      hasWidgetStatusError: boolean;
      usedOpenTab: boolean;
      sawGoogleAnalytics: boolean;
      hasMarkdownResultsTable: boolean;
      assistantSnippet: string;
    };
    const parseConversationEntries = (raw: string): ConversationEntry[] => {
      const entries: ConversationEntry[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          entries.push(JSON.parse(trimmed) as ConversationEntry);
        } catch {
          // Ignore malformed lines while task is being written.
        }
      }
      return entries;
    };
    const extractTextFromContent = (content: unknown): string => {
      if (typeof content === 'string') {
        return content;
      }
      if (Array.isArray(content)) {
        return content
          .map(item => {
            if (typeof item === 'string') return item;
            if (item && typeof item === 'object' && typeof (item as any).text === 'string') {
              return (item as any).text;
            }
            return '';
          })
          .filter(Boolean)
          .join('\n');
      }
      if (content && typeof content === 'object') {
        return JSON.stringify(content);
      }
      return '';
    };
    const collectMeridianTaskEvidence = (entries: ConversationEntry[]): MeridianTaskEvidence => {
      let hasCheckerboardMessageSend = false;
      let hasStockMessageSend = false;
      let hasDiagonalTypeSend = false;
      let hasCdpClick = false;
      let hasCdpType = false;
      let hasWidgetWrite = false;
      let hasWidgetStatusError = false;
      let usedOpenTab = false;
      let sawGoogleAnalytics = false;
      let hasMarkdownResultsTable = false;
      let assistantSnippet = '';

      for (const entry of entries) {
        const role = String(entry?.role || '').toLowerCase();
        const toolName = String(entry?.tool_name || '').toLowerCase();
        const args = (entry?.arguments || {}) as Record<string, unknown>;
        const contentText = extractTextFromContent(entry?.content || '');
        const normalizedContent = contentText.toLowerCase();

        if (
          /analytics\.google\.com/i.test(contentText) ||
          /analytics\s*\|\s*home/i.test(contentText) ||
          /analytics\.google\.com/i.test(String(args?.url || ''))
        ) {
          sawGoogleAnalytics = true;
        }

        if (role === 'assistant') {
          const text = contentText;
          if (text) {
            assistantSnippet = `${assistantSnippet}\n${text}`.trim().slice(-2500);
          }
          if (
            /\|\s*test case\s*\|\s*session deep link\s*\|\s*screenshot\s*\|\s*result\s*\|\s*what was tested\s*\|\s*improvement notes\s*\|/i.test(
              text
            ) ||
            /\|\s*feature\/test\s*\|\s*action\s*\|\s*result\s*\|\s*evidence\s*\|/i.test(text)
          ) {
            hasMarkdownResultsTable = true;
          }
        }

        if (role !== 'tool') {
          continue;
        }

        if (toolName === 'p1_browser') {
          const action = String(args?.action || '').toLowerCase();
          const runtime = String(args?.runtime || '').toLowerCase();
          const windowRef = String(args?.windowId || '').toLowerCase();
          const looksLikeElectronAutomation =
            runtime === 'electron-automation' ||
            windowRef.startsWith('electron-automation:') ||
            normalizedContent.includes('electron-automation');
          const toolErrored = entry?.is_error === true;
          if (action === 'open_tab') {
            usedOpenTab = true;
          }
          if (action === 'click' && looksLikeElectronAutomation && !toolErrored) {
            hasCdpClick = true;
          }
          if (action === 'type_text' && looksLikeElectronAutomation && !toolErrored) {
            hasCdpType = true;
            const typedText = String(args?.text || '')
              .trim()
              .toLowerCase();
            const selector = String(args?.selector || '')
              .trim()
              .toLowerCase();
            const hasChatSelector =
              selector.length > 0 &&
              !/(grid|gridcell|sheet|table|\btd\b|data-cell|contenteditable)/i.test(selector);
            if (typedText === 'create a checker board' && hasChatSelector) {
              hasCheckerboardMessageSend = true;
            }
            if (
              typedText === 'create mock stock price data for the past month' &&
              hasChatSelector
            ) {
              hasStockMessageSend = true;
            }
            if (typedText === 'diag-1') {
              hasDiagonalTypeSend = true;
            }
          }
        }

        if (toolName === 'p1_custom') {
          const action = String(args?.action || '').toLowerCase();
          const payload = (args?.payload || {}) as Record<string, unknown>;
          const payloadAction = String(payload?.action || '').toLowerCase();
          const payloadMessage = String(payload?.message || '')
            .trim()
            .toLowerCase();
          if (
            action === 'invoke' &&
            payloadAction === 'send_message' &&
            payloadMessage === 'create a checker board'
          ) {
            hasCheckerboardMessageSend = true;
          }
        }

        if (toolName === 'p1_widget') {
          const action = String(args?.action || '').toLowerCase();
          const widgetId = String(args?.widgetId || '').toLowerCase();
          const data = (args?.data || {}) as Record<string, unknown>;
          const columns = Array.isArray(data?.columns)
            ? data.columns.map(value => String(value))
            : [];
          if (/"status"\s*:\s*"error"/i.test(contentText)) {
            hasWidgetStatusError = true;
          }
          const hasExpectedColumns =
            columns.length >= 6 &&
            columns.some(value => /test case/i.test(value)) &&
            columns.some(value => /session deep link/i.test(value)) &&
            columns.some(value => /screenshot/i.test(value));
          if (
            (action === 'create' || action === 'update') &&
            entry?.is_error !== true &&
            (widgetId.includes('meridian-feature-tests-widget') || hasExpectedColumns)
          ) {
            hasWidgetWrite = true;
          }
        }
      }

      return {
        hasCheckerboardMessageSend,
        hasStockMessageSend,
        hasDiagonalTypeSend,
        hasCdpClick,
        hasCdpType,
        hasWidgetWrite,
        hasWidgetStatusError,
        usedOpenTab,
        sawGoogleAnalytics,
        hasMarkdownResultsTable,
        assistantSnippet,
      };
    };

    const evidenceTimeoutMs = Number(
      process.env.ELECTRON_AUTOMATION_E2E_TASK_EVIDENCE_TIMEOUT_MS || 120000
    );
    const deadline = Date.now() + evidenceTimeoutMs;
    let finalEvidence: MeridianTaskEvidence | null = null;
    while (Date.now() < deadline) {
      if (fs.existsSync(conversationPath)) {
        try {
          const rawConversation = fs.readFileSync(conversationPath, 'utf-8');
          const entries = parseConversationEntries(rawConversation);
          const evidence = collectMeridianTaskEvidence(entries);
          finalEvidence = evidence;
          if (
            evidence.hasWidgetWrite &&
            !evidence.hasWidgetStatusError &&
            !evidence.usedOpenTab &&
            !evidence.sawGoogleAnalytics
          ) {
            break;
          }
        } catch {
          // Keep polling while session is still being written.
        }
      }
      await sleep(5000);
    }

    if (
      !finalEvidence ||
      !finalEvidence.hasWidgetWrite ||
      finalEvidence.hasWidgetStatusError ||
      finalEvidence.usedOpenTab ||
      finalEvidence.sawGoogleAnalytics
    ) {
      const evidence = finalEvidence || {
        hasCheckerboardMessageSend: false,
        hasStockMessageSend: false,
        hasDiagonalTypeSend: false,
        hasCdpClick: false,
        hasCdpType: false,
        hasWidgetWrite: false,
        hasWidgetStatusError: false,
        usedOpenTab: false,
        sawGoogleAnalytics: false,
        hasMarkdownResultsTable: false,
        assistantSnippet: '',
      };
      throw new Error(
        `Meridian smoke task evidence check failed: ${JSON.stringify(
          {
            hasCheckerboardMessageSend: evidence.hasCheckerboardMessageSend,
            hasStockMessageSend: evidence.hasStockMessageSend,
            hasDiagonalTypeSend: evidence.hasDiagonalTypeSend,
            hasCdpClick: evidence.hasCdpClick,
            hasCdpType: evidence.hasCdpType,
            hasWidgetWrite: evidence.hasWidgetWrite,
            hasWidgetStatusError: evidence.hasWidgetStatusError,
            hasMarkdownResultsTable: evidence.hasMarkdownResultsTable,
            usedOpenTab: evidence.usedOpenTab,
            sawGoogleAnalytics: evidence.sawGoogleAnalytics,
          },
          null,
          2
        )}. Assistant snippet: ${evidence.assistantSnippet.slice(0, 1200).replace(/\s+/g, ' ')}`
      );
    }

    // Hard verification that CDP click + type_text can control the Meridian UI in the same session.
    const marker = `cdp-e2e-${Date.now()}`;
    const locateCellResult = await harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        windowId: activeWindowId,
        code: `(() => {
          const markerAttr = 'data-aglit-e2e-cell';
          document.querySelectorAll('[' + markerAttr + '="true"]').forEach(el => {
            el.removeAttribute(markerAttr);
          });
          const selectors = [
            '[role="gridcell"]',
            'td',
            '[data-cell]',
            '[contenteditable="true"]'
          ];
          for (const selector of selectors) {
            const element = document.querySelector(selector);
            if (!element) continue;
            const rect = element.getBoundingClientRect();
            if (!rect || rect.width <= 0 || rect.height <= 0) continue;
            element.setAttribute(markerAttr, 'true');
            return {
              selector,
              targetSelector: '[' + markerAttr + '="true"]'
            };
          }
          return null;
        })();`,
      },
      agentId,
      {
        sessionId,
        timeout: 60000,
        reason: 'Locate Meridian grid cell for CDP click/type_text verification',
      }
    );
    expect(locateCellResult.success).toBe(true);
    const locatePayload = extractStructuredResult(locateCellResult);
    const cellPoint =
      locatePayload?.result ?? locatePayload?.value ?? locatePayload?.data ?? locatePayload ?? null;
    const targetSelector = String(cellPoint?.targetSelector || '');
    if (!targetSelector) {
      throw new Error(
        `Could not locate a Meridian grid cell for CDP click/type_text verification. Payload: ${JSON.stringify(
          cellPoint
        ).slice(0, 500)}`
      );
    }

    const clickResult = await harness.executeTool(
      'p1_browser',
      {
        action: 'click',
        runtime: 'electron-automation',
        windowId: activeWindowId,
        selector: targetSelector,
      },
      agentId,
      {
        sessionId,
        timeout: 60000,
        reason: 'CDP click on Meridian grid cell',
      }
    );
    expect(clickResult.success).toBe(true);

    const typeResult = await harness.executeTool(
      'p1_browser',
      {
        action: 'type_text',
        runtime: 'electron-automation',
        windowId: activeWindowId,
        text: marker,
      },
      agentId,
      {
        sessionId,
        timeout: 60000,
        reason: 'CDP type_text into focused Meridian cell',
      }
    );
    expect(typeResult.success).toBe(true);
    const typeEvidence = `${typeResult.response || ''}\n${JSON.stringify(typeResult.rawResult || '')}`;
    if (!/typed|type_text|keyboard/i.test(typeEvidence)) {
      throw new Error(
        `CDP type_text did not provide typing evidence. Response: ${typeEvidence
          .slice(0, 800)
          .replace(/\s+/g, ' ')}`
      );
    }
  }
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
      providerSettings: { chatProvider: E2E_CHAT_PROVIDER },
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

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable({
      attempts: 20,
      delayMs: 1000,
      timeoutMs: 5000,
    });
    if (!serverAvailable) {
      // IPC health checks can be stale across desktop restarts; retry over HTTP before failing.
      process.env.AGLIT_E2E_IPC_HEALTH = 'false';
      serverAvailable = await harness.ensureServerAvailable({
        attempts: 20,
        delayMs: 1000,
        timeoutMs: 5000,
      });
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
      await openTargetApp(harness, agentId, target, sessionId);
      await runElectronAutomationSmoke(harness, agentId, target, sessionId);
    }
  }, 420000);
});
