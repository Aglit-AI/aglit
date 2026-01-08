#!/usr/bin/env -S npx ts-node
/**
 * Aglit App Custom Tool
 *
 * Provides automation and debugging capabilities for the Aglit AI desktop app.
 * Actions:
 * - view: View the app UI and get clickable elements
 * - launch_agent: Launch an agent by name or ID
 * - execute_js: Execute JavaScript in the Electron renderer
 * - view_logs: View application logs
 * - click: Click on a UI element
 * - type: Type text into the app
 * - open: Open the Aglit app
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from '../../../shared/runtime';

type AglitAction =
  | 'view'
  | 'launch_agent'
  | 'execute_js'
  | 'view_logs'
  | 'click'
  | 'type'
  | 'open';

type AglitInput = {
  action: AglitAction;
  agentName?: string;
  agentId?: string;
  code?: string;
  logSource?: string;
  logLines?: number;
  logSearch?: string;
  errorsOnly?: boolean;
  elementLabel?: string;
  elementIndex?: number;
  x?: number;
  y?: number;
  text?: string;
  submit?: boolean;
  windowId?: string;
  waitMs?: number;
  timeout?: number;
};

type ViewElement = {
  index: number;
  label: string;
  type?: string;
  bounds?: [number, number, number, number];
  center?: { x: number; y: number };
};

type ViewResult = {
  windowId?: string;
  elements: ViewElement[];
  agents: Array<{ name: string; clickIndex: number }>;
  indexPath?: string;
  indexUri?: string;
};

// Bundle IDs
const PROD_APP_ID = 'ai.aglit.desktop';
const DEV_APP_ID = 'com.github.Electron'; // Electron uses generic ID in dev

const DEFAULT_WAIT_MS = 500;
const MAX_WAIT_MS = 10000;

// Cache the detected mode to avoid repeated checks
let cachedIsDevMode: boolean | null = null;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const normalizeInput = (raw: Record<string, unknown>): AglitInput => {
  const action = (parseString(raw.action) || 'view') as AglitAction;
  const allowed: AglitAction[] = [
    'view',
    'launch_agent',
    'execute_js',
    'view_logs',
    'click',
    'type',
    'open',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  return {
    action,
    agentName: parseString(raw.agentName),
    agentId: parseString(raw.agentId),
    code: parseString(raw.code),
    logSource: parseString(raw.logSource),
    logLines: parseNumber(raw.logLines),
    logSearch: parseString(raw.logSearch),
    errorsOnly: parseBoolean(raw.errorsOnly),
    elementLabel: parseString(raw.elementLabel),
    elementIndex: parseNumber(raw.elementIndex),
    x: parseNumber(raw.x),
    y: parseNumber(raw.y),
    text: parseString(raw.text),
    submit: parseBoolean(raw.submit),
    windowId: parseString(raw.windowId),
    waitMs: parseNumber(raw.waitMs),
    timeout: parseNumber(raw.timeout),
  };
};

/**
 * Detect if we're in development mode using multiple signals:
 * 1. AGLIT_DEV_MODE env var (explicit override)
 * 2. AGLIT_USER_DATA_PATH contains 'aglit-ai-dev'
 * 3. SERVER_PORT is 49217 (dev) vs 49117 (prod)
 * 4. IPC config exists at ~/.aglit-ai-dev/ipc/sdk-ipc.json
 */
const isDevMode = (): boolean => {
  if (cachedIsDevMode !== null) {
    return cachedIsDevMode;
  }

  // 1. Explicit override via env var
  const devModeEnv = process.env.AGLIT_DEV_MODE;
  if (devModeEnv === 'true' || devModeEnv === '1') {
    cachedIsDevMode = true;
    return true;
  }
  if (devModeEnv === 'false' || devModeEnv === '0') {
    cachedIsDevMode = false;
    return false;
  }

  // 2. Check user data path (dev uses ~/.aglit-ai-dev)
  const userDataPath = process.env.AGLIT_USER_DATA_PATH || '';
  if (userDataPath.includes('aglit-ai-dev')) {
    cachedIsDevMode = true;
    return true;
  }

  // 3. Check server port (49217 for dev, 49117 for prod)
  const port = process.env.SERVER_PORT || process.env.PORT || '';
  if (port === '49217' || port.includes('49217')) {
    cachedIsDevMode = true;
    return true;
  }
  if (port === '49117' || port.includes('49117')) {
    cachedIsDevMode = false;
    return false;
  }

  // 4. Check if dev IPC config exists
  const devIpcPath = path.join(os.homedir(), '.aglit-ai-dev', 'ipc', 'sdk-ipc.json');
  const prodIpcPath = path.join(os.homedir(), '.aglit-ai', 'ipc', 'sdk-ipc.json');

  try {
    const devExists = fs.existsSync(devIpcPath);
    const prodExists = fs.existsSync(prodIpcPath);

    // If only dev config exists, we're in dev mode
    if (devExists && !prodExists) {
      cachedIsDevMode = true;
      return true;
    }

    // If both exist, check which was modified more recently
    if (devExists && prodExists) {
      const devStat = fs.statSync(devIpcPath);
      const prodStat = fs.statSync(prodIpcPath);
      cachedIsDevMode = devStat.mtimeMs > prodStat.mtimeMs;
      return cachedIsDevMode;
    }
  } catch {
    // Ignore file system errors
  }

  // Default to prod mode
  cachedIsDevMode = false;
  return false;
};

/**
 * Get the appropriate app ID based on environment
 */
const getAppId = (): string => {
  const isDev = isDevMode();
  const appId = isDev ? DEV_APP_ID : PROD_APP_ID;
  return appId;
};

/**
 * Open the Aglit app
 */
const openApp = async (input: AglitInput): Promise<{ windowId?: string }> => {
  const appId = getAppId();

  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId },
    reason: 'Open Aglit app',
  });

  const result = unwrapToolResult(response) || {};

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  } else {
    await sleep(DEFAULT_WAIT_MS);
  }

  return { windowId: result.windowId };
};

/**
 * View the Aglit app and parse clickable elements
 */
const viewApp = async (input: AglitInput): Promise<ViewResult> => {
  const appId = getAppId();

  // First ensure app is open
  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId },
    reason: 'Ensure Aglit app is open',
  });

  await sleep(DEFAULT_WAIT_MS);

  // Get the view with element detection using p1_desktop (the window tool)
  const viewResponse = await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'view',
      appId,
      ...(input.windowId ? { windowId: input.windowId } : {}),
    },
    reason: 'View Aglit app UI',
  });

  const viewResult = unwrapToolResult(viewResponse) || {};
  const firstWindow =
    Array.isArray(viewResult.windows) && viewResult.windows.length > 0
      ? viewResult.windows[0]
      : null;

  const vision = firstWindow?.vision || {};
  const rawElements: Array<{
    b?: [number, number, number, number];
    t?: string;
    l?: string;
    k?: string;
  }> = vision.elements || [];

  // Parse elements into a more usable format
  const elements: ViewElement[] = rawElements.map((el, idx) => {
    const bounds = el.b;
    const center = bounds
      ? { x: bounds[0] + bounds[2] / 2, y: bounds[1] + bounds[3] / 2 }
      : undefined;

    return {
      index: idx,
      label: el.l || el.t || `element-${idx}`,
      type: el.k,
      bounds,
      center,
    };
  });

  // Try to identify agent entries in the sidebar
  const agents: Array<{ name: string; clickIndex: number }> = [];
  for (const el of elements) {
    // Look for agent-like elements (usually have certain patterns)
    const label = el.label.toLowerCase();
    // Skip common UI elements
    if (
      label.includes('settings') ||
      label.includes('new chat') ||
      label.includes('search') ||
      label.includes('home')
    ) {
      continue;
    }
    // Agent entries often appear in sidebar area
    if (el.bounds && el.bounds[0] < 300) {
      // Left side of screen
      agents.push({ name: el.label, clickIndex: el.index });
    }
  }

  return {
    windowId: viewResult.windowId || firstWindow?.windowId,
    elements,
    agents,
    indexPath: vision.indexPath,
    indexUri: vision.indexUri,
  };
};

/**
 * Launch an agent by name or ID
 */
const launchAgent = async (
  input: AglitInput
): Promise<{ name?: string; id?: string; success: boolean; error?: string }> => {
  if (!input.agentName && !input.agentId) {
    return { success: false, error: 'Either agentName or agentId is required' };
  }

  // Get the current view to find the agent
  const view = await viewApp(input);

  if (input.agentName) {
    // Find agent by name
    const searchName = input.agentName.toLowerCase();
    const matchingAgent = view.agents.find(
      a =>
        a.name.toLowerCase() === searchName ||
        a.name.toLowerCase().includes(searchName)
    );

    if (!matchingAgent) {
      return {
        success: false,
        error: `Agent "${input.agentName}" not found. Available: ${view.agents.map(a => a.name).join(', ')}`,
      };
    }

    // Click on the agent
    const targetElement = view.elements[matchingAgent.clickIndex];
    if (!targetElement?.center) {
      return { success: false, error: 'Could not determine click coordinates for agent' };
    }

    await runTool({
      toolName: 'p1_desktop',
      args: {
        action: 'click',
        x: targetElement.center.x,
        y: targetElement.center.y,
        appId: getAppId(),
      },
      reason: `Click on agent: ${matchingAgent.name}`,
    });

    await sleep(input.waitMs || 1000);

    return { success: true, name: matchingAgent.name };
  }

  // Launch by agent ID using JavaScript injection
  if (input.agentId) {
    const jsCode = `
      // Try to navigate to agent
      const agentId = '${input.agentId}';
      if (window.location.pathname.includes('/agents/')) {
        window.location.href = '/agents/' + agentId;
      } else {
        // Try to find and use router
        const pushState = window.history.pushState;
        window.history.pushState({}, '', '/agents/' + agentId);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
      return { navigated: true, agentId };
    `;

    const jsResponse = await runTool({
      toolName: 'p1_system_execute_app_js',
      args: { code: jsCode, timeout: 5000 },
      reason: `Navigate to agent: ${input.agentId}`,
    });

    const jsResult = unwrapToolResult(jsResponse);
    return { success: !jsResult?.isError, id: input.agentId };
  }

  return { success: false, error: 'No agent identifier provided' };
};

/**
 * Execute JavaScript in the app (wraps p1_system_execute_app_js)
 */
const executeJs = async (
  input: AglitInput
): Promise<{ result?: unknown; consoleLogs?: unknown[]; error?: string }> => {
  if (!input.code) {
    return { error: 'code is required for execute_js action' };
  }

  const response = await runTool({
    toolName: 'p1_system_execute_app_js',
    args: {
      code: input.code,
      timeout: input.timeout || 30000,
    },
    reason: 'Execute JavaScript in Aglit app',
  });

  const result = unwrapToolResult(response) || {};
  return {
    result: result.result,
    consoleLogs: result.consoleLogs,
    error: result.isError ? result.error : undefined,
  };
};

/**
 * View logs (wraps p1_system_view_app_logs)
 */
const viewLogs = async (
  input: AglitInput
): Promise<{ logs?: unknown[]; rawText?: string; error?: string }> => {
  const response = await runTool({
    toolName: 'p1_system_view_app_logs',
    args: {
      source: input.logSource || 'main',
      lines: input.logLines || 100,
      search: input.logSearch,
      errorsOnly: input.errorsOnly,
    },
    reason: 'View Aglit app logs',
  });

  const result = unwrapToolResult(response) || {};
  return {
    logs: result.logs,
    rawText: result.rawText,
    error: result.isError ? result.error : undefined,
  };
};

/**
 * Click on an element
 */
const clickElement = async (
  input: AglitInput
): Promise<{ clicked?: ViewElement; error?: string }> => {
  // If coordinates provided, use them directly
  if (input.x !== undefined && input.y !== undefined) {
    await runTool({
      toolName: 'p1_desktop',
      args: {
        action: 'click',
        x: input.x,
        y: input.y,
        appId: getAppId(),
      },
      reason: `Click at (${input.x}, ${input.y})`,
    });

    return { clicked: { index: -1, label: `(${input.x}, ${input.y})` } };
  }

  // Get view to find element
  const view = await viewApp(input);

  let targetElement: ViewElement | undefined;

  if (input.elementIndex !== undefined) {
    targetElement = view.elements[input.elementIndex];
  } else if (input.elementLabel) {
    const searchLabel = input.elementLabel.toLowerCase();
    targetElement = view.elements.find(
      el =>
        el.label.toLowerCase() === searchLabel ||
        el.label.toLowerCase().includes(searchLabel)
    );
  }

  if (!targetElement) {
    return { error: 'Element not found. Use view action to see available elements.' };
  }

  if (!targetElement.center) {
    return { error: 'Element has no clickable coordinates' };
  }

  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'click',
      x: targetElement.center.x,
      y: targetElement.center.y,
      appId: getAppId(),
    },
    reason: `Click on element: ${targetElement.label}`,
  });

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  }

  return { clicked: targetElement };
};

/**
 * Type text into the app
 */
const typeText = async (input: AglitInput): Promise<{ typed?: string; error?: string }> => {
  if (!input.text) {
    return { error: 'text is required for type action' };
  }

  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'type',
      text: input.text,
      appId: getAppId(),
      ...(input.submit ? { submit_command: true } : {}),
    },
    reason: `Type text: ${input.text.slice(0, 30)}...`,
  });

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  }

  return { typed: input.text };
};

/**
 * Main entry point
 */
async function main(): Promise<void> {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  const appId = getAppId();

  let output: Record<string, unknown> = {
    success: false,
    action: input.action,
    appId,
  };

  try {
    switch (input.action) {
      case 'open': {
        const openResult = await openApp(input);
        output = {
          ...output,
          success: true,
          windowId: openResult.windowId,
        };
        break;
      }

      case 'view': {
        const viewResult = await viewApp(input);
        output = {
          ...output,
          success: true,
          windowId: viewResult.windowId,
          elements: viewResult.elements.slice(0, 50), // Limit output size
          agents: viewResult.agents,
          indexPath: viewResult.indexPath,
          indexUri: viewResult.indexUri,
          elementCount: viewResult.elements.length,
        };
        break;
      }

      case 'launch_agent': {
        const launchResult = await launchAgent(input);
        output = {
          ...output,
          success: launchResult.success,
          launchedAgent: launchResult.success
            ? { name: launchResult.name, id: launchResult.id }
            : undefined,
          error: launchResult.error,
        };
        break;
      }

      case 'execute_js': {
        const jsResult = await executeJs(input);
        output = {
          ...output,
          success: !jsResult.error,
          jsResult: jsResult.result,
          consoleLogs: jsResult.consoleLogs,
          error: jsResult.error,
        };
        break;
      }

      case 'view_logs': {
        const logsResult = await viewLogs(input);
        output = {
          ...output,
          success: !logsResult.error,
          logs: logsResult.logs,
          rawText: logsResult.rawText,
          error: logsResult.error,
        };
        break;
      }

      case 'click': {
        const clickResult = await clickElement(input);
        output = {
          ...output,
          success: !clickResult.error,
          clickedElement: clickResult.clicked,
          error: clickResult.error,
        };
        break;
      }

      case 'type': {
        const typeResult = await typeText(input);
        output = {
          ...output,
          success: !typeResult.error,
          typedText: typeResult.typed,
          error: typeResult.error,
        };
        break;
      }

      default:
        output.error = `Unknown action: ${input.action}`;
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  console.log(JSON.stringify(output, null, 2));
}

main().catch(error => {
  console.log(
    JSON.stringify(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exit(1);
});
